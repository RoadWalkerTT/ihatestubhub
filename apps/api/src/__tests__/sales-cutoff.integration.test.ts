import { randomUUID } from "node:crypto";
import { POLICY_PRESETS, exchangeCloseTimeMs } from "@ihatestubhub/core";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { DefaultIdentityAdapter } from "../adapters/identity.js";
import { ChargeDeclined, MockPaymentAdapter } from "../adapters/payment.js";
import { createApp } from "../app.js";
import { createDatabase, type DatabaseHandle } from "../db/client.js";
import { events, lotteryEntries, orders, tickets } from "../db/schema.js";
import { readWallet } from "../services/wallet.js";

let store: DatabaseHandle;
beforeAll(async () => { store = await createDatabase(); });
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await store?.close(); });

let sequence = 0;
const policy = POLICY_PRESETS.US_TRANSFER_COMPLIANT;
async function fixture(allocation: "DIRECT" | "LOTTERY" = "LOTTERY", price = 1000) {
  const db = store.db;
  const payments = new MockPaymentAdapter();
  const { services, app } = createApp({ db, paymentAdapter: payments, identityAdapter: new DefaultIdentityAdapter() });
  const { ticketing } = services;
  async function fan(role: "FAN" | "ORGANIZER_ADMIN" = "FAN") {
    const id = ++sequence;
    return ticketing.registerIdentity({
      role, email: "test-" + id + "@example.invalid", displayName: "Test fan",
      phoneNumber: "+121255501" + String(id).padStart(2, "0")
    });
  }
  const buyer = await fan();
  const start = Date.now() + 3600_000;
  const input = {
    slug: "cutoff-" + sequence, name: "Test", city: "Test", venueName: "Hall", allocation,
    policyConfig: policy, startsAt: new Date(start), timeZone: "Asia/Hong_Kong",
    tiers: [{ name: "GA", faceValueCents: price, totalCapacity: 3 }]
  };
  const { event, tiers } = await ticketing.createEvent(input);
  const selection = { eventId: event.id, tierId: tiers[0]!.id };
  const enter = (identityId = buyer.id) =>
    ticketing.enterLottery({ ...selection, identityId, requestedQuantity: 1 });
  const draw = () => ticketing.runLotteryDraw({ eventId: event.id, publicBeacon: "synthetic" });
  const ledger = () => db.select().from(orders).where(eq(orders.eventId, event.id));
  const issued = () => db.select().from(tickets).where(eq(tickets.eventId, event.id));
  return { db, app, ...services, buyer, fan, input, enter, draw, ledger, issued, start, selection, payments };
}

describe("Sale cutoffs", () => {
  it("rejects past publication and ambiguous or unsupported venue zones", async () => {
    const f = await fixture();
    const token = await f.auth.mintSession((await f.fan("ORGANIZER_ADMIN")).id);
    const publish = (timeZone: string, startsAt = f.input.startsAt) => f.app.request("/api/events", {
      method: "POST", headers: { authorization: "Bearer " + token.sessionToken },
      body: JSON.stringify({ ...f.input, slug: randomUUID(), startsAt, timeZone })
    });
    expect((await publish("UTC", new Date(Date.now() - 1))).status).toBe(400);
    expect((await publish("+08:00")).status).toBe(400);
    expect((await publish("Invalid/Zone")).status).toBe(400);
    expect((await publish("Asia/Hong_Kong")).status).toBe(201);
  });

  it("honors a completed direct order on retry but never starts a new one at or after kickoff", async () => {
    const f = await fixture("DIRECT");
    const input = { ...f.selection, requestId: randomUUID(), identityId: f.buyer.id,
      quantity: 1, amountCents: 1000, currency: "USD" };
    vi.useFakeTimers({ toFake: ["Date"], now: f.start - 1 });
    const purchase = await f.direct.start(input);
    expect(purchase).toMatchObject({ status: "PAID", expiresAt: new Date(f.start) });
    for (const clock of [f.start, f.start + 1]) {
      vi.setSystemTime(clock);
      expect(await f.direct.start(input)).toEqual(purchase);
      await expect(f.direct.start({ ...input, requestId: randomUUID() })).rejects.toThrow(/closed/);
      await expect(f.ticketing.issuePrimaryOrder(input)).rejects.toThrow(/closed/);
    }
    expect(f.payments.charges.size).toBe(1);
    expect(await f.ledger()).toHaveLength(1);
    expect(await f.issued()).toHaveLength(1);
  });

  it("keeps an undrawn lottery closed once the event starts, including session-based entries", async () => {
    const f = await fixture();
    const first = await f.enter();
    const second = await f.fan();
    const { sessionToken } = await f.auth.mintSession(second.id);
    await f.db.update(events).set({ startsAt: new Date(Date.now() - 1000) }).where(eq(events.id, f.selection.eventId));
    await expect(f.ticketing.enterLottery({ ...f.selection, requestedQuantity: 1, sessionToken }))
      .rejects.toThrow(/closed/);
    await expect(f.enter(second.id)).rejects.toThrow(/closed/);
    await expect(f.draw()).rejects.toThrow(/closed/);
    expect(await f.db.select().from(lotteryEntries).where(eq(lotteryEntries.eventId, f.selection.eventId)))
      .toMatchObject([{ id: first.id, status: "PENDING" }]);
  });

  it.each([0, 1000])("closes new lottery claims at start for a tier priced at %i", async price => {
    const f = await fixture("LOTTERY", price);
    const first = await f.enter();
    const second = await f.enter((await f.fan()).id);
    await f.draw();
    vi.useFakeTimers({ toFake: ["Date"], now: f.start - 1 });
    await f.ticketing.claimLotteryWin({ lotteryEntryId: first.id });
    for (const clock of [f.start, f.start + 1]) {
      vi.setSystemTime(clock);
      await expect(f.ticketing.claimLotteryWin({ lotteryEntryId: second.id })).rejects.toThrow(/closed/);
    }
    expect(await f.ledger()).toHaveLength(1);
    expect(await f.issued()).toHaveLength(1);
    expect(f.payments.charges.size).toBe(price ? 1 : 0);
  });

  it.each(["failed charge", "maintenance"])("does not rematch when %s runs past exchange close", async path => {
    const f = await fixture();
    const seller = await f.fan();
    const next = await f.fan();
    const { tickets: [ticket] } = await f.ticketing.issuePrimaryOrder({
      ...f.selection, identityId: seller.id, quantity: 1
    });
    const close = exchangeCloseTimeMs(f.input.startsAt, policy);
    const charge = vi.spyOn(f.payments, "chargeOffSession");
    const failedCharge = path === "failed charge";
    await f.exchange.joinWaitlist({ ...f.selection, identityId: f.buyer.id, autoBuy: failedCharge });
    await f.exchange.joinWaitlist({ ...f.selection, identityId: next.id, autoBuy: true });
    vi.useFakeTimers({ toFake: ["Date"], now: failedCharge ? close - 1 : f.start });
    if (failedCharge) {
      charge.mockImplementationOnce(async () => {
        vi.setSystemTime(close);
        throw new ChargeDeclined("Declined");
      });
    }
    await f.exchange.listTicketInPool({ ticketId: ticket!.id, sellerIdentityId: seller.id });
    if (!failedCharge) {
      vi.setSystemTime(close - 1);
      const sweep = f.exchange.expireStaleTransfers.bind(f.exchange);
      vi.spyOn(f.exchange, "expireStaleTransfers").mockImplementationOnce(async now => {
        const result = await sweep(now);
        vi.setSystemTime(close);
        return result;
      });
      expect(await f.expireOffers()).toMatchObject({ expiredCount: 1, rematchedCount: 0 });
    }
    expect(charge).toHaveBeenCalledTimes(failedCharge ? 1 : 0);
    expect(await f.ledger()).toHaveLength(1);
    expect(await f.issued()).toMatchObject([{ status: "LISTED_IN_POOL", ownerIdentityId: seller.id }]);
    expect(f.payments.refunds).toHaveLength(0);
  });

  it("caps exchange offers at close, blocks new action and still allows withdrawal", async () => {
    const f = await fixture();
    const seller = await f.fan();
    const next = await f.fan();
    const { tickets: [ticket] } = await f.ticketing.issuePrimaryOrder({
      ...f.selection, identityId: seller.id, quantity: 1
    });
    const close = exchangeCloseTimeMs(f.input.startsAt, policy);
    const before = new Date(close - 1);
    const at = new Date(close);
    const join = (identityId: string, now: Date) => f.exchange.joinWaitlist({ ...f.selection, identityId, now });
    const list = (now: Date) => f.exchange.listTicketInPool({ ticketId: ticket!.id, sellerIdentityId: seller.id, now });
    const { waitlistEntry } = await join(f.buyer.id, before);
    await join(next.id, before);
    const { listing } = await list(before);
    expect(listing.lockExpiresAt).toEqual(at);
    expect((await readWallet(f.db, f.buyer, before)).offers).toHaveLength(1);
    expect((await readWallet(f.db, f.buyer, at)).offers).toEqual([]);
    await expect(f.exchange.claimManualWaitlistOffer({
      waitlistEntryId: waitlistEntry.id, buyerIdentityId: f.buyer.id, now: at
    })).rejects.toThrow(/expired/);
    await expect(join((await f.fan()).id, at)).rejects.toThrow(/unavailable/);
    expect(await f.exchange.expireStaleOffers(at)).toMatchObject({ expiredCount: 1, rematchedCount: 0 });
    expect(await f.exchange.tryMatchPool(f.selection.eventId, f.selection.tierId, at)).toEqual({ matched: false });
    await f.exchange.withdrawListing({ listingId: listing.id, sellerIdentityId: seller.id, now: at });
    await expect(list(at)).rejects.toThrow(/closed/);
    expect(await f.issued()).toMatchObject([{ id: ticket!.id, ownerIdentityId: seller.id, status: "ACTIVE" }]);
    expect(f.payments.charges.size).toBe(1);
    expect(f.payments.refunds).toHaveLength(0);
  });
});
