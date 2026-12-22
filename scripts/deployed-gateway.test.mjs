import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { test } from "node:test";
import { signStripeWebhookPayload } from "../apps/api/dist/services/webhook.service.js";
import { deploymentGateway } from "./deployed-gateway.mjs";

const host = "pilot.example.invalid", origin = "https://" + host;
const webhook = "/api-proxy/webhooks/stripe";
const id = () => randomUUID().replaceAll("-", "");

async function fixture(t) {
  const requests = [];
  const reply = { status: 200, action: "CHECKOUT_CHECKED" };
  const app = createServer(async (req, res) => {
    const parts = [];
    for await (const part of req) parts.push(part);
    requests.push({ url: req.url, method: req.method, headers: req.headers, body: Buffer.concat(parts) });
    res.setHeader("set-cookie", "session=local; Secure; HttpOnly");
    res.writeHead(reply.status).end(JSON.stringify({ action: reply.action }));
  });
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  t.after(() => app.close());
  const server = await deploymentGateway();
  t.after(() => server.close());
  const target = { origin, port: app.address().port, secret: id() };
  const sale = { sessionId: "cs_test_" + id(), checkoutId: randomUUID() };
  const send = (path, { method = "GET", headers, body } = {}) => new Promise((resolve, reject) => {
    const req = request({
      hostname: "127.0.0.1", port: server.port, path, method, headers: { host, ...headers }, agent: false
    }, res => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", part => { text += part; });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on("error", reject);
    req.end(body);
  });
  return { server, requests, target, sale, send, reply };
}

test("only the HTTPS proof and a rejecting webhook are available before binding one deployment", async t => {
  const { server, send, target, sale, requests } = await fixture(t);
  const check = await send("/");
  assert.equal(check.text, server.proof);
  assert.match(check.headers["cache-control"], /no-store/);
  assert.equal((await send("/organizer")).status, 404);
  assert.equal((await send(webhook, { method: "POST" })).status, 400);
  assert.throws(() => server.expect(sale));
  for (const bad of [{ origin: "http://" + host }, { origin: origin + "/path" }, { port: 0 }, { secret: "" }])
    assert.throws(() => server.bind({ ...target, ...bad }));
  const { value, ...attrs } = server.bind(target);
  assert.ok(value && value !== server.proof);
  assert.deepEqual(attrs, {
    name: "__Host-ticket-pilot", url: origin + "/", secure: true, httpOnly: true, sameSite: "Lax"
  });
  assert.throws(() => server.bind(target));
  assert.throws(() => server.expect({ ...sale, sessionId: "cs_live_other" }));
  server.expect(sale);
  assert.throws(() => server.expect(sale));
  assert.equal((await send("/")).status, 404);
  assert.equal(requests.length, 0);
});

test("fan requests require the exact cookie and host, writes also require the deployment origin", async t => {
  const { server, send, target, sale, requests, reply } = await fixture(t);
  const { name, value } = server.bind(target);
  const cookie = name + "=" + value;
  server.expect(sale);
  const back = "/?checkout=" + sale.checkoutId;
  for (const headers of [{}, { cookie: name + "=" + server.proof }, { cookie: "other=" + cookie },
    { cookie: cookie + "x" }, { cookie, host: "other.example.invalid" }])
    assert.equal((await send(back, { headers })).status, 404);
  for (const path of ["/organizer", "/admin/panel", "/staff", "/api-proxy/api/organizer",
    "/api-proxy/api/staff/scan", "/api-proxy/api/admin", webhook, "//organizer", "/../staff",
    "/_next/static/%2e%2e/organizer", "/api-proxy/api/auth/logout", "/api-proxy/api/events%2flottery"])
    assert.equal((await send(path, { headers: { cookie } })).status, 404);
  for (const path of ["/api-proxy/api/wallet", "/api-proxy/api/identities", "/api-proxy/api/demo/reset"])
    assert.equal((await send(path, { method: "POST", headers: { cookie, origin } })).status, 404);
  const logout = "/api-proxy/api/auth/logout";
  for (const headers of [{ cookie }, { cookie, origin: origin + ".other.invalid" }])
    assert.equal((await send(logout, { method: "POST", headers })).status, 403);
  assert.equal((await send(logout, { method: "DELETE", headers: { cookie, origin } })).status, 404);
  assert.equal(requests.length, 0);
  const response = await send(logout, {
    method: "POST", body: "{}", headers: { origin, cookie: "session=local; " + cookie, authorization: "ignored" }
  });
  assert.equal(response.status, 200);
  assert.deepEqual(response.headers["set-cookie"], ["session=local; Secure; HttpOnly"]);
  assert.equal(requests[0].headers.cookie, "session=local");
  assert.equal(requests[0].headers.authorization, undefined);
  assert.equal(requests[0].body.toString(), "{}");
  const visit = path => send(path, { headers: { cookie } });
  for (const path of ["/_next/static/chunks/app.js", "/api-proxy/api/identities", "/api-proxy/api/wallet"])
    assert.equal((await visit(path)).status, 200);
  const check = "/api-proxy/api/checkout/" + sale.checkoutId + "/status";
  assert.equal((await send(check, { method: "POST", headers: { cookie, origin } })).status, 200);
  await visit(back + "&cancelled=1");
  await visit("/?checkout=other");
  reply.status = 503;
  await visit(back);
  assert.equal(server.returned(), false);
  reply.status = 200;
  await visit(back);
  assert.equal(server.returned(), true);
});

test("only a signed test payment for this reservation reaches the deployment and proves redelivery", async t => {
  const { server, send, target, sale, requests, reply } = await fixture(t);
  server.bind(target);
  const event = {
    id: "evt_" + id(), livemode: false, type: "checkout.session.completed",
    data: { object: { id: sale.sessionId, client_reference_id: sale.checkoutId, payment_status: "paid" } }
  };
  const now = Math.floor(Date.now() / 1000);
  const raw = JSON.stringify(event, null, 2) + "\n";
  const first = signStripeWebhookPayload(raw, target.secret, now - 3);
  const post = (body = raw, signature = signStripeWebhookPayload(body, target.secret, now)) =>
    send(webhook, { method: "POST", body, headers: { "stripe-signature": signature } });
  assert.equal((await post()).status, 400);
  server.expect(sale);
  assert.equal((await post(raw.trim(), first)).status, 400);
  assert.equal((await post(raw, signStripeWebhookPayload(raw, target.secret, now - 360))).status, 400);
  for (const bad of [{ livemode: true }, { livemode: undefined }, { account: "other" }, { context: "other" },
    { id: "bad" }, { data: { object: { ...event.data.object, id: "cs_test_other" } } },
    { data: { object: { ...event.data.object, client_reference_id: "other" } } },
    { data: { object: { ...event.data.object, payment_status: "unpaid" } } }])
    assert.equal((await post(JSON.stringify({ ...event, ...bad }))).status, 400);
  assert.equal((await post(JSON.stringify({ ...event, type: "payment_intent.succeeded" }))).status, 204);
  assert.equal(requests.length, 0);
  reply.status = 502;
  assert.equal((await post()).status, 503);
  reply.status = 200;
  reply.action = "PILOT_RECEIVED";
  assert.equal((await post()).status, 503);
  assert.equal(server.completed(), undefined);
  assert.throws(() => server.armRedelivery());
  reply.action = "CHECKOUT_CHECKED";
  const accepted = await post(raw, first);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.headers["set-cookie"], undefined);
  assert.equal(accepted.text, "");
  const forwarded = requests.at(-1);
  assert.equal(forwarded.method, "POST");
  assert.equal(forwarded.url, webhook);
  assert.deepEqual(forwarded.body, Buffer.from(raw));
  assert.equal(forwarded.headers["stripe-signature"], first);
  assert.equal(server.completed(), event.id);
  await post(raw, signStripeWebhookPayload(raw, target.secret, now - 1));
  assert.equal(server.redelivered(), false);
  server.armRedelivery();
  assert.throws(() => server.armRedelivery());
  await post(raw, first);
  await post(raw.replace(event.id, "evt_" + id()));
  assert.equal(server.redelivered(), false);
  assert.equal((await post()).status, 200);
  assert.equal(server.redelivered(), true);
  assert.equal(server.completed(), event.id);
});
