import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { DefaultIdentityAdapter } from "../apps/api/dist/adapters/identity.js";
import { StripePaymentAdapter } from "../apps/api/dist/adapters/payment.js";
import { createApp } from "../apps/api/dist/app.js";
import { createDatabase } from "../apps/api/dist/db/client.js";
import { pendingSettlements } from "../apps/api/dist/db/schema.js";
import { signStripeWebhookPayload } from "../apps/api/dist/services/webhook.service.js";
import { pilotId } from "./company-stack.mjs";
import { fakeStripe } from "./ticket-auto-fixture.mjs";
import { rehearseDispute } from "./ticket-dispute.mjs";

async function fixture(t) {
  const store = await createDatabase({ companyId: pilotId });
  t.after(() => store.close());
  const { db } = store;
  const writes = [], stages = [], actions = [];
  const stripe = fakeStripe(writes, "pm_card_createDispute");
  const paymentAdapter = new StripePaymentAdapter(stripe, "https://pilot.example.invalid");
  paymentAdapter.stripeLiveMode = false;
  const webhookSecret = randomUUID();
  const { app, services } = createApp({
    db, paymentAdapter, webhookSecret, identityAdapter: new DefaultIdentityAdapter(randomUUID())
  });
  stripe.refunds.list = async ({ payment_intent }) => {
    const source = await stripe.paymentIntents.retrieve(payment_intent);
    assert.ok(source.confirm && source.metadata.ticketRehearsal);
    return { data: [], has_more: false };
  };
  const event = "evt_" + randomUUID(), dispute = "dp_" + randomUUID();
  async function deliver(paymentIntentId) {
    const object = { id: dispute, payment_intent: paymentIntentId, reason: "fraudulent" };
    const body = JSON.stringify({ id: event, type: "charge.dispute.created", livemode: false, data: { object } });
    const response = await app.request("/companies/" + pilotId + "/webhooks/stripe", {
      method: "POST", body, headers: { "stripe-signature": signStripeWebhookPayload(body, webhookSecret) }
    });
    assert.equal(response.status, 200);
    actions.push((await response.json()).action);
    return event;
  }
  const run = waitForDispute => rehearseDispute({
    db, stripe, app, services, stage: label => stages.push(label), waitForDispute
  });
  return { db, stripe, run, deliver, writes, stages, actions };
}

for (const early of [false, true]) {
  test("a signed dispute arriving " + (early ? "before" : "after") + " issuance freezes the seller once", async t => {
    const site = await fixture(t);
    if (early) {
      const confirm = site.stripe.paymentIntents.confirm;
      site.stripe.paymentIntents.confirm = async (id, body, opts) => {
        const receipt = await confirm(id, body, opts);
        await site.deliver(id);
        return receipt;
      };
    }
    const result = await site.run(async paymentId => {
      if (!early) await site.deliver(paymentId);
      return site.deliver(paymentId);
    });
    assert.deepEqual(site.actions, [
      early ? "DISPUTE_QUEUED" : "DISPUTE_FROZEN_AND_EVIDENCE_COLLECTED", "DISPUTE_ALREADY_RECORDED"
    ]);
    assert.equal(result.frozen, 1);
    assert.equal(result.refunded, 0);
    assert.deepEqual(site.writes, ["cus_", "seti_", "pi_", "pi_", "confirm", "delete"]);
    assert.doesNotMatch(site.stages.join(" "), /(?:cus|seti|pi|re|evt|dp)_|@/);
  });
}

test("an unrelated dispute leaves the settlement held and cannot authorize a refund", async t => {
  const site = await fixture(t);
  await assert.rejects(site.run(() => site.deliver("pi_" + randomUUID())), /incomplete at frozen seller/);
  const [item] = await site.db.select().from(pendingSettlements);
  assert.equal(item.status, "HELD");
  assert.equal(item.attemptedAt, null);
  assert.deepEqual(site.writes, ["cus_", "seti_", "pi_", "pi_", "confirm", "delete"]);
});

test("a missing receiver stops before any write and the wrong event cannot prove a freeze", async t => {
  const site = await fixture(t);
  await assert.rejects(site.run());
  assert.deepEqual(site.writes, []);
  await assert.rejects(site.run(async paymentId => {
    await site.deliver(paymentId);
    return "evt_" + randomUUID();
  }), /incomplete at blocked seller release and dispute audit/);
  assert.equal(site.writes.at(-1), "delete");
});

test("a local hold alone cannot mask a seller refund in Stripe", async t => {
  const site = await fixture(t);
  site.stripe.refunds.list = async () => ({ data: [{ id: randomUUID() }], has_more: false });
  await assert.rejects(site.run(site.deliver), /incomplete at provider check/);
  assert.equal(site.writes.at(-1), "delete");
});
