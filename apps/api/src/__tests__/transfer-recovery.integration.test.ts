import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POLICY_PRESETS } from "@ihatestubhub/core";
import { DefaultIdentityAdapter } from "../adapters/identity.js";
import { MockPaymentAdapter } from "../adapters/payment.js";
import type { DatabaseHandle } from "../db/client.js";
import { gateCheckins, ticketAuditEvents, tickets, ticketTransfers } from "../db/schema.js";
import { ExchangeService } from "../services/exchange.service.js";
import { GateService } from "../services/gate.service.js";
import { TicketingService } from "../services/ticketing.service.js";
import { createLocalTestDatabase } from "./local-database.js";

let handle: DatabaseHandle;
let sequence = 0;
beforeAll(async () => { handle = await createLocalTestDatabase(); });
afterAll(async () => { await handle?.close(); });

async function fixture() {
  const { db } = handle;
  const payment = new MockPaymentAdapter();
  const ticketing = new TicketingService(db, payment, new DefaultIdentityAdapter(randomUUID()));
  const exchange = new ExchangeService(db, payment);
  const gate = new GateService(db);
  const fan = () => ticketing.registerIdentity({
    email: randomUUID() + "@example.invalid", displayName: "Test fan",
    phoneNumber: "+120255501" + String(++sequence).padStart(2, "0")
  });
  const sender = await fan();
  const recipient = await fan();
  const { event, tiers } = await ticketing.createEvent({
    slug: randomUUID(), name: "Transfer fixture", city: "Test city", venueName: "Test venue",
    startsAt: new Date(Date.now() + 3600_000), policyConfig: POLICY_PRESETS.US_TRANSFER_COMPLIANT,
    tiers: [{ name: "Main", faceValueCents: 1000, totalCapacity: 110 }]
  });
  const eventId = event.id;
  const order = await ticketing.issuePrimaryOrder({
    identityId: sender.id, eventId, tierId: tiers[0]!.id, quantity: 1
  });
  const original = order.tickets[0]!;
  const ticketId = original.id;
  const send = (now?: Date) => exchange.initiateControlledTransfer({
    ticketId, fromIdentityId: sender.id, toEmail: recipient.email, now
  });
  const cancel = (transferId: string, now?: Date) =>
    exchange.cancelControlledTransfer({ transferId, fromIdentityId: sender.id, now });
  const accept = (transferId: string, now?: Date) =>
    exchange.acceptControlledTransfer({ transferId, recipientIdentityId: recipient.id, now });
  const pass = () => gate.issueLiveFairPass({ ticketId, ownerIdentityId: sender.id });
  const check = (token: string) => gate.checkInAtGate({ eventId, token, gateId: "NORTH" });
  const inventory = () => db.select().from(tickets).where(eq(tickets.eventId, eventId));
  const receipts = () => db.select({ id: gateCheckins.id }).from(gateCheckins).where(eq(gateCheckins.eventId, eventId));
  const audit = (action: string) => db.select().from(ticketAuditEvents)
    .where(and(eq(ticketAuditEvents.eventId, eventId), eq(ticketAuditEvents.action, action)));
  const transfer = async (id: string) => {
    const [row] = await db.select().from(ticketTransfers).where(eq(ticketTransfers.id, id));
    return row!;
  };
  return { db, exchange, gate, eventId, sender, recipient, original, ticketId,
    send, cancel, accept, pass, check, inventory, receipts, audit, transfer };
}

describe("Controlled transfer recovery and admission", () => {
  it("allows only the sender to cancel once and invalidates the old online and queued credentials", async () => {
    const f = await fixture();
    const old = await f.pass();
    const { id } = await f.send();
    await expect(f.exchange.cancelControlledTransfer({
      transferId: id, fromIdentityId: f.recipient.id
    })).rejects.toThrow(/not found/);
    await expect(f.pass()).rejects.toThrow(/TRANSFER_PENDING/);
    const outcomes = await Promise.allSettled([f.cancel(id), f.cancel(id)]);
    expect(outcomes.filter(result => result.status === "fulfilled")).toHaveLength(1);
    await expect(f.accept(id)).rejects.toThrow(/not found/);
    expect(await f.transfer(id)).toMatchObject({ status: "CANCELLED", toEmail: "" });
    expect(await f.inventory()).toMatchObject([{
      id: f.ticketId, status: "ACTIVE", ownerIdentityId: f.sender.id, transferCount: 0,
      credentialVersion: f.original.credentialVersion + 2
    }]);
    const audit = await f.audit("TICKET_DIRECT_TRANSFER_CANCELLED");
    expect(audit).toHaveLength(1);
    expect(audit[0]!.actorIdentityId).toBe(f.sender.id);
    expect(audit[0]!.metadata).toEqual({ transferId: id });
    const bundle = await f.gate.getOfflineGateBundle(f.eventId);
    expect(bundle.revocationList.minValidVersionByTicketId[f.ticketId]).toBe(f.original.credentialVersion + 2);
    expect(await f.check(old.token)).toMatchObject({ admitted: false, reasonCode: "CREDENTIAL_VERSION_SUPERSEDED" });
    const sync = await f.gate.syncOfflineCheckInBatch({ eventId: f.eventId, scans: [
      { gateId: "SOUTH", token: old.token, scannedAtUnixSec: old.payload.iat }
    ] });
    expect(sync.results).toMatchObject([{ status: "REJECTED", reasonCode: "CREDENTIAL_VERSION_SUPERSEDED" }]);
    const { token } = await f.pass();
    const scans = await Promise.all([f.check(token), f.check(token)]);
    expect(scans.filter(scan => scan.admitted)).toHaveLength(1);
    expect(await f.receipts()).toHaveLength(1);
  });

  it("restores at the exact deadline once, even with concurrent maintenance workers", async () => {
    const f = await fixture();
    const { id, expiresAt } = await f.send(new Date(Date.now() - 72 * 3600_000));
    await f.exchange.expireStaleTransfers(new Date(expiresAt.getTime() - 1));
    expect((await f.transfer(id)).status).toBe("PENDING");
    await expect(f.accept(id, expiresAt)).rejects.toThrow(/expired/);
    await Promise.all([f.exchange.expireStaleTransfers(expiresAt), f.exchange.expireStaleTransfers(expiresAt)]);
    expect(await f.transfer(id)).toMatchObject({ status: "EXPIRED", toEmail: "" });
    expect(await f.inventory()).toMatchObject([{
      id: f.ticketId, status: "ACTIVE", credentialVersion: f.original.credentialVersion + 2
    }]);
    expect(await f.audit("TICKET_DIRECT_TRANSFER_EXPIRED")).toMatchObject([{
      actorIdentityId: null, ticketId: f.ticketId, metadata: { transferId: id }
    }]);
    const replacement = await f.send();
    await expect(f.cancel(id)).rejects.toThrow(/not found/);
    expect((await f.transfer(replacement.id)).status).toBe("PENDING");
    await f.cancel(replacement.id, replacement.expiresAt);
    expect((await f.inventory())[0]!.status).toBe("ACTIVE");
  });

  it("chooses one outcome when the sender cancels as the recipient accepts", async () => {
    const f = await fixture();
    const { id } = await f.send();
    const [accepted, cancelled] = await Promise.allSettled([f.accept(id), f.cancel(id)]);
    expect([accepted, cancelled].filter(outcome => outcome.status === "fulfilled")).toHaveLength(1);
    const taken = accepted.status === "fulfilled";
    const inventory = await f.inventory();
    expect((await f.transfer(id)).status).toBe(taken ? "ACCEPTED" : "CANCELLED");
    expect(inventory).toHaveLength(taken ? 2 : 1);
    const active = inventory.filter(row => row.status === "ACTIVE");
    expect(active).toHaveLength(1);
    expect(active[0]!.ownerIdentityId).toBe(taken ? f.recipient.id : f.sender.id);
    expect(active[0]!.seatLabel).toBe(f.original.seatLabel);
    expect(await f.audit("TICKET_DIRECT_TRANSFER_ACCEPTED")).toHaveLength(taken ? 1 : 0);
    expect(await f.audit("TICKET_DIRECT_TRANSFER_CANCELLED")).toHaveLength(taken ? 0 : 1);
  });

  it("cannot both initiate a transfer and record admission for the same pass", async () => {
    const f = await fixture();
    const { token } = await f.pass();
    const [entry, sent] = await Promise.allSettled([f.check(token), f.send()]);
    if (entry.status === "rejected") throw entry.reason;
    const admitted = entry.value.admitted;
    expect(sent.status === "fulfilled").toBe(!admitted);
    const rows = await f.db.select({ id: ticketTransfers.id }).from(ticketTransfers)
      .where(eq(ticketTransfers.ticketId, f.ticketId));
    expect(rows).toHaveLength(admitted ? 0 : 1);
    expect((await f.inventory())[0]!.status).toBe(admitted ? "CHECKED_IN" : "TRANSFER_PENDING");
    expect(await f.receipts()).toHaveLength(admitted ? 1 : 0);
    expect((await f.check(token)).admitted).toBe(false);
    if (sent.status === "fulfilled") await f.cancel(sent.value.id);
  });

  it("rolls back the ticket and transfer if the recovery audit fails", async () => {
    const f = await fixture();
    const { id } = await f.send();
    await f.db.execute(sql`ALTER TABLE ticket_audit_events ADD CONSTRAINT test_transfer_failure
      CHECK (action <> 'TICKET_DIRECT_TRANSFER_CANCELLED') NOT VALID`);
    try {
      await expect(f.cancel(id)).rejects.toThrow();
    } finally {
      await f.db.execute(sql`ALTER TABLE ticket_audit_events DROP CONSTRAINT test_transfer_failure`);
    }
    expect((await f.transfer(id)).status).toBe("PENDING");
    expect(await f.inventory()).toMatchObject([{
      id: f.ticketId, status: "TRANSFER_PENDING", credentialVersion: f.original.credentialVersion + 1
    }]);
    await f.cancel(id);
  });

  it("limits each maintenance batch and leaves revoked tickets alone", async () => {
    const f = await fixture();
    const expiresAt = new Date(Date.now() - 96 * 3600_000);
    const pending = Array.from({ length: 101 }, (_, index) => ({
      ...f.original, id: randomUUID(), seatLabel: "Seat-" + index, status: "TRANSFER_PENDING"
    }));
    await f.db.insert(tickets).values(pending);
    await f.db.update(tickets).set({ status: "REVOKED" }).where(eq(tickets.id, f.ticketId));
    await f.db.insert(ticketTransfers).values([f.original, ...pending].map(ticket => ({
      id: randomUUID(), ticketId: ticket.id, fromIdentityId: f.sender.id, toEmail: f.recipient.email, expiresAt
    })));
    expect(await f.exchange.expireStaleTransfers(expiresAt)).toEqual({ expiredCount: 100 });
    expect(await f.exchange.expireStaleTransfers(expiresAt)).toEqual({ expiredCount: 1 });
    expect((await f.inventory()).find(row => row.id === f.ticketId)?.status).toBe("REVOKED");
    expect(await f.audit("TICKET_DIRECT_TRANSFER_EXPIRED")).toHaveLength(101);
  });
});
