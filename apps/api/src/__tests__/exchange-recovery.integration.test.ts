import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { POLICY_PRESETS } from "@ihatestubhub/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DefaultIdentityAdapter } from "../adapters/identity.js";
import { MockPaymentAdapter } from "../adapters/payment.js";
import { createApp } from "../app.js";
import { createDatabase, type AppDb, type DatabaseHandle } from "../db/client.js";
import { PaymentReviewService } from "../services/payment-review.service.js";
import { exchangeChargeAttempts, exchangeListings, orders, pendingSettlements, tickets, waitlistEntries } from "../db/schema.js";
import { resetDemoSandbox } from "../seed.js";

let memory: DatabaseHandle;
beforeAll(async () => { memory = await createDatabase(); });
afterAll(async () => { await memory?.close(); });

function site(db: AppDb, paymentAdapter = new MockPaymentAdapter()) {
  return createApp({ db, paymentAdapter, identityAdapter: new DefaultIdentityAdapter() }).services;
}

let serial = 0;
async function fixture(autoBuy: boolean, db = memory.db, payment = new MockPaymentAdapter()) {
  const { ticketing, exchange, privacy, direct } = site(db, payment);
  const dashboard = new PaymentReviewService(db, undefined, exchange, direct);
  const fan = () => {
    const id = ++serial;
    return ticketing.registerIdentity({
      email: "buyer-" + id + "@example.invalid", displayName: "Test fan",
      phoneNumber: "+121255501" + String(id).padStart(2, "0")
    });
  };
  const seller = await fan();
  const buyer = await fan();
  const now = new Date();
  const { event, tiers: [tier, other] } = await ticketing.createEvent({
    slug: "exchange-" + serial, name: "Exchange test", city: "Test", venueName: "Test hall",
    startsAt: new Date(now.getTime() + 3600_000),
    policyConfig: { ...POLICY_PRESETS.US_TRANSFER_COMPLIANT, maxTicketsPerIdentity: 1 },
    tiers: [
      { name: "GA", faceValueCents: 1000, totalCapacity: 1 },
      { name: "Balcony", faceValueCents: 1500, totalCapacity: 1 }
    ]
  });
  const selection = { eventId: event.id, tierId: tier!.id };
  const { tickets: [seat] } = await ticketing.issuePrimaryOrder({ ...selection, identityId: seller.id, quantity: 1 });
  const { waitlistEntry } = await exchange.joinWaitlist({ ...selection, identityId: buyer.id, autoBuy });
  const list = () => exchange.listTicketInPool({ ticketId: seat!.id, sellerIdentityId: seller.id });
  const claim = () => exchange.claimManualWaitlistOffer({ waitlistEntryId: waitlistEntry!.id, buyerIdentityId: buyer.id });
  const afterHold = new Date(now.getTime() + 20 * 60000);
  const state = () => db.select().from(exchangeListings).where(eq(exchangeListings.eventId, event.id));
  async function acceptGift() {
    const donor = await fan();
    const { tickets: [gift] } = await ticketing.issuePrimaryOrder({
      eventId: event.id, tierId: other!.id, identityId: donor.id, quantity: 1
    });
    const invite = await exchange.initiateControlledTransfer({
      ticketId: gift!.id, fromIdentityId: donor.id, toEmail: buyer.email
    });
    const { newTicket } = await exchange.acceptControlledTransfer({
      transferId: invite.id, recipientIdentityId: buyer.id
    });
    return { donor, newTicket };
  }
  return { db, seller, buyer, selection, payment, exchange, privacy, claim, list, afterHold, state, dashboard, acceptGift };
}

async function assertSold(db: AppDb, eventId: string, identityId: string) {
  const ledger = await db.select().from(orders).where(eq(orders.eventId, eventId));
  expect(ledger).toHaveLength(2);
  const resale = ledger.find(order => order.orderType === "EXCHANGE_REISSUE")!;
  expect(resale).toMatchObject({ identityId, totalChargedCents: 1000, status: "PAID" });
  const seats = await db.select().from(tickets).where(eq(tickets.eventId, eventId));
  expect(seats).toHaveLength(2);
  expect(seats.filter(s => s.status === "ACTIVE")).toMatchObject([{ ownerIdentityId: identityId, orderId: resale.id }]);
  expect(await db.select().from(pendingSettlements).where(eq(pendingSettlements.eventId, eventId)))
    .toMatchObject([{ buyerOrderId: resale.id, amountCents: 1000, status: "RELEASED" }]);
}

describe("Interrupted non-hosted exchange", () => {
  it("allows only a disposable demo reset to clear a pending payment during reseeding", async () => {
    const demo = await createDatabase({ sandbox: true });
    try {
      const f = await fixture(true, demo.db);
      vi.spyOn(f.payment, "chargeOffSession").mockRejectedValueOnce(new Error("Unknown outcome"));
      await f.list();
      expect(await demo.db.select().from(exchangeChargeAttempts)).toHaveLength(1);
      const identity = new DefaultIdentityAdapter();
      await expect(resetDemoSandbox(memory.db, f.payment, identity)).rejects.toThrow(/disposable/);
      await resetDemoSandbox(demo.db, f.payment, identity);
      expect(await demo.db.select().from(exchangeChargeAttempts)).toHaveLength(0);
      expect(await f.state()).toHaveLength(0);
    } finally {
      await demo.close();
    }
  }, 15_000);

  it("holds an uncertain Auto-Buy, verifies the exact payment and issues once across competing workers", async () => {
    const f = await fixture(true);
    const charge = f.payment.chargeOffSession.bind(f.payment);
    f.payment.chargeOffSession = async input => {
      await charge(input);
      throw new Error("Lost response");
    };
    await f.list();
    expect(await f.state()).toMatchObject([{ status: "SETTLING" }]);
    const report = await f.dashboard.list({ view: "open", q: "", page: 1 }, true);
    expect(report.items).toMatchObject([{ kind: "AUTO", status: "PENDING", amountCents: 1000, canRecheck: false }]);
    for (const value of [f.buyer.id, f.buyer.email, f.seller.id, ...f.payment.charges.keys()])
      expect(JSON.stringify(report)).not.toContain(value);
    await expect(f.privacy.eraseIdentityGdpr({ identityId: f.buyer.id })).rejects.toThrow(/deferred/);
    const lookup = f.payment.lookupExchangeCharge.bind(f.payment);
    f.payment.lookupExchangeCharge = async key => ({ ...(await lookup(key))!, amountCents: 1 });
    await f.exchange.recoverInterruptedCharges(f.afterHold);
    expect(await f.state()).toMatchObject([{ status: "SETTLING" }]);
    expect(f.payment.refunds).toHaveLength(0);
    f.payment.lookupExchangeCharge = lookup;
    await Promise.all([f.exchange, site(f.db, f.payment).exchange].map(worker =>
      worker.recoverInterruptedCharges(f.afterHold)));
    await f.exchange.recoverInterruptedCharges(f.afterHold);
    await assertSold(f.db, f.selection.eventId, f.buyer.id);
    expect(f.payment.charges.size).toBe(2);
    expect(f.payment.refunds).toHaveLength(1);
    expect((await f.dashboard.list({ view: "open", q: "", page: 1 }, true)).items).toHaveLength(0);
  });

  it("skips a full Auto-Buy account without charging it or losing its place", async () => {
    const f = await fixture(true);
    const { donor } = await f.acceptGift();
    await f.exchange.joinWaitlist({ ...f.selection, identityId: donor.id, autoBuy: true });
    const charge = vi.spyOn(f.payment, "chargeOffSession");
    await f.list();
    expect(charge).toHaveBeenCalledTimes(1);
    expect(charge.mock.calls[0]![0].identityId).toBe(donor.id);
    expect((await f.exchange.listPoolState(f.selection.eventId)).waitlist).toMatchObject([
      { identityId: f.buyer.id, status: "WAITING" }, { identityId: donor.id, status: "FULFILLED" }
    ]);
  });

  it("checks the event limit again before charging a manual offer", async () => {
    const f = await fixture(false);
    await f.list();
    await f.acceptGift();
    await expect(f.claim()).rejects.toThrow(/limit/);
    expect(await f.state()).toMatchObject([{ status: "LOCKED" }]);
    expect(f.payment.charges.size).toBe(2);
  });

  it("holds a paid exchange if a transfer filled the last slot and recovers once when it reopens", async () => {
    const f = await fixture(true);
    const pay = f.payment.chargeOffSession.bind(f.payment);
    const charge = vi.spyOn(f.payment, "chargeOffSession").mockImplementationOnce(async input => {
      await pay(input);
      throw new Error("Lost response");
    });
    const { listing } = await f.list();
    const { donor, newTicket } = await f.acceptGift();
    const recover = () => f.exchange.recoverInterruptedCharges(f.afterHold);
    await recover();
    expect(await f.state()).toMatchObject([{ status: "SETTLING" }]);
    expect((await f.dashboard.list({ view: "fulfillment", q: listing.id, page: 1 }, true)).items)
      .toMatchObject([{ status: "FULFILLMENT_FAILED", canRecheck: false }]);
    expect(await f.db.select().from(orders).where(eq(orders.eventId, f.selection.eventId))).toHaveLength(2);
    expect(f.payment.refunds).toHaveLength(0);

    const invite = await f.exchange.initiateControlledTransfer({
      ticketId: newTicket.id, fromIdentityId: f.buyer.id, toEmail: donor.email
    });
    await recover();
    expect(await f.state()).toMatchObject([{ status: "SETTLING" }]);
    await f.exchange.acceptControlledTransfer({ transferId: invite.id, recipientIdentityId: donor.id });
    await recover();
    await recover();
    expect(await f.state()).toMatchObject([{ status: "SOLD" }]);
    expect(await f.db.select().from(orders).where(eq(orders.eventId, f.selection.eventId))).toHaveLength(3);
    expect(charge).toHaveBeenCalledTimes(1);
    expect(f.payment.refunds).toHaveLength(1);
  });

  it("isolates a failed settlement, skips its retry delay and pays both sellers once", async () => {
    const first = await fixture(true);
    const second = await fixture(true, first.db, first.payment);
    for (const sale of [first, second]) {
      vi.spyOn(sale.exchange, "processDueSettlements").mockResolvedValueOnce({ releasedCount: 0 });
      await sale.list();
    }
    const refund = vi.spyOn(first.payment, "refundOriginalCharge").mockRejectedValueOnce(new Error("Unavailable"));
    const now = second.afterHold;
    const run = (clock: Date) => first.exchange.processDueSettlements(clock);
    expect(await run(now)).toEqual({ releasedCount: 1 });
    expect(await run(now)).toEqual({ releasedCount: 0 });
    expect(refund).toHaveBeenCalledTimes(2);
    const retry = new Date(now.getTime() + 60_000);
    expect(await run(retry)).toEqual({ releasedCount: 1 });
    expect(await run(retry)).toEqual({ releasedCount: 0 });
    expect(first.payment.refunds).toHaveLength(2);
    expect(new Set(first.payment.refunds.map(r => r.paymentIntentId)).size).toBe(2);
    for (const sale of [first, second]) await assertSold(sale.db, sale.selection.eventId, sale.buyer.id);
  });

  it("keeps a manual seat locked without proof and releases it only on a verified decline", async () => {
    const f = await fixture(false);
    await f.list();
    const charge = vi.spyOn(f.payment, "createPrimaryCharge").mockRejectedValue(new Error("Connection lost"));
    await expect(f.claim()).rejects.toThrow(/unconfirmed/);
    await f.exchange.recoverInterruptedCharges(f.afterHold);
    await expect(f.claim()).rejects.toThrow();
    expect(await f.state()).toMatchObject([{ status: "SETTLING" }]);
    expect(charge).toHaveBeenCalledTimes(1);
    f.payment.lookupExchangeCharge = async () => ({
      ...charge.mock.calls[0]![0], status: "DECLINED", identityId: f.seller.id
    });
    await f.exchange.recoverInterruptedCharges(f.afterHold);
    expect(await f.state()).toMatchObject([{ status: "SETTLING" }]);
    f.payment.lookupExchangeCharge = async () => ({ ...charge.mock.calls[0]![0], status: "DECLINED" });
    await f.exchange.recoverInterruptedCharges(f.afterHold);
    expect(await f.state()).toMatchObject([{ status: "OPEN", lockedByWaitlistId: null }]);
    expect(await f.db.select().from(waitlistEntries).where(eq(waitlistEntries.eventId, f.selection.eventId)))
      .toMatchObject([{ status: "EXPIRED" }]);
    expect(f.payment.refunds).toHaveLength(0);
  });

  it("retries a lost refund response against one committed swap and one provider obligation", async () => {
    const f = await fixture(true);
    const refund = f.payment.refundOriginalCharge.bind(f.payment);
    vi.spyOn(f.payment, "refundOriginalCharge").mockImplementationOnce(async input => {
      await refund(input);
      throw new Error("Lost refund response");
    });
    const sale = await f.list();
    expect(sale.matchOutcome.mode).toBe("AUTO_BUY_SETTLED");
    expect(await f.state()).toMatchObject([{ status: "SOLD" }]);
    expect(await f.db.select().from(pendingSettlements).where(eq(pendingSettlements.eventId, f.selection.eventId)))
      .toMatchObject([{ status: "HELD" }]);
    await f.exchange.processDueSettlements(f.afterHold);
    await f.exchange.processDueSettlements(f.afterHold);
    await assertSold(f.db, f.selection.eventId, f.buyer.id);
    expect(f.payment.charges.size).toBe(2);
    expect(f.payment.refunds).toHaveLength(1);
  });

  it("recovers a saved manual approval after reopening storage without recharging or refunding early", async () => {
    const directory = await mkdtemp(join(tmpdir(), "exchange-test-"));
    let store: DatabaseHandle | undefined;
    try {
      store = await createDatabase({ pgliteDataDir: directory });
      const f = await fixture(false, store.db);
      await f.list();
      vi.spyOn(f.exchange, "recordSale").mockRejectedValueOnce(new Error("Interrupted"));
      await expect(f.claim()).rejects.toThrow();
      const report = await f.dashboard.list({ view: "fulfillment", q: "", page: 1 }, true);
      expect(report.items).toMatchObject([{ kind: "MANUAL", status: "FULFILLMENT_FAILED", canRecheck: false }]);
      expect(f.payment.refunds).toHaveLength(0);
      await store.close();
      store = await createDatabase({ pgliteDataDir: directory });
      const changedProvider = new MockPaymentAdapter();
      Object.defineProperty(changedProvider, "providerName", { value: "another-provider" });
      await site(store.db, changedProvider).exchange.recoverInterruptedCharges(f.afterHold);
      expect(await store.db.select().from(exchangeListings)).toMatchObject([{ status: "SETTLING" }]);
      const payment = new MockPaymentAdapter();
      await store.db.update(exchangeListings).set({ lockExpiresAt: new Date(0) });
      const worker = site(store.db, payment);
      await worker.expireOffers();
      await worker.expireOffers();
      await assertSold(store.db, f.selection.eventId, f.buyer.id);
      expect(payment.charges.size).toBe(0);
      expect(payment.refunds).toHaveLength(1);
    } finally {
      await store?.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 30000);
});
