import assert from "node:assert/strict";
import { hash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { DefaultIdentityAdapter } from "../apps/api/dist/adapters/identity.js";
import { createApp } from "../apps/api/dist/app.js";
import { createDatabase } from "../apps/api/dist/db/client.js";
import { provisionOperator } from "../apps/api/dist/services/staff.service.js";
import { pilotId } from "./company-stack.mjs";
import { inspectPilot, pendingSale, prepareSale, saleEvidence } from "./deployed-evidence.mjs";
import { makePayments } from "./load/provider.mjs";

test("deployment evidence follows the verified fan, payment, seat and logout in one isolated store", async t => {
  const store = await createDatabase({ companyId: pilotId });
  t.after(store.close);
  const db = store.db;
  const payments = makePayments("test");
  const address = () => randomUUID() + "@example.invalid";
  const email = address();
  let code;
  const { services } = createApp({
    db, paymentAdapter: payments.adapter, webhookSecret: randomUUID(),
    identityAdapter: new DefaultIdentityAdapter(randomUUID()), verification: { providers: {}, pepper: randomUUID() },
    deliverCode: async (_email, value) => { code = value; }
  });
  const check = input => inspectPilot(db.$client, services.ticketing, { company: pilotId, ...input });
  const prepare = { mode: "prepare", eventName: "Ticket pilot" };
  await assert.rejects(check(prepare));
  const admin = await provisionOperator(db, address(), "ORGANIZER_ADMIN");
  await services.auth.mintSession(admin.id);
  await assert.rejects(check({ ...prepare, company: "unrelated" }));
  const { eventId, tierId } = await check(prepare);
  await assert.rejects(check(prepare));
  const { challengeId } = await services.auth.requestFanCode(email);
  const fan = await services.auth.verifyOtp({ challengeId, code });
  const reservation = await services.direct.start({
    requestId: randomUUID(), eventId, tierId, identityId: fan.identity.id,
    quantity: 1, amountCents: 100, currency: "USD"
  });
  const pending = { eventId, mode: "pending" };
  const { sessionId, checkoutId } = await check(pending);
  assert.equal(checkoutId, reservation.checkoutId);
  const paid = {
    eventId, sessionId, mode: "paid", loggedOut: false, emailHash: hash("sha256", email),
    paymentIntentId: payments.intentId(checkoutId)
  };
  await assert.rejects(check(paid));
  payments.complete(checkoutId);
  await services.direct.status(checkoutId, fan.identity.id);
  await assert.rejects(check(pending));
  assert.deepEqual(await check(paid), { orders: 1, tickets: 1, sessions: 1, refunds: 0, loggedOut: false });
  for (const overrides of [{ paymentIntentId: "wrong" }, { sessionId: "wrong" }, { loggedOut: true },
    { eventId: "other" }, { emailHash: hash("sha256", address()) }]) {
    await assert.rejects(check({ ...paid, ...overrides }));
  }
  await services.auth.revokeSession(fan.sessionToken);
  await assert.rejects(check(paid));
  assert.equal((await check({ ...paid, loggedOut: true })).loggedOut, true);
  await services.auth.mintSession(fan.identity.id);
  await assert.rejects(check({ ...paid, loggedOut: true }));
});

test("the Compose runner passes only validated references over stdin and suppresses private errors", () => {
  const email = randomUUID() + "@example.invalid";
  const eventId = "evt_" + randomUUID().slice(-12);
  const tierId = "tier_" + randomUUID().slice(-12);
  const sessionId = "cs_test_" + randomUUID().replaceAll("-", "");
  const paymentIntentId = "pi_" + randomUUID().replaceAll("-", "");
  const checkoutId = randomUUID();
  const result = { orders: 1, tickets: 1, sessions: 1, refunds: 0, loggedOut: false };
  const fixture = { eventId, tierId, eventName: "Ticket pilot" };
  const outputs = [fixture, { sessionId, checkoutId }, result, { ...result, email }];
  const calls = [];
  const compose = (args, { input }) => {
    calls.push({ args, input });
    if (!outputs.length) throw new Error(email);
    return JSON.stringify(outputs.shift());
  };
  const args = { compose, eventId, email, sessionId, paymentIntentId };
  assert.deepEqual(prepareSale(args), fixture);
  assert.deepEqual(pendingSale(args), { sessionId, checkoutId });
  assert.deepEqual(saleEvidence(args), result);
  for (let i = 0; i < 2; i++)
    assert.throws(() => saleEvidence(args), { message: "Deployed ticket pilot check failed at paid." });
  assert.throws(() => saleEvidence({ ...args, sessionId: "cs_live_" + randomUUID() }));
  assert.throws(() => pendingSale({ ...args, eventId: email }));
  assert.equal(calls.length, 5);
  for (const call of calls) {
    assert.deepEqual(call.args, ["exec", "-T", "api", "node", "--input-type=module", "-"]);
    assert.ok(!call.input.includes(email));
  }
});
