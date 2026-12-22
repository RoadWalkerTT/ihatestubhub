import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { DefaultIdentityAdapter } from "../apps/api/dist/adapters/identity.js";
import { StripePaymentAdapter } from "../apps/api/dist/adapters/payment.js";
import { createApp } from "../apps/api/dist/app.js";
import { createDatabase } from "../apps/api/dist/db/client.js";
import { identities, paymentRechecks, pendingSettlements } from "../apps/api/dist/db/schema.js";
import { provisionOperator } from "../apps/api/dist/services/staff.service.js";
import { signStripeWebhookPayload } from "../apps/api/dist/services/webhook.service.js";
import { pilotId } from "./company-stack.mjs";
import { recoverAuto } from "./ticket-auto-recovery.mjs";
import { fakeStripe } from "./ticket-auto-fixture.mjs";

async function pilot(t) {
  const store = await createDatabase({ companyId: pilotId });
  t.after(() => store.close());
  const { db } = store;
  const writes = [], stages = [];
  const stripe = fakeStripe(writes);
  const identityAdapter = new DefaultIdentityAdapter(randomUUID());
  const webhookSecret = randomUUID();
  let current;
  const restart = async () => {
    const paymentAdapter = new StripePaymentAdapter(stripe, "https://pilot.example.invalid");
    current = { db, ...createApp({ db, identityAdapter, paymentAdapter, webhookSecret }) };
    return current;
  };
  const start = await restart();
  const run = verifyRefund => recoverAuto({
    ...start, stripe, restart, stage: label => stages.push(label), verifyRefund
  });
  return { ...start, stripe, writes, stages, run, current: () => current, webhookSecret };
}

test("a lost Auto-Buy receipt survives restart, operator recheck and signed refund replays", async t => {
  const site = await pilot(t);
  const deliveries = [];
  const result = await site.run(async id => {
    const { app } = site.current();
    assert.notEqual(app, site.app);
    const object = await site.stripe.refunds.retrieve(id);
    assert.equal(object.id, id);
    const body = JSON.stringify({ id: randomUUID(), type: "refund.created", livemode: false, data: { object } });
    const signature = signStripeWebhookPayload(body, site.webhookSecret);
    for (let i = 0; i < 2; i++) {
      const response = await app.request("/companies/" + pilotId + "/webhooks/stripe", {
        method: "POST", body, headers: { "content-type": "application/json", "stripe-signature": signature }
      });
      assert.equal(response.status, 200);
      deliveries.push((await response.json()).action);
    }
  });
  assert.deepEqual(result, {
    interrupted: true, restarted: true, rechecked: true, reissued: 1, refunded: 1, customerDeleted: true
  });
  assert.deepEqual(site.writes, ["cus_", "seti_", "pi_", "pi_", "confirm", "re_", "delete"]);
  assert.deepEqual(deliveries, ["REFUND_CHECKED", "REFUND_CHECKED"]);
  assert.deepEqual((await site.db.select().from(paymentRechecks)).map(row => row.kind), ["AUTO"]);
  assert.deepEqual((await site.db.select().from(pendingSettlements)).map(row => row.status), ["RELEASED"]);
  assert.doesNotMatch(site.stages.join(" "), /(?:cus|seti|pi|re)_|@/);
});

test("live or unverified mode is rejected before any local or provider writes", async t => {
  const site = await pilot(t);
  const original = site.stripe.paymentMethods.retrieve;
  for (const livemode of [true, undefined]) {
    site.stripe.paymentMethods.retrieve = async method => ({ ...await original(method), livemode });
    await assert.rejects(site.run(), /incomplete at sandbox check/);
  }
  site.stripe.paymentMethods.retrieve = original;
  site.services.exchange.paymentAdapter.stripeLiveMode = true;
  await assert.rejects(site.run(), /incomplete at sandbox check/);
  assert.deepEqual(site.writes, []);
  assert.deepEqual(await site.db.select().from(identities), []);
});

test("a populated pilot is left alone", async t => {
  const site = await pilot(t);
  await provisionOperator(site.db, randomUUID() + "@example.invalid", "ORGANIZER_ADMIN");
  await assert.rejects(site.run(), /incomplete at empty pilot/);
  assert.deepEqual(site.writes, []);
  assert.equal((await site.db.select().from(identities)).length, 1);
});

test("a failed provider setup is redacted and the test customer is removed", async t => {
  const site = await pilot(t);
  site.stripe.setupIntents.create = async () => { throw new Error("private provider details"); };
  await assert.rejects(site.run(), {
    message: "Auto-Buy rehearsal incomplete at test customer and off-session authorization"
  });
  assert.deepEqual(site.writes, ["cus_", "delete"]);
  assert.doesNotMatch(site.stages.join(" "), /private provider details/);
});

test("a missing signed refund cannot pass on the API receipt alone", async t => {
  const site = await pilot(t);
  await assert.rejects(site.run(async () => { throw new Error("missing callback"); }), {
    message: "Auto-Buy rehearsal incomplete at signed refund callback"
  });
  assert.deepEqual(site.writes, ["cus_", "seti_", "pi_", "pi_", "confirm", "re_", "delete"]);
});
