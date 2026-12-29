import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POLICY_PRESETS } from "@ihatestubhub/core";
import { DefaultIdentityAdapter } from "../adapters/identity.js";
import { MockPaymentAdapter, PaymentUnconfirmed, type ChargeResult } from "../adapters/payment.js";
import { createDatabase, type DatabaseHandle } from "../db/client.js";
import {
  events, exchangeListings, identities, lotteryEntries, orders, pendingSettlements,
  ticketAuditEvents, tickets, ticketTiers, waitlistEntries
} from "../db/schema.js";
import { ExchangeService } from "../services/exchange.service.js";
import { signStripeWebhookPayload, WebhookService } from "../services/webhook.service.js";
import { TicketingService } from "../services/ticketing.service.js";

let handle: DatabaseHandle;
let fanSequence = 0;

beforeAll(async () => {
  // Only the dedicated local runner supplies both. Never inherit DATABASE_URL.
  const { ISSUANCE_TEST_PORT: port, ISSUANCE_TEST_PASSWORD: password } = process.env;
  if (port !== undefined || password !== undefined) {
    if (!port || !/^\d{1,5}$/.test(port) || !password || !/^[a-f0-9]{64}$/.test(password))
      throw new Error("Invalid local issuance test environment.");
    handle = await createDatabase({ databaseUrl: `postgres://postgres:${password}@127.0.0.1:${port}/issuance_test` });
    expect(handle.driver).toBe("postgres");
  } else {
    handle = await createDatabase();
  }
});
afterAll(async () => { await handle?.close(); });

async function fixture(totalCapacity = 1, faceValueCents = 1000, maxTicketsPerIdentity = 4) {
  const db = handle.db;
  const payment = new MockPaymentAdapter();
  const ticketing = new TicketingService(db, payment, new DefaultIdentityAdapter(randomUUID()));
  const exchange = new ExchangeService(db, payment);
  const fan = () => ticketing.registerIdentity({
    email: `${randomUUID()}@example.invalid`, displayName: "Test fan",
    phoneNumber: "+120255501" + String(++fanSequence).padStart(2, "0")
  });
  const seller = await fan();
  const buyer = await fan();
  const { event, tiers } = await ticketing.createEvent({
    slug: randomUUID(), name: "Test event", venueName: "Test venue", city: "Test city",
    startsAt: new Date(Date.now() + 3 * 3600_000),
    policyConfig: { ...POLICY_PRESETS.US_TRANSFER_COMPLIANT, maxTicketsPerIdentity },
    tiers: [{ name: "Stand", faceValueCents, totalCapacity }, { name: "Other", faceValueCents, totalCapacity }]
  });
  const selection = { eventId: event.id, tierId: tiers[0]!.id };
  const issue = (identityId = seller.id, tierId = selection.tierId) =>
    ticketing.issuePrimaryOrder({ ...selection, identityId, tierId, quantity: 1 });
  const reserve = async () => {
    const entry = await ticketing.enterLottery({ ...selection, identityId: buyer.id, requestedQuantity: 1 });
    await ticketing.runLotteryDraw({ eventId: event.id, publicBeacon: randomUUID() });
    return { lotteryEntryId: entry.id, identityId: buyer.id };
  };
  const rows = async () => ({
    orders: await db.select().from(orders).where(eq(orders.eventId, event.id)),
    tickets: await db.select().from(tickets).where(eq(tickets.eventId, event.id)),
    allocated: (await db.select().from(ticketTiers).where(eq(ticketTiers.id, selection.tierId)))[0]!.allocatedCount,
    audit: (await db.select().from(ticketAuditEvents).where(eq(ticketAuditEvents.eventId, event.id))).map(a => a.action),
    claims: (await db.select().from(lotteryEntries).where(eq(lotteryEntries.eventId, event.id))).map(e => e.status),
    listings: (await db.select().from(exchangeListings).where(eq(exchangeListings.eventId, event.id))).map(l => l.status),
    offers: (await db.select().from(waitlistEntries).where(eq(waitlistEntries.eventId, event.id))).map(w => w.status),
    payouts: (await db.select().from(pendingSettlements).where(eq(pendingSettlements.eventId, event.id))).map(p => p.status)
  });
  const offer = async () => {
    const { tickets: [ticket] } = await issue();
    await exchange.listTicketInPool({ ticketId: ticket!.id, sellerIdentityId: seller.id });
    const { waitlistEntry } = await exchange.joinWaitlist({ ...selection, identityId: buyer.id });
    return { waitlistEntryId: waitlistEntry.id, buyerIdentityId: buyer.id };
  };
  return { db, payment, ticketing, exchange, selection, seller, buyer, tiers, issue, reserve, rows, offer };
}

async function rejectAudit(action: "primary" | "exchange", operation: () => Promise<unknown>) {
  const db = handle.db;
  await db.execute(action === "primary"
    ? sql`ALTER TABLE ticket_audit_events ADD CONSTRAINT test_write_failure CHECK (action <> 'TICKET_ISSUED_PRIMARY') NOT VALID`
    : sql`ALTER TABLE ticket_audit_events ADD CONSTRAINT test_write_failure CHECK (action <> 'TICKET_REISSUED_FACE_VALUE') NOT VALID`);
  try {
    await expect(operation()).rejects.toThrow();
  } finally {
    await db.execute(sql`ALTER TABLE ticket_audit_events DROP CONSTRAINT test_write_failure`);
  }
}

describe("Payment and issuance boundaries", () => {
  it.each([
    { status: "processing" }, { status: "failed" }, { status: undefined },
    { amountCents: 999 }, { currency: "EUR" }, { identityId: "another" },
    { eventId: "another" }, { idempotencyKey: "another" }, { paymentIntentId: "" }
  ])("rejects an unconfirmed lottery receipt %j without ledger changes", async mismatch => {
    const f = await fixture();
    const claim = await f.reserve();
    const charge = f.payment.createPrimaryCharge.bind(f.payment);
    vi.spyOn(f.payment, "createPrimaryCharge").mockImplementationOnce(async input =>
      ({ ...await charge(input), ...mismatch }) as ChargeResult);
    await expect(f.ticketing.claimLotteryWin(claim)).rejects.toThrow(PaymentUnconfirmed);
    const ledger = await f.rows();
    expect(ledger).toMatchObject({ orders: [], tickets: [], claims: ["WON"], allocated: 1 });
    expect(ledger.audit).not.toContain("TICKET_ISSUED_PRIMARY");
  });

  it("limits one winning entry to its owner and reuses the payment after a write failure", async () => {
    const f = await fixture();
    const claim = await f.reserve();
    const invoke = () => f.ticketing.claimLotteryWin(claim);
    await expect(f.ticketing.claimLotteryWin({ ...claim, identityId: f.seller.id })).rejects.toThrow();
    await expect(f.issue()).rejects.toThrow(/inventory/);
    expect(f.payment.charges.size).toBe(0);
    await rejectAudit("primary", invoke);
    expect(await f.rows()).toMatchObject({ orders: [], tickets: [], claims: ["WON"], allocated: 1 });
    expect(f.payment.charges.size).toBe(1);
    const results = await Promise.allSettled([invoke(), invoke()]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    const ledger = await f.rows();
    expect(ledger.orders).toHaveLength(1);
    expect(ledger.tickets).toHaveLength(1);
    expect(ledger.claims).toEqual(["CLAIMED"]);
    expect(ledger.audit.filter(a => a === "TICKET_ISSUED_PRIMARY")).toHaveLength(1);
    expect(f.payment.charges.size).toBe(1);
  });

  it("does not expose a partial event when the second tier fails to persist", async () => {
    const f = await fixture();
    const slug = randomUUID();
    await expect(f.ticketing.createEvent({
      slug, name: "Test event", venueName: "Test venue", city: "Test city",
      startsAt: new Date(Date.now() + 3600_000), policyConfig: POLICY_PRESETS.US_TRANSFER_COMPLIANT,
      tiers: [{ name: "First", faceValueCents: 0, totalCapacity: 5 },
        { name: "Second", faceValueCents: -1, totalCapacity: 1 }]
    })).rejects.toThrow();
    expect(await f.db.select({ id: events.id }).from(events).where(eq(events.slug, slug))).toEqual([]);
  });

  it("rolls back a direct sale if the ticket audit cannot be written", async () => {
    const f = await fixture();
    await rejectAudit("primary", f.issue);
    expect(await f.rows()).toMatchObject({ orders: [], tickets: [], allocated: 0 });
  });

  it("sells the last seat once across buyers and locks the buyer across tiers", async () => {
    for (const sameBuyer of [false, true]) {
      const f = await fixture(1, 1000, 1);
      const results = await Promise.allSettled([
        f.issue(), sameBuyer ? f.issue(f.seller.id, f.tiers[1]!.id) : f.issue(f.buyer.id)
      ]);
      expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
      expect(f.payment.charges.size).toBe(1);
      expect((await f.rows()).tickets).toHaveLength(1);
    }
  });

  it("issues a free ticket without calling the provider", async () => {
    const f = await fixture(1, 0);
    const charge = vi.spyOn(f.payment, "createPrimaryCharge");
    const result = await f.issue();
    expect(charge).not.toHaveBeenCalled();
    expect(result.order).toMatchObject({ totalChargedCents: 0, paymentProvider: "free" });
    expect(result.tickets).toHaveLength(1);
  });

  it("rejects reuse of a provider receipt across orders", async () => {
    const f = await fixture(2);
    const first = await f.issue();
    const charge = f.payment.createPrimaryCharge.bind(f.payment);
    vi.spyOn(f.payment, "createPrimaryCharge").mockImplementationOnce(async input =>
      ({ ...await charge(input), paymentIntentId: first.order.paymentIntentId }));
    await expect(f.issue(f.buyer.id)).rejects.toThrow();
    const ledger = await f.rows();
    expect(ledger.allocated).toBe(1);
    expect(ledger.orders).toHaveLength(1);
    expect(ledger.tickets).toHaveLength(1);
  });

  it.each([false, true])("fences ambiguous charges against expiry and another sale (auto=%s)", async autoBuy => {
    const f = await fixture();
    const { tickets: [ticket] } = await f.issue();
    await f.exchange.listTicketInPool({ ticketId: ticket!.id, sellerIdentityId: f.seller.id });
    const join = () => f.exchange.joinWaitlist({ ...f.selection, identityId: f.buyer.id, autoBuy });
    if (autoBuy) {
      const charge = vi.spyOn(f.payment, "chargeOffSession").mockRejectedValueOnce(new Error("provider timeout"));
      await expect(join()).rejects.toThrow(PaymentUnconfirmed);
      expect(charge).toHaveBeenCalledTimes(1);
    } else {
      const { waitlistEntry } = await join();
      const charge = f.payment.createPrimaryCharge.bind(f.payment);
      vi.spyOn(f.payment, "createPrimaryCharge").mockImplementationOnce(async input =>
        ({ ...await charge(input), identityId: f.seller.id }));
      const claim = () => f.exchange.claimManualWaitlistOffer({
        waitlistEntryId: waitlistEntry.id, buyerIdentityId: f.buyer.id
      });
      await expect(claim()).rejects.toThrow(PaymentUnconfirmed);
      await expect(claim()).rejects.toThrow(/No locked/);
    }
    await expect(join()).rejects.toThrow(/already/);
    await f.exchange.expireStaleOffers(new Date(Date.now() + 3600_000));
    const ledger = await f.rows();
    expect(ledger).toMatchObject({ listings: ["SETTLING"], offers: ["OFFERED"], payouts: [] });
    expect(ledger.tickets).toHaveLength(1);
    expect(ledger.tickets[0]).toMatchObject({ status: "MATCHING_LOCKED", ownerIdentityId: f.seller.id });
    expect(ledger.orders).toHaveLength(1);
    expect(f.payment.refunds).toHaveLength(0);
  });

  it("never refunds or releases a paid reservation if the ledger swap fails", async () => {
    const f = await fixture();
    const claim = await f.offer();
    await rejectAudit("exchange", () => f.exchange.claimManualWaitlistOffer(claim));
    expect(f.payment.charges.size).toBe(2);
    expect(f.payment.refunds).toHaveLength(0);
    const ledger = await f.rows();
    expect(ledger).toMatchObject({ listings: ["SETTLING"], offers: ["OFFERED"], payouts: [] });
    expect(ledger.orders).toHaveLength(1);
    expect(ledger.tickets).toHaveLength(1);
  });

  it("commits one swap, then recovers a lost refund response exactly once", async () => {
    const f = await fixture();
    const claim = await f.offer();
    const refund = f.payment.refundOriginalCharge.bind(f.payment);
    vi.spyOn(f.payment, "refundOriginalCharge").mockImplementationOnce(async input => {
      await refund(input);
      throw new Error("lost response");
    });
    const settled = await Promise.allSettled([
      f.exchange.claimManualWaitlistOffer(claim), f.exchange.claimManualWaitlistOffer(claim)
    ]);
    expect(settled.filter(r => r.status === "fulfilled")).toHaveLength(1);
    const ledger = await f.rows();
    expect(ledger).toMatchObject({ listings: ["SOLD"], offers: ["FULFILLED"], payouts: ["HELD"] });
    expect(ledger.tickets.filter(t => t.status === "ACTIVE").map(t => t.ownerIdentityId)).toEqual([f.buyer.id]);
    expect(ledger.orders).toHaveLength(2);
    expect(f.payment.refunds).toHaveLength(1);
    await Promise.all([f.exchange.processDueSettlements(), f.exchange.processDueSettlements()]);
    expect((await f.rows()).payouts).toEqual(["RELEASED"]);
    expect(f.payment.refunds).toHaveLength(1);
  });

  it("does not also grant store credit when the fallback provider confirms a bank payout", async () => {
    const f = await fixture();
    vi.spyOn(f.payment, "issueFallbackPayout").mockImplementationOnce(async input => ({
      payoutId: randomUUID(), amountCents: input.amountCents, method: "BANK_TRANSFER_ADAPTER" as const
    }));
    const { tickets: [ticket] } = await f.ticketing.issuePrimaryOrder({
      ...f.selection, identityId: f.seller.id, quantity: 1,
      paidAtOverride: new Date(Date.now() - 190 * 86400_000)
    });
    await f.exchange.listTicketInPool({ ticketId: ticket!.id, sellerIdentityId: f.seller.id });
    await f.exchange.joinWaitlist({ ...f.selection, identityId: f.buyer.id, autoBuy: true });
    expect((await f.rows()).payouts).toEqual(["RELEASED"]);
    expect(f.payment.issueFallbackPayout).toHaveBeenCalledTimes(1);
    const [seller] = await f.db.select().from(identities).where(eq(identities.id, f.seller.id));
    expect(seller?.storeCreditCents).toBe(0);
  });

  it("isolates provider references, handles repeated disputes once and never freezes a released refund", async () => {
    const f = await fixture();
    const claim = await f.offer();
    await f.exchange.claimManualWaitlistOffer(claim);
    const ledger = await f.rows();
    expect(ledger.payouts).toEqual(["RELEASED"]);
    const order = ledger.orders.find(o => o.identityId === f.buyer.id)!;
    const secret = randomUUID();
    const body = JSON.stringify({
      id: randomUUID(), type: "charge.dispute.created",
      data: { object: { payment_intent: order.paymentIntentId } }
    });
    const signature = signStripeWebhookPayload(body, secret);
    await expect(new WebhookService(f.db, secret).handleStripeWebhook(body, signature))
      .resolves.toMatchObject({ action: "ORDER_NOT_FOUND" });
    const webhook = new WebhookService(f.db, secret, "mock-psp");
    const deliver = () => webhook.handleStripeWebhook(body, signature);
    await Promise.all([deliver(), deliver()]);
    const after = await f.rows();
    expect(after.payouts).toEqual(["RELEASED"]);
    expect(after.audit.filter(a => a === "CHARGEBACK_DISPUTE_OPENED")).toHaveLength(1);
    const [buyer] = await f.db.select().from(identities).where(eq(identities.id, f.buyer.id));
    expect(buyer?.riskScore).toBe(50);
  });

  it("validates the waitlist tier before setup and serializes duplicate signups", async () => {
    const f = await fixture();
    const other = await fixture();
    const input = { ...f.selection, identityId: f.buyer.id, autoBuy: true };
    await expect(f.exchange.joinWaitlist({ ...input, tierId: other.selection.tierId })).rejects.toThrow(/Tier/);
    expect(f.payment.setupIntents.size).toBe(0);
    const results = await Promise.allSettled([f.exchange.joinWaitlist(input), f.exchange.joinWaitlist(input)]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect((await f.rows()).offers).toEqual(["WAITING"]);
    expect(f.payment.setupIntents.size).toBe(1);
  });

  it("accepts a transfer only once for the intended recipient before the deadline", async () => {
    const f = await fixture();
    const { tickets: [ticket] } = await f.issue();
    const transfer = await f.exchange.initiateControlledTransfer({
      ticketId: ticket!.id, fromIdentityId: f.seller.id, toEmail: f.buyer.email
    });
    const claim = { transferId: transfer.id, recipientIdentityId: f.buyer.id };
    await expect(f.exchange.acceptControlledTransfer({ ...claim, now: transfer.expiresAt })).rejects.toThrow(/expired/);
    await expect(f.exchange.acceptControlledTransfer({ ...claim, recipientIdentityId: f.seller.id })).rejects.toThrow();
    const results = await Promise.allSettled([
      f.exchange.acceptControlledTransfer(claim), f.exchange.acceptControlledTransfer(claim)
    ]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    const ledger = await f.rows();
    expect(ledger.tickets.filter(t => t.status === "ACTIVE").map(t => t.ownerIdentityId)).toEqual([f.buyer.id]);
    expect(ledger.audit.filter(a => a === "TICKET_DIRECT_TRANSFER_ACCEPTED")).toHaveLength(1);
  });
});
