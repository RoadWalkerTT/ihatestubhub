import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { createResendRelay } from "./resend-relay.mjs";

const inbox = "trial+fan@example.invalid";
const operator = "trial+staff@example.invalid";
const sender = "tickets@send.example.invalid";
const challenge = () => ({
  email: inbox,
  code: String(randomInt(100000, 1000000)),
  expiresAt: new Date(Date.now() + 600_000).toISOString()
});

function settings() {
  return { from: sender, apiKey: "re_" + randomUUID(), token: randomUUID(), recipients: [inbox, operator] };
}

// The provider is always an injected stub. Only the private Node listener is real.
async function fixture(t, provider, onAccepted) {
  const config = settings();
  const attempts = [], accepted = [];
  const relay = createResendRelay({
    ...config,
    fetchImpl: async (url, options) => {
      attempts.push({ url, options });
      return provider ? provider() : Response.json({ id: randomUUID() });
    },
    onAccepted: onAccepted ?? (event => accepted.push(event))
  });
  const server = createServer(relay.handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  const base = "http://127.0.0.1:" + server.address().port;
  async function send(data = challenge(), { path = "/send", method = "POST", headers = {} } = {}) {
    const response = await fetch(base + path, {
      method, redirect: "manual",
      headers: { "content-type": "application/json", authorization: "Bearer " + config.token, ...headers },
      body: method === "GET" ? undefined : JSON.stringify(data)
    });
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(await response.text(), "");
    return response.status;
  }
  return { ...relay, send, config, attempts, accepted };
}

test("relay requires separate credentials, a fixed bare sender and distinct approved inboxes", () => {
  const config = settings();
  for (const patch of [
    { token: config.apiKey }, { token: "short" }, { token: config.token + "\r" },
    { apiKey: config.token }, { apiKey: config.apiKey + "\n" },
    { from: "Sender <" + sender + ">" }, { from: sender + "\r\nBcc: " + inbox },
    { recipients: [] }, { recipients: [inbox + "," + operator] },
    { recipients: [inbox, inbox.toUpperCase()] }, { recipients: [inbox + "\n"] }
  ]) {
    assert.throws(() => createResendRelay({ ...config, ...patch }), {
      message: "Check private Resend relay settings."
    });
  }
});

test("relay delivers to the exact plus alias, forwards only the fixed envelope and reports acceptance privately", async t => {
  const id = randomUUID();
  const { config, send, attempts, accepted } = await fixture(t, () => Response.json({ id, details: "ignored" }));
  // Changing caller-owned configuration cannot redirect a message.
  config.recipients[1] = inbox;
  const data = { ...challenge(), email: " " + operator.toUpperCase() + " " };
  assert.equal(await send(data), 204);
  assert.deepEqual(accepted, [{ recipientIndex: 1, id }]);
  assert.equal(attempts.length, 1);
  const [{ url, options }] = attempts;
  assert.equal(url, "https://api.resend.com/emails");
  assert.equal(options.method, "POST");
  assert.equal(options.redirect, "error");
  assert.ok(options.signal instanceof AbortSignal);
  assert.deepEqual(options.headers, { authorization: "Bearer " + config.apiKey, "content-type": "application/json" });
  const body = JSON.parse(options.body);
  assert.deepEqual(Object.keys(body).sort(), ["from", "subject", "text", "to"]);
  assert.equal(body.from, sender);
  assert.deepEqual(body.to, [operator]);
  assert.ok(body.text.includes(data.code) && body.text.includes(data.expiresAt));
  assert.ok(!body.subject.includes(data.code) && !options.body.includes(config.token));
  assert.equal(await send({ ...data, email: "trial@example.invalid" }), 403);
  assert.equal(await send({ ...data, email: "trial+other@example.invalid" }), 403);
  assert.equal(attempts.length, 1);
});

test("unauthorized, malformed and expired messages never reach the provider", async t => {
  const { send, config, attempts, accepted } = await fixture(t);
  assert.equal(await send(undefined, { path: "/send?mode=send" }), 404);
  assert.equal(await send(undefined, { method: "GET" }), 404);
  for (const authorization of ["", "Bearer " + config.apiKey, "Bearer " + randomUUID()]) {
    assert.equal(await send(undefined, { headers: { authorization } }), 401);
  }
  assert.equal(await send(undefined, { headers: { "content-type": "text/plain" } }), 415);
  assert.equal(await send({ ...challenge(), padding: " ".repeat(4096) }), 413);
  for (const patch of [
    { email: [inbox] }, { email: inbox + "\r\n" }, { email: inbox + "," + operator },
    { code: 123456 }, { code: "invalid" }, { code: "123456\n" },
    { expiresAt: new Date(0).toISOString() }, { expiresAt: new Date(Date.now() + 3600_000).toISOString() },
    { expiresAt: "invalid" }, { bcc: sender }, { mode: "send" }
  ]) assert.equal(await send({ ...challenge(), ...patch }), 400);
  assert.deepEqual([attempts, accepted], [[], []]);
});

test("only the in-process runner selects failure modes and recovery requires a fresh request", async t => {
  const { send, attempts, setMode, accepted } = await fixture(t);
  assert.throws(() => setMode("unknown"));
  setMode("offline");
  assert.equal(await send(undefined, { headers: { "x-mode": "send" } }), 503);
  setMode("redirect");
  assert.equal(await send(), 307);
  assert.equal(await send(undefined, { path: "/refused" }), 404);
  assert.deepEqual([attempts, accepted], [[], []]);
  setMode("send");
  assert.equal(await send(), 204);
  assert.equal(attempts.length, 1);
  assert.equal(accepted[0].recipientIndex, 0);
});

test("provider failures, redirects and malformed acknowledgements fail closed without retries or disclosure", async t => {
  const cases = [
    () => { throw new Error("private provider detail"); },
    () => { throw new DOMException("late", "TimeoutError"); },
    () => Response.redirect("https://other.example.invalid/", 307),
    () => new Response("private provider detail", { status: 429 }),
    () => new Response("invalid json"),
    () => Response.json({ id: "invalid" }),
    () => Response.json({ id: randomUUID(), detail: "x".repeat(4096) })
  ];
  for (const provider of cases) {
    const { send, attempts, accepted } = await fixture(t, provider);
    assert.equal(await send(), 503);
    assert.equal(await send(), 409);
    assert.equal(attempts.length, 1);
    assert.equal(accepted.length, 0);
  }
});

test("concurrent requests share one attempt per alias, even across relay mode changes", async t => {
  const { send, attempts, accepted, setMode } = await fixture(t);
  const statuses = await Promise.all([send(), send({ ...challenge(), email: inbox.toUpperCase() })]);
  assert.deepEqual(statuses.sort(), [204, 409]);
  setMode("offline");
  setMode("send");
  assert.equal(await send(), 409);
  assert.equal(await send({ ...challenge(), email: operator }), 204);
  assert.equal(attempts.length, 2);
  assert.deepEqual(accepted.map(item => item.recipientIndex), [0, 1]);
});

test("a local reporting failure cannot undo an accepted delivery", async t => {
  const { send, attempts } = await fixture(t, undefined, async () => { throw new Error("not available"); });
  assert.equal(await send(), 204);
  assert.equal(attempts.length, 1);
});
