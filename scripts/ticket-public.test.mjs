import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { signStripeWebhookPayload } from "../apps/api/dist/services/webhook.service.js";
import { gateway, signedEvents } from "./ticket-public-gateway.mjs";
import { resend, withVerifiedTunnel } from "./ticket-public.mjs";

test("a failed DNS check can retry, a registered trial must never run twice", async () => {
  let opened = 0, trials = 0;
  const options = { stage() {}, signal: new AbortController().signal, server: { port: 4000 } };
  const tunnel = async (_, run) => {
    opened++;
    await run("https://test.example.invalid");
  };
  const verify = async () => { if (opened === 1) throw new Error("DNS pending"); };
  const trial = async () => {
    trials++;
    throw new Error("Payment result unavailable");
  };
  await assert.rejects(withVerifiedTunnel(options, trial, tunnel, verify), /Payment result/);
  assert.equal(opened, 2);
  assert.equal(trials, 1);
});

const random = () => randomUUID().replaceAll("-", "");
const secret = random();
const session = "cs_test_" + random();
const eventId = "evt_" + random();

test("a failed delivery only recovers on a newer signature for the same event and Checkout session", async () => {
  const handled = [];
  let generation = 0;
  const sink = signedEvents(secret, () => ({ app: {
    request(path, init) {
      assert.equal(path, "/companies/ticket-pilot/webhooks/stripe");
      handled.push({ generation, ...init });
      return Response.json({ action: "CHECKOUT_CHECKED" });
    }
  } }));
  sink.expectSession(session);
  const now = Math.floor(Date.now() / 1000);
  const body = JSON.stringify({
    type: "checkout.session.completed", id: eventId, livemode: false,
    data: { object: { id: session, payment_status: "paid" } }
  });
  const first = signStripeWebhookPayload(body, secret, now - 2);
  const next = signStripeWebhookPayload(body, secret, now);
  const send = text => sink.receive(text, signStripeWebhookPayload(text, secret));
  assert.equal(await sink.receive(body + " ", first), 400);
  assert.equal(await send(body.replace("false", "true")), 400);
  assert.equal(await send(body.replace(session, "cs_test_other")), 400);
  assert.equal(await send(body.replace("paid", "unpaid")), 400);
  assert.equal(sink.missed(), undefined);
  assert.equal(await sink.receive(body, first), 503);
  assert.equal(sink.missed(), eventId);
  assert.equal(await sink.receive(body, next), 503);
  generation++;
  sink.resume(eventId);
  assert.equal(await sink.receive(body, first), 503);
  assert.equal(await send(body.replace(eventId, "evt_other")), 503);
  assert.equal(handled.length, 0);
  assert.equal(sink.completed(), false);
  assert.equal(await sink.receive(body, next), 200);
  assert.ok(sink.completed());
  assert.equal(handled[0].generation, 1);
  assert.equal(handled[0].body, body);
  assert.equal(handled[0].headers["stripe-signature"], next);
});

test("public dispute callbacks apply only to the expected buyer payment", async () => {
  const intent = "pi_" + random();
  let calls = 0;
  const sink = signedEvents(secret, () => ({ app: {
    request() {
      calls++;
      return Response.json({ action: calls === 1 ? "DISPUTE_QUEUED" : "DISPUTE_ALREADY_RECORDED" });
    }
  } }));
  sink.expectBuyerIntent(intent);
  const send = async (id, props) => {
    const body = JSON.stringify({
      id: eventId, type: "charge.dispute.created", livemode: false, ...props,
      data: { object: { id: "dp_" + random(), payment_intent: id } }
    });
    return sink.receive(body, signStripeWebhookPayload(body, secret));
  };
  assert.equal(await send(intent, { account: "acct_other" }), 400);
  assert.equal(await send(intent, { livemode: true }), 400);
  assert.equal(await send("pi_other"), 400);
  assert.equal(calls, 0);
  assert.equal(await send(intent), 200);
  const notice = sink.dispute(intent);
  assert.equal(notice.id, eventId);
  assert.equal(await notice.deliver(), "DISPUTE_ALREADY_RECORDED");
  assert.equal(calls, 2);
});

test("the gateway exposes one invitation and a neutral return, never a general API or customer session", async t => {
  const server = await gateway();
  t.after(() => server.close());
  const local = "http://127.0.0.1:" + server.port;
  const get = path => fetch(local + path, { redirect: "manual" });
  for (const path of ["/organizer", "/api-proxy/api/wallet", "/api-proxy/health", "/?checkout=other"])
    assert.equal((await get(path)).status, 404);
  const valid = {
    id: session, url: "https://checkout.stripe.com/opaque-path", client_reference_id: randomUUID(),
    status: "open", payment_status: "unpaid", livemode: false, amount_total: 100, currency: "usd"
  };
  for (const overrides of [{ url: "https://checkout.stripe.com.example.invalid/" }, { livemode: true },
    { status: "complete" }, { currency: "eur" }, { id: "cs_live_other" }, { amount_total: 101 }])
    assert.throws(() => server.offer({ ...valid, ...overrides }));
  const invitation = server.offer(valid);
  const redirect = await get(invitation);
  assert.equal(redirect.status, 303);
  assert.equal(redirect.headers.get("location"), valid.url);
  assert.equal(redirect.headers.get("referrer-policy"), "no-referrer");
  assert.equal((await get(invitation)).status, 404);
  assert.equal((await fetch(local + "/api-proxy/webhooks/stripe", { method: "POST" })).status, 400);
  assert.ok(!server.returned());
  const returned = await get("/?checkout=" + valid.client_reference_id);
  assert.equal(returned.status, 200);
  assert.equal(returned.headers.get("set-cookie"), null);
  assert.ok(server.returned());
});

test("the Stripe CLI can only resend a test event to the selected endpoint and removes temporary state", async () => {
  const key = "sk_test_" + random(), endpointId = "we_" + random();
  let dir;
  const send = async (bin, args, options) => {
    dir = options.cwd;
    assert.ok(existsSync(dir));
    assert.deepEqual(args, ["events", "resend", eventId, "--webhook-endpoint", endpointId, "--confirm"]);
    assert.equal(options.env.STRIPE_API_KEY, key);
    assert.equal(options.env.HOME, dir);
    throw new Error(key);
  };
  await assert.rejects(resend({ key: key.replace("test", "live"), endpointId, eventId }, send), /Invalid/);
  assert.equal(dir, undefined);
  await assert.rejects(resend({ key, endpointId, eventId }, send), { message: "Stripe event resend unavailable." });
  assert.ok(dir && !existsSync(dir));
});
