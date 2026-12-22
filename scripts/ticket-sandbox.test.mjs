import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { StripePaymentAdapter } from "../apps/api/dist/adapters/payment.js";
import { stripeMode } from "../apps/api/dist/readiness.js";
import { signStripeWebhookPayload } from "../apps/api/dist/services/webhook.service.js";
import { settings, verifyForwardedStripe } from "./provider-checks.mjs";
import { forwardTicketEvents } from "./stripe-sandbox.mjs";
import { collector, ticketCredentials } from "./ticket-sandbox.mjs";

const random = () => randomUUID().replaceAll("-", "");
const account = "acct_" + random();
const key = "rkcs_test_" + random();
const env = { TICKET_TRIAL_ACCOUNT_ID: account, TICKET_TRIAL_TEST_KEY: key };

test("the CLI trial requires a separate opt-in and never borrows deployment or hosting keys", () => {
  assert.deepEqual(settings([], env), { mode: "local" });
  assert.deepEqual(settings(["--stripe-forwarded"], env), { mode: "forwarded" });
  assert.throws(() => settings(["--stripe-forwarded", "--stripe-sandbox"], env));
  assert.deepEqual(ticketCredentials(env), { account, key });
  for (const overrides of [
    { TICKET_TRIAL_ACCOUNT_ID: undefined }, { TICKET_TRIAL_TEST_KEY: undefined },
    { TICKET_TRIAL_TEST_KEY: "sk_live_" + random() }, { HOSTING_STRIPE_ACCOUNT_ID: account },
    { HOSTING_STRIPE_TEST_KEY: key }, { STRIPE_SECRET_KEY: key },
    { PILOT_STRIPE_SECRET_KEY: key }, { PILOT_STRIPE_TEST_KEY: key }
  ]) assert.throws(() => ticketCredentials({ ...env, ...overrides }), /Dedicated ticket sandbox/);
  assert.equal(new StripePaymentAdapter(key, "https://trial.example.invalid").stripeLiveMode, false);
  assert.equal(stripeMode(key), undefined);
});

test("the wrong account or an unverified card stops before a sandbox write", async () => {
  for (const [id, livemode] of [[account, true], [account, undefined], ["acct_" + random(), false]]) {
    let writes = 0;
    const stripe = {
      accounts: { retrieve: async () => ({ id }) },
      paymentMethods: { retrieve: async () => ({
        object: "payment_method", type: "card", card: { brand: "visa" }, customer: null, livemode
      }) },
      checkout: { sessions: { async create() { writes++; } } }
    };
    await assert.rejects(verifyForwardedStripe(stripe, account), /test card access|dedicated ticket/);
    assert.equal(writes, 0);
  }
});

test("the ticket CLI sends only the three pilot events to its own local API and removes its profile", async () => {
  let dir, stopped = false;
  const secret = "whsec_" + random();
  const trial = await forwardTicketEvents(4500, key, (_bin, args, options) => {
    dir = options.cwd;
    assert.equal(options.env.HOME, dir);
    assert.equal(options.env.STRIPE_API_KEY, key);
    assert.ok(!args.join(" ").includes(key) && !args.includes("--live"));
    assert.equal(args[args.indexOf("--events-from") + 1], "@self");
    assert.equal(args[args.indexOf("--forward-to") + 1],
      "http://127.0.0.1:4500/companies/ticket-pilot/webhooks/stripe");
    assert.equal(args[args.indexOf("--events") + 1],
      "checkout.session.expired,refund.created,charge.dispute.created");
    const child = Object.assign(new EventEmitter(), {
      exitCode: null, stdout: new PassThrough(), stderr: new PassThrough(), kill() { stopped = true; }
    });
    setImmediate(() => child.stdout.end("Ready! " + secret + "\n"));
    return child;
  });
  assert.equal(trial.secret, secret);
  trial.stop();
  assert.ok(stopped && !existsSync(dir));
});

test("the collector rejects altered, live and cross-account events and preserves bytes across restart", async () => {
  const secret = randomUUID();
  const id = randomUUID();
  const payload = { id: randomUUID(), type: "checkout.session.expired", livemode: false, data: { object: { id } } };
  const body = JSON.stringify(payload, null, 2);
  const sign = value => signStripeWebhookPayload(value, secret);
  const signature = sign(body);
  let hits = 0, restarted = false;
  const sink = collector(() => ({
    app: { async request(path, init) {
      hits++;
      assert.ok(restarted);
      assert.equal(path, "/companies/ticket-pilot/webhooks/stripe");
      assert.equal(init.body, body);
      assert.equal(init.headers["stripe-signature"], signature);
      return Response.json({ action: "CHECKOUT_CHECKED" });
    } }
  }), () => secret);
  sink.expiries.set(id, null);
  assert.equal(await sink.accept(body + " ", signature), 400);
  for (const overrides of [{ livemode: true }, { livemode: undefined }, { account }, { context: account }]) {
    const bad = JSON.stringify({ ...payload, ...overrides });
    assert.equal(await sink.accept(bad, sign(bad)), 400);
  }
  assert.equal(sink.expiries.get(id), null);
  assert.equal(await sink.accept(body, signature), 200);
  assert.equal(hits, 0);
  restarted = true;
  for (let i = 0; i < 2; i++) assert.equal(await sink.expiries.get(id)(), "CHECKOUT_CHECKED");
  assert.equal(hits, 2);
});
