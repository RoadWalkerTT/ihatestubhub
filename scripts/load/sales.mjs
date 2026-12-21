import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { POLICY_PRESETS } from "@ihatestubhub/core";
import { directSales, orders, tickets } from "../../apps/api/dist/db/schema.js";
import { settle } from "./provider.mjs";

const rounds = new WeakMap();

async function fixture(site, count, capacity) {
  const amountCents = 2000;
  // Matching public slugs on the two hosts must still select distinct inventory.
  const round = (rounds.get(site) ?? 0) + 1;
  rounds.set(site, round);
  const { event, tiers: [tier] } = await site.services.ticketing.createEvent({
    name: site.id + " sale", slug: "sale-" + round, city: "London", venueName: "Stadium",
    startsAt: new Date(Date.now() + 86400000), allocation: "DIRECT", currency: "USD",
    policyConfig: {
      ...POLICY_PRESETS.STRICT_FACE_VALUE, identityVerificationLevel: "EMAIL_ONLY", maxTicketsPerIdentity: 1
    },
    tiers: [{ name: "Stand", faceValueCents: amountCents, totalCapacity: capacity }]
  });
  const path = "/api/events/" + event.id + "/purchase";
  const requests = Array.from({ length: count }, (_, i) => ({
    path, token: site.fans[i].token,
    body: { tierId: tier.id, quantity: 1, amountCents, currency: event.currency, requestId: randomUUID() }
  }));
  const inventory = async (allocated, held) => {
    const { events } = await site.call("/api/events", {});
    const current = events.find(row => row.id === event.id)?.tiers[0];
    assert.ok(current?.id === tier.id && current.totalCapacity === capacity);
    assert.equal(current.allocatedCount, allocated);
    assert.equal(current.heldCount, held);
    assert.ok(allocated + held <= capacity);
  };
  async function reconcile(buyers, late) {
    await inventory(buyers.length, 0);
    const rows = table => site.db.select().from(table).where(eq(table.eventId, event.id));
    const [sales, paid, issued] = await Promise.all([rows(directSales), rows(orders), rows(tickets)]);
    assert.equal(sales.length, buyers.length + (late ? 1 : 0));
    assert.equal(paid.length, buyers.length);
    assert.equal(issued.length, buyers.length);
    assert.equal(new Set(issued.map(t => t.seatLabel)).size, buyers.length);
    for (const i of buyers) {
      const owner = site.fans[i].id;
      const sale = sales.find(s => s.requestId === requests[i].body.requestId);
      assert.ok(sale?.identityId === owner && sale.status === "PAID" && sale.quantity === 1);
      const order = paid.find(o => o.id === sale.orderId);
      assert.ok(order?.identityId === owner && order.totalChargedCents === amountCents && order.status === "PAID");
      assert.ok(order.paymentIntentId === site.payments.intentId(sale.id));
      assert.ok(order.paymentIntentId === sale.paymentIntentId);
      const ticket = issued.find(t => t.orderId === order.id);
      assert.ok(ticket?.ownerIdentityId === owner && ticket.tierId === tier.id && ticket.status === "ACTIVE");
    }
    const refunds = sales.filter(s => s.status === "REFUNDED");
    if (late) {
      assert.equal(refunds.length, 1);
      const [refund] = refunds;
      assert.ok(refund.id === late && !refund.orderId && refund.refundId === site.payments.refunds.get(late)?.id);
    }
    return { paid: paid.length, refunds: refunds.length };
  }
  return { eventId: event.id, request: i => requests[i], inventory, reconcile };
}

// Capture one idempotency key per buyer before the burst. The outage rehearsal
// can replay the identical request after the registry becomes available again.
export async function prepareSale(site, count) {
  const { eventId, request, reconcile } = await fixture(site, count, count);
  async function buy(i, metric = "mixed") {
    const { path, token, body } = request(i);
    const receipt = await site.call(path, { token, body, expected: [200, 202], metric: metric + ".buy" });
    if (receipt.status === "PAID") return receipt;
    assert.equal(receipt.status, "PENDING");
    const paid = await settle(site, receipt.checkoutId, token, metric);
    const retry = await site.call(path, { token, body, metric: metric + ".retry" });
    assert.ok(retry.status === "PAID" && retry.checkoutId === paid.checkoutId && retry.orderId === paid.orderId);
    return retry;
  }
  const verify = (expected = count) => reconcile(Array.from({ length: expected }, (_, i) => i));
  return { eventId, request, buy, verify };
}

export async function sales(h, n) {
  const count = n / 2;
  const open = new Map();
  const races = new Map();
  for (const site of h.sites) {
    open.set(site, await prepareSale(site, count));
    races.set(site, { ...await fixture(site, count, 1), winners: [] });
  }
  await h.wave("direct", n, (site, i) => open.get(site).buy(i, "direct"));
  await h.wave("direct.race", n, async (site, i) => {
    const race = races.get(site);
    const { path, token, body } = race.request(i);
    const result = await site.call(path, { token, body, expected: [202, 400], metric: "direct.race" });
    if (result.status === "PENDING") race.winners.push({ i, checkoutId: result.checkoutId });
    else assert.equal(result.error, "Not enough tickets available. Choose another quantity or tier.");
  });
  const totals = { paid: 0, expired: 0, refunds: 0, soldOut: 0 };
  for (const site of h.sites) {
    totals.paid += (await open.get(site).verify()).paid;
    const race = races.get(site);
    assert.equal(race.winners.length, 1);
    totals.soldOut += count - race.winners.length;
    const [{ i, checkoutId }] = race.winners;
    await race.inventory(0, 1);
    // Move only this disposable hold's deadline, avoiding a ten-minute wait.
    // Another buyer takes the seat before the first payment notification arrives.
    await site.db.update(directSales).set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(directSales.id, checkoutId));
    await race.inventory(0, 0);
    totals.expired++;
    const next = (i + 1) % count;
    const { path, token, body } = race.request(next);
    const replacement = await site.call(path, { token, body, expected: 202, metric: "direct.released" });
    await race.inventory(0, 1);
    await Promise.all([
      settle(site, checkoutId, site.fans[i].token, "late", true),
      settle(site, replacement.checkoutId, token, "replacement")
    ]);
    const result = await race.reconcile([next], checkoutId);
    totals.paid += result.paid;
    totals.refunds += result.refunds;
  }
  return totals;
}
