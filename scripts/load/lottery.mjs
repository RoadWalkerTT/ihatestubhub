import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  hostedCheckouts, lotteryEntries, orders, tickets, ticketTiers, waitlistEntries
} from "../../apps/api/dist/db/schema.js";
import { settle } from "./provider.mjs";

const price = 1200;

export async function prepareLottery(site, slug, capacity) {
  const { event, tiers: [tier] } = await site.services.ticketing.createEvent({
    slug, name: site.id + " lottery", city: "London", venueName: "Hall",
    startsAt: new Date(Date.now() + 86400000), currency: "USD", allocation: "LOTTERY",
    policyConfig: { identityVerificationLevel: "EMAIL_ONLY", maxTicketsPerIdentity: 1 },
    tiers: [{ name: "Stand", faceValueCents: price, totalCapacity: capacity }]
  });
  const path = "/api/events/" + event.id + "/lottery";
  const entered = new Map();
  const winners = [];
  const enter = (i, requestedQuantity, expected, metric) => site.call(path + "/entries", {
    token: site.fans[i].token, body: { tierId: tier.id, requestedQuantity }, expected, metric
  });
  const claim = (winner, expected, metric) => site.call("/api/lottery/" + winner.entryId + "/claim", {
    token: winner.fan.token, body: {}, expected, metric
  });
  return {
    async quota(i) {
      const result = await enter(i, 2, 400, "lottery.quota");
      assert.match(result.error, /Requested quantity must be between 1 and 1/);
    },
    async enter(i, metric = "lottery.enter") {
      const { entry } = await enter(i, 1, 201, metric);
      assert.ok(entry.eventId === event.id && entry.tierId === tier.id && entry.identityId === site.fans[i].id);
      entered.set(entry.id, site.fans[i]);
    },
    async verifyPending(count) {
      const rows = await site.db.select().from(lotteryEntries).where(eq(lotteryEntries.eventId, event.id));
      assert.equal(entered.size, count);
      assert.equal(rows.length, count);
      assert.equal(new Set(rows.map(row => row.identityId)).size, count);
      for (const row of rows) {
        assert.equal(entered.get(row.id)?.id, row.identityId);
        assert.equal(row.tierId, tier.id);
        assert.ok(row.status === "PENDING" && row.requestedQuantity === 1 && row.allocatedQuantity === 0);
      }
    },
    async repeat(i) {
      const result = await enter(i, 1, 400, "lottery.repeat");
      assert.match(result.error, /Identity already entered/);
    },
    async draw() {
      const result = await site.call(path + "/draw", {
        token: site.admin, body: { publicBeacon: slug }, expected: [200, 400], metric: "lottery.draw"
      });
      if (result.error) return assert.equal(result.error, "Lottery has already been drawn.");
      assert.ok(result.eventId === event.id && result.tierProofs[0].tierId === tier.id);
      const { proof } = result.tierProofs[0];
      assert.equal(proof.totalEntries, entered.size);
      assert.equal(proof.totalAllocatedSeats, capacity);
      assert.equal(proof.winners.length, capacity);
      for (const { entryId, identityId } of proof.winners) {
        const fan = entered.get(entryId);
        assert.ok(fan && fan.id === identityId);
        winners.push({ entryId, fan });
      }
    },
    async claim(i) {
      // Both draws have completed. Only one may have assigned this tier.
      assert.equal(winners.length, capacity);
      const result = await claim(winners[i], 202, "lottery.claim");
      assert.ok(result.checkoutId && result.status === "PENDING");
      winners[i].checkoutId = result.checkoutId;
    },
    async resume(i) {
      const result = await claim(winners[i], 202, "lottery.resume");
      assert.ok(result.checkoutId === winners[i].checkoutId && result.status === "PENDING");
    },
    async pay(i) {
      const { checkoutId, fan } = winners[i];
      const result = await settle(site, checkoutId, fan.token, "lottery");
      assert.equal(result.status, "PAID");
    },
    async claimReplay(i) {
      const result = await claim(winners[i], 400, "lottery.claimReplay");
      assert.match(result.error, /not claimable \(status=CLAIMED\)/);
    },
    async verify(count) {
      const rows = (table) => site.db.select().from(table).where(eq(table.eventId, event.id));
      const [[stock], entries, waiting, paid, issued] = await Promise.all(
        [ticketTiers, lotteryEntries, waitlistEntries, orders, tickets].map(rows)
      );
      const attempts = await site.db.select({ checkout: hostedCheckouts }).from(hostedCheckouts)
        .innerJoin(lotteryEntries, eq(lotteryEntries.id, hostedCheckouts.entryId))
        .where(eq(lotteryEntries.eventId, event.id));

      assert.equal(stock.totalCapacity, capacity);
      assert.equal(stock.allocatedCount, capacity);
      assert.equal(entries.length, count);
      assert.equal(new Set(entries.map(row => row.identityId)).size, count);
      assert.equal(waiting.length, count - capacity);
      const queued = new Set(waiting.map(row => row.identityId));
      const claimed = new Map(winners.map(win => [win.entryId, win]));
      for (const entry of entries) {
        assert.ok(entered.get(entry.id)?.id === entry.identityId);
        const won = claimed.has(entry.id);
        assert.equal(entry.status, won ? "CLAIMED" : "WAITLISTED");
        assert.equal(entry.allocatedQuantity, won ? 1 : 0);
        assert.equal(queued.has(entry.identityId), !won);
      }
      for (const list of [attempts, paid, issued]) assert.equal(list.length, capacity);
      assert.equal(new Set(paid.map(row => row.identityId)).size, capacity);
      assert.equal(new Set(issued.map(row => row.seatLabel)).size, capacity);
      const byOrder = new Map(issued.map(row => [row.orderId, row]));
      const byIntent = new Map(paid.map(row => [row.paymentIntentId, row]));
      for (const { checkout } of attempts) {
        const win = claimed.get(checkout.entryId);
        assert.ok(win && win.checkoutId === checkout.id && win.fan.id === checkout.identityId);
        assert.ok(checkout.status === "PAID" && !checkout.fulfillmentFailed);
        const order = byIntent.get(checkout.paymentIntentId);
        assert.ok(order && order.identityId === win.fan.id && order.status === "PAID");
        assert.equal(order.totalChargedCents, price);
        const ticket = byOrder.get(order.id);
        assert.ok(ticket && ticket.ownerIdentityId === win.fan.id && ticket.status === "ACTIVE");
      }
    }
  };
}

export async function lottery(h, entries, buyers) {
  const slug = "lottery-" + randomUUID();
  const runs = new Map(await Promise.all(h.sites.map(async site =>
    [site, await prepareLottery(site, slug, buyers / h.sites.length)]
  )));
  const wave = (name, n) => h.wave("lottery." + name, n, (site, i) => runs.get(site)[name](i));
  await wave("quota", h.sites.length);
  await wave("enter", entries);
  await wave("repeat", entries);
  await wave("draw", h.sites.length * 2);
  for (const step of ["claim", "resume", "pay", "claimReplay"]) await wave(step, buyers);
  for (const run of runs.values()) await run.verify(entries / h.sites.length);
  return { entries, winners: buyers, waitlisted: entries - buyers, paid: buyers };
}
