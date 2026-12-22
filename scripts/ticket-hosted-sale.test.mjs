import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { DefaultIdentityAdapter } from "../apps/api/dist/adapters/identity.js";
import { StripePaymentAdapter } from "../apps/api/dist/adapters/payment.js";
import { createApp } from "../apps/api/dist/app.js";
import { createDatabase } from "../apps/api/dist/db/client.js";
import { identities, orders, tickets } from "../apps/api/dist/db/schema.js";
import { signStripeWebhookPayload } from "../apps/api/dist/services/webhook.service.js";
import { pilotId } from "./company-stack.mjs";
import { recoverHostedSale } from "./ticket-hosted-sale.mjs";

// The fake SDK has no network fallback. Only the simulated browser can mark
// this test session paid. Redelivery goes through the restarted API's route.
async function fixture(t) {
  const { db, close } = await createDatabase({ companyId: pilotId });
  t.after(close);
  const webhookSecret = randomUUID(), eventId = "evt_" + randomUUID();
  const stages = [], writes = [];
  const session = { id: "cs_test_" + randomUUID(), livemode: false };
  const stripe = {
    paymentMethods: { retrieve: async () => ({
      object: "payment_method", type: "card", card: { brand: "visa" }, livemode: false, customer: null
    }) },
    checkout: { sessions: {
      async create(body, options) {
        assert.equal(options.idempotencyKey, "checkout:" + body.client_reference_id);
        const price = body.line_items[0].price_data;
        writes.push("create");
        Object.assign(session, body, {
          amount_total: price.unit_amount, currency: price.currency, status: "open",
          payment_status: "unpaid", url: "https://checkout.stripe.com/c/pay/" + session.id
        });
        return { id: session.id };
      },
      async retrieve(id) {
        assert.equal(id, session.id);
        return session;
      },
      async expire(id) {
        assert.equal(id, session.id);
        writes.push("expire");
        session.status = "expired";
      }
    } }
  };
  const paymentAdapter = new StripePaymentAdapter(stripe, "https://trial.example.invalid");
  paymentAdapter.stripeLiveMode = false;
  const identityAdapter = new DefaultIdentityAdapter(randomUUID());
  let current;
  const restart = () => {
    current = { db, ...createApp({ db, paymentAdapter, identityAdapter, webhookSecret }) };
    return current;
  };
  const options = {
    ...restart(), stripe, restart, stage: label => stages.push(label),
    async openCheckout(url, id) {
      assert.equal(url, session.url);
      assert.equal(id, session.id);
      writes.push("pay");
      Object.assign(session, {
        status: "complete", payment_status: "paid", payment_intent: {
          id: "pi_" + randomUUID(), status: "succeeded", livemode: false, amount_received: 100,
          currency: "usd", metadata: session.payment_intent_data.metadata
        }
      });
    },
    async waitForPayment(id) {
      assert.equal(id, session.id);
      return eventId;
    },
    async waitForRedelivery(id) {
      assert.equal(id, eventId);
      assert.notEqual(current.app, options.app);
      const body = JSON.stringify({
        id, type: "checkout.session.completed", livemode: false, data: { object: session }
      });
      const result = await current.app.request("/companies/" + pilotId + "/webhooks/stripe", {
        method: "POST", body, headers: { "stripe-signature": signStripeWebhookPayload(body, webhookSecret) }
      });
      assert.equal(result.status, 200);
      assert.equal((await result.json()).action, "CHECKOUT_CHECKED");
    }
  };
  return { options, writes, session, stages, paymentAdapter };
}

test("the hosted payment is recovered once before the provider resends its notification", async t => {
  const { options, writes } = await fixture(t);
  assert.deepEqual(await recoverHostedSale(options), { recovered: true, redelivered: true, issued: 1 });
  await assert.rejects(recoverHostedSale(options), /empty ticket pilot/);
  assert.deepEqual(writes, ["create", "pay"]);
});

test("live mode or a non-test provider stops before the rehearsal writes anything", async t => {
  const { options, writes, paymentAdapter } = await fixture(t);
  paymentAdapter.stripeLiveMode = true;
  await assert.rejects(recoverHostedSale(options), /test mode/);
  paymentAdapter.stripeLiveMode = false;
  options.stripe.paymentMethods.retrieve = async () => ({ livemode: true });
  await assert.rejects(recoverHostedSale(options), /test mode/);
  assert.deepEqual(writes, []);
  assert.deepEqual(await options.db.select().from(identities), []);
});

test("an abandoned Checkout expires its unpaid session and never logs the URL", async t => {
  const { options, stages, writes, session } = await fixture(t);
  options.openCheckout = async url => { throw new Error(url); };
  await assert.rejects(recoverHostedSale(options), {
    message: "Hosted sale incomplete at Checkout hosted payment and first signed notification"
  });
  assert.deepEqual(writes, ["create", "expire"]);
  assert.equal(session.status, "expired");
  assert.doesNotMatch(stages.join(" "), /https|cs_test_/);
});

test("the first failed status lookup still allows cleanup of the persisted session", async t => {
  const { options, writes, session } = await fixture(t);
  const sessions = options.stripe.checkout.sessions;
  const retrieve = sessions.retrieve;
  sessions.retrieve = async () => {
    sessions.retrieve = retrieve;
    throw new Error("Simulated interruption");
  };
  await assert.rejects(recoverHostedSale(options), /reservation and retry/);
  assert.deepEqual(writes, ["create", "expire"]);
  assert.equal(session.status, "expired");
});

test("a mismatched provider receipt cannot trigger ticket issuance", async t => {
  const { options, writes, session } = await fixture(t);
  options.waitForPayment = async () => {
    session.payment_intent.amount_received = 99;
    return "evt_" + randomUUID();
  };
  await assert.rejects(recoverHostedSale(options), /paid receipt/);
  assert.deepEqual(await options.db.select().from(tickets), []);
  assert.deepEqual(writes, ["create", "pay"]);
});

test("a redelivery timeout preserves the recovered order without reporting delivery", async t => {
  const { options, stages, writes } = await fixture(t);
  options.waitForRedelivery = async () => false;
  await assert.rejects(recoverHostedSale(options), /awaiting provider redelivery/);
  assert.match(stages.at(-1), /payment recovered/);
  assert.equal((await options.db.select().from(orders)).length, 1);
  assert.equal((await options.db.select().from(tickets)).length, 1);
  assert.deepEqual(writes, ["create", "pay"]);
});
