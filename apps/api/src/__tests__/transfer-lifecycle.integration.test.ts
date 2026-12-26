import { randomUUID } from "node:crypto";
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
import {
  exchangeListings, gateCheckins, orders, ticketAuditEvents, tickets, ticketTransfers, waitlistEntries
} from "../db/schema.js";
import { readWallet } from "../services/wallet.js";

let memory: DatabaseHandle;
beforeAll(async () => { memory = await createDatabase(); });
afterAll(async () => { await memory?.close(); });

function site(db: AppDb, paymentAdapter = new MockPaymentAdapter()) {
  return createApp({ db, paymentAdapter, identityAdapter: new DefaultIdentityAdapter() });
}

const policy = POLICY_PRESETS.US_TRANSFER_COMPLIANT;
let serial = 0;
async function fixture(db = memory.db) {
  const payment = new MockPaymentAdapter();
  const { services } = site(db, payment);
  const { ticketing, exchange, gate } = services;
  const fan = () => {
    const n = ++serial;
    return ticketing.registerIdentity({
      email: "test-" + n + "@example.invalid", displayName: "Test fan",
      phoneNumber: "+121255501" + String(n).padStart(2, "0")
    });
  };
  const sender = await fan();
  const buyer = await fan();
  const now = new Date();
  const { event, tiers: [tier] } = await ticketing.createEvent({
    slug: "transfer-" + serial, name: "Test event", city: "Test", venueName: "Test hall",
    startsAt: new Date(now.getTime() + 3600_000), policyConfig: policy,
    tiers: [{ name: "GA", faceValueCents: 1000, totalCapacity: 8 }]
  });
  const selection = { eventId: event.id, tierId: tier!.id };
  const { tickets: [source] } = await ticketing.issuePrimaryOrder({ ...selection, identityId: sender.id, quantity: 1 });
  const pass = async (ticket = source!) => (await gate.issueLiveFairPass({
    ticketId: ticket.id, ownerIdentityId: ticket.ownerIdentityId, now
  })).token;
  const original = await pass();
  const scan = (token: string) => gate.checkInAtGate({ eventId: event.id, token, gateId: "A", now });
  const invite = (deadline = now) => exchange.initiateControlledTransfer({
    ticketId: source!.id, fromIdentityId: sender.id, toEmail: buyer.email,
    now: new Date(deadline.getTime() - policy.transferClaimWindowHours * 3600_000)
  });
  const accept = (transferId: string, at: Date) =>
    exchange.acceptControlledTransfer({ recipientIdentityId: buyer.id, transferId, now: at });
  const pool = () => exchange.listTicketInPool({ ticketId: source!.id, sellerIdentityId: sender.id });
  const seats = () => db.select().from(tickets).where(eq(tickets.eventId, event.id));
  const admissions = () => db.select().from(gateCheckins).where(eq(gateCheckins.eventId, event.id));
  const history = () => db.select().from(ticketTransfers).where(eq(ticketTransfers.ticketId, source!.id));
  return { db, ...services, sender, buyer, source: source!, selection, payment, now, invite, accept,
    pass, scan, original, pool, seats, admissions, history };
}

describe("Controlled transfers, recovery and admission", () => {
  it("allows a single claim one millisecond before cutoff and rejects both old and duplicate scans", async () => {
    const f = await fixture();
    const invitation = await f.invite();
    const before = new Date(f.now.getTime() - 1);
    expect((await readWallet(f.db, f.buyer, before)).transfers).toHaveLength(1);
    expect((await f.exchange.expireStaleTransfers(before)).expiredTransferCount).toBe(0);
    const { newTicket } = await f.accept(invitation.id, before);
    await expect(f.accept(invitation.id, before)).rejects.toThrow(/Pending transfer/);
    expect((await f.exchange.expireStaleTransfers(f.now)).restoredTicketCount).toBe(0);
    expect(newTicket).toMatchObject({
      ownerIdentityId: f.buyer.id, parentTicketId: f.source.id, transferCount: 1,
      seatLabel: f.source.seatLabel, orderId: f.source.orderId
    });
    await expect(f.exchange.listTicketInPool({ ticketId: newTicket.id, sellerIdentityId: f.buyer.id }))
      .rejects.toThrow(/original purchase/);
    expect(f.payment.refunds).toHaveLength(0);
    expect((await f.scan(f.original)).admitted).toBe(false);
    const offline = await f.gate.syncOfflineCheckInBatch({
      eventId: f.source.eventId,
      scans: [{ token: f.original, gateId: "B", scannedAtUnixSec: Math.floor(f.now.getTime() / 1000) }]
    });
    expect(offline).toMatchObject({ syncedCount: 0, rejectedCount: 1 });
    const fresh = await f.pass(newTicket);
    expect((await f.scan(fresh)).admitted).toBe(true);
    expect(await f.scan(fresh)).toMatchObject({ admitted: false, reasonCode: "DUPLICATE_SCAN" });
    expect(await f.admissions()).toHaveLength(1);
    expect(f.payment.charges.size).toBe(1);
  });

  it("enforces the hop limit and admits only the final ticket after a round trip", async () => {
    const f = await fixture();
    await expect(f.exchange.initiateControlledTransfer({
      ticketId: f.source.id, fromIdentityId: f.sender.id, toEmail: f.sender.email
    })).rejects.toThrow(/different recipient/);
    const first = await f.invite(new Date(f.now.getTime() + 1000));
    const { newTicket: middle } = await f.accept(first.id, f.now);
    const oldPass = await f.pass(middle);
    const second = await f.exchange.initiateControlledTransfer({
      ticketId: middle.id, fromIdentityId: f.buyer.id, toEmail: f.sender.email, now: f.now
    });
    const { newTicket: last } = await f.exchange.acceptControlledTransfer({
      transferId: second.id, recipientIdentityId: f.sender.id, now: f.now
    });
    expect(last).toMatchObject({ transferCount: 2, parentTicketId: middle.id });
    await expect(f.exchange.initiateControlledTransfer({
      ticketId: last.id, fromIdentityId: f.sender.id, toEmail: f.buyer.email
    })).rejects.toThrow(/Maximum transfer hops/);
    expect((await f.scan(f.original)).admitted).toBe(false);
    expect((await f.scan(oldPass)).admitted).toBe(false);
    expect((await f.scan(await f.pass(last))).admitted).toBe(true);
    expect(await f.admissions()).toHaveLength(1);
  });

  it("keeps a claim pending when its recipient already holds the event limit", async () => {
    const f = await fixture();
    const invitation = await f.invite();
    await f.ticketing.issuePrimaryOrder({
      ...f.selection, identityId: f.buyer.id, quantity: policy.maxTicketsPerIdentity
    });
    await expect(f.accept(invitation.id, new Date(f.now.getTime() - 1))).rejects.toThrow(/ticket limit/);
    expect(await f.history()).toMatchObject([{ status: "PENDING" }]);
    expect((await f.exchange.expireStaleTransfers(f.now)).restoredTicketCount).toBe(1);
    expect(await f.seats()).toHaveLength(1 + policy.maxTicketsPerIdentity);
  });

  it("waits until the final batch to release one seat with many overdue invitations", async () => {
    const f = await fixture();
    const first = await f.invite();
    await f.db.insert(ticketTransfers).values(Array.from({ length: 100 }, () => ({ ...first, id: randomUUID() })));
    const sweep = () => f.exchange.expireStaleTransfers(f.now);
    expect(await sweep()).toEqual({ expiredTransferCount: 100, restoredTicketCount: 0 });
    expect(await f.seats()).toMatchObject([{ status: "TRANSFER_PENDING" }]);
    expect(await sweep()).toEqual({ expiredTransferCount: 1, restoredTicketCount: 1 });
    expect(await sweep()).toEqual({ expiredTransferCount: 0, restoredTicketCount: 0 });
    expect(await f.seats()).toMatchObject([{ status: "ACTIVE", credentialVersion: 3 }]);
  });

  it("revokes inconsistent checked-in tickets even if the offline admission list lacks a receipt", async () => {
    const f = await fixture();
    await f.db.update(tickets).set({ status: "CHECKED_IN" }).where(eq(tickets.id, f.source.id));
    const bundle = await f.gate.getOfflineGateBundle(f.source.eventId);
    expect(bundle.checkedInTicketIds).toEqual([]);
    expect(bundle.revocationList.revokedTicketIds).toContain(f.source.id);
    expect((await f.scan(f.original)).admitted).toBe(false);
    expect(await f.admissions()).toHaveLength(0);
  });

  it.each([0, 1])("commits recovery before rejecting a claim %i ms past cutoff", async offset => {
    const f = await fixture();
    const invitation = await f.invite();
    const at = new Date(f.now.getTime() + offset);
    expect((await readWallet(f.db, f.buyer, at)).transfers).toEqual([]);
    await expect(f.accept(invitation.id, at)).rejects.toThrow(/expired/);
    expect(await f.history()).toMatchObject([{ status: "EXPIRED", toEmail: "[ERASED]" }]);
    expect(await f.seats()).toMatchObject([{
      ownerIdentityId: f.sender.id, status: "ACTIVE", credentialVersion: f.source.credentialVersion + 2
    }]);
    expect(await f.exchange.expireStaleTransfers(at)).toEqual({ expiredTransferCount: 0, restoredTicketCount: 0 });
    expect(await f.scan(f.original)).toMatchObject({ admitted: false, reasonCode: "CREDENTIAL_VERSION_SUPERSEDED" });
    const bundle = await f.gate.getOfflineGateBundle(f.source.eventId);
    expect(bundle.revocationList.minValidVersionByTicketId[f.source.id]).toBe(f.source.credentialVersion + 2);
    const fresh = await f.pass();
    expect((await f.scan(fresh)).admitted).toBe(true);
    expect((await f.scan(fresh)).admitted).toBe(false);
    expect(await f.admissions()).toHaveLength(1);
  });

  it("recovers an older pending row once after reopening storage via the admin maintenance route", async () => {
    const directory = await mkdtemp(join(tmpdir(), "transfer-test-"));
    let store: DatabaseHandle | undefined;
    try {
      store = await createDatabase({ pgliteDataDir: directory });
      const f = await fixture(store.db);
      const row = await f.invite();
      await store.db.update(ticketTransfers).set({ reservedVersion: null }).where(eq(ticketTransfers.id, row.id));
      const admin = await f.ticketing.registerIdentity({
        role: "ORGANIZER_ADMIN", displayName: "Test admin", email: "admin@example.invalid", phoneNumber: "+12125550199"
      });
      await store.close();
      store = await createDatabase({ pgliteDataDir: directory });
      const { app, services } = site(store.db);
      async function sweep(id: string) {
        return app.request("/api/admin/jobs/expire-offers", {
          method: "POST", headers: { authorization: "Bearer " + (await services.auth.mintSession(id)).sessionToken }
        });
      }
      expect((await sweep(f.buyer.id)).status).toBe(403);
      expect(await (await sweep(admin.id)).json()).toMatchObject({
        expiredTransferCount: 1, restoredTicketCount: 1, expiredCount: 0, rematchedCount: 0
      });
      expect(await (await sweep(admin.id)).json()).toMatchObject({ expiredTransferCount: 0, restoredTicketCount: 0 });
      expect(await store.db.select().from(tickets)).toMatchObject([{ id: f.source.id, status: "ACTIVE", credentialVersion: 3 }]);
      expect(await store.db.select().from(orders)).toHaveLength(1);
      const audits = await store.db.select().from(ticketAuditEvents)
        .where(eq(ticketAuditEvents.action, "TRANSFER_EXPIRED_TICKET_RESTORED"));
      expect(audits).toHaveLength(1);
      expect(JSON.stringify(audits)).not.toContain(f.buyer.email);
    } finally {
      await store?.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("does not transfer, list, admit or restore a seat with a pre-existing admission", async () => {
    const f = await fixture();
    expect((await f.scan(f.original)).admitted).toBe(true);
    // Simulate stale records left by an older writer after a committed gate receipt.
    const setStatus = (status: string) => f.db.update(tickets).set({ status }).where(eq(tickets.id, f.source.id));
    await setStatus("ACTIVE");
    await expect(f.invite()).rejects.toThrow(/no longer available/);
    await expect(f.pool()).rejects.toThrow(/already reserved/);
    expect((await f.scan(f.original)).admitted).toBe(false);
    await setStatus("TRANSFER_PENDING");
    const id = randomUUID();
    await f.db.insert(ticketTransfers).values({
      id, ticketId: f.source.id, fromIdentityId: f.sender.id, toEmail: f.buyer.email, expiresAt: f.now
    });
    const before = new Date(f.now.getTime() - 1);
    expect((await readWallet(f.db, f.buyer, before)).transfers).toEqual([]);
    await expect(f.accept(id, before)).rejects.toThrow(/no longer available/);
    expect((await f.exchange.expireStaleTransfers(f.now)).restoredTicketCount).toBe(0);
    expect((await f.seats()).filter(t => t.status === "ACTIVE")).toHaveLength(0);

    // An already-issued replacement must not bypass its parent's receipt.
    await setStatus("TRANSFERRED_OUT");
    const [child] = await f.db.insert(tickets).values({
      ...f.source, id: randomUUID(), parentTicketId: f.source.id, ownerIdentityId: f.buyer.id
    }).returning();
    await expect(f.pass(child!)).rejects.toThrow();
    expect((await f.gate.getOfflineGateBundle(f.source.eventId)).revocationList.revokedTicketIds).toContain(child!.id);
    expect(await f.admissions()).toHaveLength(1);
  });

  it("refuses a stale reservation version even when the owner and status still match", async () => {
    const f = await fixture();
    const invitation = await f.invite();
    await f.db.update(tickets).set({ credentialVersion: 8 }).where(eq(tickets.id, f.source.id));
    const before = new Date(f.now.getTime() - 1);
    await expect(f.accept(invitation.id, before)).rejects.toThrow(/no longer available/);
    expect((await readWallet(f.db, f.buyer, before)).transfers).toEqual([]);
    expect((await f.exchange.expireStaleTransfers(f.now)).restoredTicketCount).toBe(0);
    expect(await f.seats()).toMatchObject([{ status: "TRANSFER_PENDING", credentialVersion: 8 }]);
    expect(await f.history()).toMatchObject([{ status: "EXPIRED", toEmail: "[ERASED]" }]);
  });

  it("does not release a seat while another valid invitation or a competing pool listing remains", async () => {
    const f = await fixture();
    const first = await f.invite();
    const second = { ...first, id: randomUUID(), expiresAt: new Date(f.now.getTime() + 500) };
    await f.db.insert(ticketTransfers).values(second);
    await expect(f.accept(first.id, new Date(f.now.getTime() - 1))).rejects.toThrow(/no longer available/);
    expect((await f.exchange.expireStaleTransfers(f.now)).restoredTicketCount).toBe(0);
    expect((await readWallet(f.db, f.buyer, f.now)).transfers.map(t => t.id)).toEqual([second.id]);
    await f.db.insert(exchangeListings).values({
      id: randomUUID(), ticketId: f.source.id, ...f.selection, sellerIdentityId: f.sender.id,
      status: "OPEN", listedPriceCents: 1000
    });
    await expect(f.accept(second.id, f.now)).rejects.toThrow(/no longer available/);
    expect((await f.exchange.expireStaleTransfers(second.expiresAt)).restoredTicketCount).toBe(0);
    expect(await f.seats()).toMatchObject([{ status: "TRANSFER_PENDING" }]);
  });

  it("matches the next valid listing without charging for an obsolete one", async () => {
    const f = await fixture();
    await f.pool();
    await f.db.update(tickets).set({ status: "REVOKED" }).where(eq(tickets.id, f.source.id));
    const { tickets: [next] } = await f.ticketing.issuePrimaryOrder({
      ...f.selection, identityId: f.sender.id, quantity: 1
    });
    await f.exchange.listTicketInPool({ ticketId: next!.id, sellerIdentityId: f.sender.id });
    await f.exchange.joinWaitlist({ ...f.selection, identityId: f.buyer.id, autoBuy: true });
    const seats = await f.seats();
    expect(seats.find(t => t.id === f.source.id)?.status).toBe("REVOKED");
    expect(seats.filter(t => t.status === "ACTIVE")).toMatchObject([{
      parentTicketId: next!.id, ownerIdentityId: f.buyer.id
    }]);
    expect(f.payment.refunds).toHaveLength(1);
  });

  it("rolls back a withdrawal that would overwrite another reservation", async () => {
    const f = await fixture();
    const { listing } = await f.pool();
    await f.db.update(tickets).set({ status: "TRANSFER_PENDING" }).where(eq(tickets.id, f.source.id));
    await expect(f.exchange.withdrawListing({ listingId: listing.id, sellerIdentityId: f.sender.id }))
      .rejects.toThrow(/no longer available/);
    expect(await f.db.select().from(exchangeListings).where(eq(exchangeListings.id, listing.id)))
      .toMatchObject([{ status: "OPEN" }]);
    expect(await f.seats()).toMatchObject([{ status: "TRANSFER_PENDING" }]);
  });

  it("retains a withdrawn listing and refuses a stale withdrawal after relisting", async () => {
    const f = await fixture();
    const first = await f.pool();
    const withdraw = () => f.exchange.withdrawListing({ listingId: first.listing.id, sellerIdentityId: f.sender.id });
    await withdraw();
    const second = await f.pool();
    expect(second.listing.id).not.toBe(first.listing.id);
    await expect(withdraw()).rejects.toThrow(/WITHDRAWN/);
    expect((await f.db.select().from(exchangeListings).where(eq(exchangeListings.ticketId, f.source.id)))
      .map(row => row.status).sort()).toEqual(["OPEN", "WITHDRAWN"]);
    expect(await f.seats()).toMatchObject([{ status: "LISTED_IN_POOL", credentialVersion: 4 }]);
    expect((await f.scan(f.original)).admitted).toBe(false);
  });

  it("keeps the reservation through a slow Auto-Buy charge and settles only once", async () => {
    const f = await fixture();
    await f.exchange.joinWaitlist({ ...f.selection, identityId: f.buyer.id, autoBuy: true });
    const charge = f.payment.chargeOffSession.bind(f.payment);
    let expired: number | undefined;
    f.payment.chargeOffSession = async input => {
      const duringCharge = await f.exchange.expireStaleOffers(new Date(f.now.getTime() + 20 * 60000));
      expired = duringCharge.expiredCount;
      return charge(input);
    };
    const { matchOutcome } = await f.pool();
    expect(expired).toBe(0);
    expect(matchOutcome.mode).toBe("AUTO_BUY_SETTLED");
    expect(f.payment.charges.size).toBe(2);
    expect(f.payment.refunds).toHaveLength(1);
    const seats = await f.seats();
    expect(seats).toHaveLength(2);
    expect(seats.filter(t => t.status === "ACTIVE")).toMatchObject([{ ownerIdentityId: f.buyer.id }]);
    expect((await f.scan(f.original)).admitted).toBe(false);
  });

  it("leaves an inconsistent hold intact without blocking recovery of an unrelated hold", async () => {
    const stale = await fixture();
    const valid = await fixture();
    for (const f of [stale, valid]) {
      await f.exchange.joinWaitlist({ ...f.selection, identityId: f.buyer.id, autoBuy: false });
      expect((await f.pool()).matchOutcome.mode).toBe("MANUAL_OFFER_LOCKED");
    }
    await stale.db.update(tickets).set({ status: "REVOKED" }).where(eq(tickets.id, stale.source.id));
    const [offer] = await stale.db.select().from(waitlistEntries).where(eq(waitlistEntries.eventId, stale.source.eventId));
    await expect(stale.exchange.claimManualWaitlistOffer({
      waitlistEntryId: offer!.id, buyerIdentityId: stale.buyer.id
    })).rejects.toThrow(/reservation changed/);
    expect(stale.payment.charges.size).toBe(1);
    expect(stale.payment.refunds).toHaveLength(0);
    const later = new Date(valid.now.getTime() + 20 * 60_000);
    expect(await valid.exchange.expireStaleOffers(later)).toMatchObject({ expiredCount: 1, rematchedCount: 0 });
    expect(await stale.seats()).toMatchObject([{ status: "REVOKED" }]);
    expect(await valid.seats()).toMatchObject([{ status: "LISTED_IN_POOL" }]);
    expect(await stale.db.select().from(exchangeListings).where(eq(exchangeListings.ticketId, stale.source.id)))
      .toMatchObject([{ status: "LOCKED" }]);
    expect(await stale.db.select().from(waitlistEntries).where(eq(waitlistEntries.eventId, stale.source.eventId)))
      .toMatchObject([{ status: "OFFERED" }]);
    expect(await valid.db.select().from(waitlistEntries).where(eq(waitlistEntries.eventId, valid.source.eventId)))
      .toMatchObject([{ status: "EXPIRED" }]);
  });

  it("still checks direct sales if exchange reconciliation fails", async () => {
    const f = await fixture();
    const direct = vi.spyOn(f.direct, "sweep");
    vi.spyOn(f.exchange, "expireStaleOffers").mockRejectedValueOnce(new Error("Reconciliation unavailable"));
    await expect(f.expireOffers()).rejects.toThrow(/Reconciliation unavailable/);
    expect(direct).toHaveBeenCalledTimes(1);
  });

  it("shares one pending sweep across overlapping passes while other jobs keep running", async () => {
    const f = await fixture();
    let finish!: () => void;
    const slow = new Promise<void>(resolve => { finish = resolve; });
    const direct = vi.spyOn(f.direct, "sweep").mockImplementationOnce(async () => { await slow; });
    const exchange = vi.spyOn(f.exchange, "expireStaleOffers");
    const first = f.expireOffers();
    await vi.waitFor(() => expect(direct).toHaveBeenCalledTimes(1));
    await exchange.mock.results[0]!.value;
    const second = f.expireOffers();
    try {
      await vi.waitFor(() => expect(exchange).toHaveBeenCalledTimes(2));
    } finally {
      finish();
      await Promise.all([first, second]);
    }
    expect(direct).toHaveBeenCalledTimes(1);
    await f.expireOffers();
    expect(direct).toHaveBeenCalledTimes(2);
  });

  it("keeps the scheduled settlement job running through a stalled or failed checkout pass", async () => {
    const f = await fixture();
    let fail!: (error: Error) => void;
    const delayed = new Promise<void>((_, reject) => { fail = reject; });
    const direct = vi.spyOn(f.direct, "sweep").mockReturnValueOnce(delayed);
    const release = vi.spyOn(f.exchange, "processDueSettlements");
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      f.scheduleMaintenance();
      f.scheduleMaintenance();
      await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1));
      await release.mock.results[0]!.value;
      f.scheduleMaintenance();
      await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(2));
      expect(direct).toHaveBeenCalledTimes(1);
      fail(new Error("Simulated provider diagnostic"));
      await vi.waitFor(() => expect(warning).toHaveBeenCalledWith("[ihatestubhub-worker] maintenance job deferred."));
      expect(JSON.stringify(warning.mock.calls)).not.toContain("provider diagnostic");
      await f.expireOffers();
      expect(direct).toHaveBeenCalledTimes(2);
    } finally {
      warning.mockRestore();
    }
  });
});
