// Run only against the disposable store owned by the ticket provider trial.
// The callback collector returns the original signed request, never a re-signed event.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { databaseCompany } from "../apps/api/dist/db/client.js";
import { directSales, events, identities, orders, paymentRechecks, tickets } from "../apps/api/dist/db/schema.js";
import { provisionOperator } from "../apps/api/dist/services/staff.service.js";
import { pilotId } from "./company-stack.mjs";

export async function recoverCheckout({ open, restart, expire, stage }) {
  let { db, app, services } = open();
  const checkTarget = () => {
    assert.equal(databaseCompany(db), pilotId);
    assert.ok(services.direct.db === db && services.ticketing.db === db);
    assert.equal(services.direct.payments.stripeLiveMode, false);
  };
  checkTarget();
  for (const table of [events, identities]) {
    assert.equal((await db.select({ id: table.id }).from(table).limit(1)).length, 0);
  }
  const buyer = await services.ticketing.registerIdentity({
    email: randomUUID() + "@example.invalid", displayName: "Fan", phoneNumber: "+14155550017"
  });
  const admin = await provisionOperator(db, randomUUID() + "@example.invalid", "ORGANIZER_ADMIN");
  const customer = (await services.auth.mintSession(buyer.id)).sessionToken;
  const operator = (await services.auth.mintSession(admin.id)).sessionToken;
  const { event, tiers: [tier] } = await services.ticketing.createEvent({
    name: "Recovery", slug: "recovery", city: "Test City", venueName: "Hall",
    startsAt: new Date(Date.now() + 86400000), allocation: "DIRECT", currency: "USD",
    policyConfig: { identityVerificationLevel: "EMAIL_ONLY", maxTicketsPerIdentity: 1 },
    tiers: [{ name: "General", faceValueCents: 100, totalCapacity: 1 }]
  });
  const post = async (path, token, data, expected) => {
    const response = await app.request("/companies/" + pilotId + "/api/" + path, {
      method: "POST", body: JSON.stringify(data),
      headers: { authorization: "Bearer " + token, "content-type": "application/json" }
    });
    assert.equal(response.status, expected);
    return response.json();
  };
  const buy = requestId => post("events/" + event.id + "/purchase", customer, {
    tierId: tier.id, quantity: 1, amountCents: 100, currency: "USD", requestId
  }, 202);
  const rows = () => db.select().from(directSales);
  for (const interrupt of [false, true]) {
    stage("direct ticket reservation and lost response retry");
    const requestId = randomUUID();
    const initial = await buy(requestId);
    assert.ok(initial.status === "PENDING" && initial.checkoutUrl);
    const retry = await buy(requestId);
    const id = initial.checkoutId;
    assert.ok(id && retry.checkoutId === id && retry.status === "PENDING");
    const sales = await rows();
    assert.equal(sales.length, interrupt ? 2 : 1);
    const order = sales.find(item => item.id === id);
    assert.ok(order?.sessionId && order.identityId === buyer.id && order.status === "PENDING");
    stage("direct checkout expiry and signed notification");
    const deliver = await expire(order);
    if (interrupt) {
      // The signed event has reached the listener, but the application has not
      // seen it. Reopen storage, check the provider, then deliver it twice.
      stage("restart with missed callback and organizer payment recheck");
      ({ db, app, services } = await restart());
      checkTarget();
      assert.ok((await rows()).some(item => item.id === id && item.status === "PENDING"));
      const path = "organizer/payments/PRIMARY/" + id + "/recheck";
      await post(path, customer, {}, 403);
      const result = await post(path, operator, {}, 200);
      assert.equal(result.outcome, "CHECKED");
      assert.equal(result.after, "EXPIRED");
      const checks = await db.select().from(paymentRechecks);
      assert.equal(checks.length, 1);
      const [check] = checks;
      assert.ok(check.operatorId === admin.id && check.reference === id && check.kind === "PRIMARY");
      assert.ok(check.beforeStatus === "PENDING" && check.afterStatus === "EXPIRED" && check.outcome === "CHECKED");
      await post(path, operator, {}, 409);
    }
    stage("signed expiry replay and inventory reconciliation");
    for (let i = 0; i < 2; i++) {
      assert.equal(await deliver(), "CHECKOUT_CHECKED");
      assert.ok((await rows()).every(item => item.status === "EXPIRED" && !item.orderId && !item.paymentIntentId));
      const catalog = (await services.ticketing.listEvents()).find(item => item.id === event.id);
      assert.equal(catalog.tiers[0].heldCount, 0);
      assert.equal(catalog.tiers[0].allocatedCount, 0);
      assert.equal((await db.select().from(orders)).length, 0);
      assert.equal((await db.select().from(tickets)).length, 0);
    }
  }
}
