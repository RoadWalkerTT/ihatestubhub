import { randomBytes, randomUUID } from "node:crypto";
import { POLICY_PRESETS } from "@ihatestubhub/core";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DefaultIdentityAdapter } from "../adapters/identity.js";
import { MockPaymentAdapter } from "../adapters/payment.js";
import { createApp } from "../app.js";
import { createDatabase, type DatabaseHandle } from "../db/client.js";
import { directSales, identities, orders, ticketAuditEvents, tickets, ticketTransfers } from "../db/schema.js";
import { readWallet } from "../services/wallet.js";

let handle: DatabaseHandle;
beforeAll(async () => { handle = await createDatabase(); });
afterAll(async () => { await handle?.close(); });

let sequence = 0;
async function setup() {
  const { db } = handle;
  const { app, services } = createApp({
    db, paymentAdapter: new MockPaymentAdapter(), identityAdapter: new DefaultIdentityAdapter()
  });
  const { ticketing, exchange, gate, privacy, auth } = services;
  const register = () => {
    const n = ++sequence;
    return ticketing.registerIdentity({
      email: "transfer-" + n + "@example.invalid", displayName: "Test fan",
      phoneNumber: "+121255501" + String(n).padStart(2, "0")
    });
  };
  const sender = await register();
  const recipient = await register();
  const { event, tiers } = await ticketing.createEvent({
    slug: "privacy-" + sequence, name: "Transfer test", venueName: "Hall", city: "Test",
    startsAt: new Date(Date.now() + 3600_000), policyConfig: POLICY_PRESETS.US_TRANSFER_COMPLIANT,
    tiers: [{ name: "Floor", faceValueCents: 100, totalCapacity: 10 }]
  });
  const selection = { eventId: event.id, tierId: tiers[0]!.id };
  const issue = async () => (await ticketing.issuePrimaryOrder({
    ...selection, identityId: sender.id, quantity: 1
  })).tickets[0]!;
  const invite = (ticketId: string, toEmail = recipient.email, now?: Date) =>
    exchange.initiateControlledTransfer({ ticketId, fromIdentityId: sender.id, toEmail, now });
  const source = async (id: string) => (await db.select().from(tickets).where(eq(tickets.id, id)))[0]!;
  const transfer = async (id: string) =>
    (await db.select().from(ticketTransfers).where(eq(ticketTransfers.id, id)))[0]!;
  const pass = (ticketId: string, ownerIdentityId: string) => gate.issueLiveFairPass({ ticketId, ownerIdentityId });
  const scan = (token: string) => gate.checkInAtGate({ eventId: event.id, gateId: "A", token });
  const erase = () => privacy.eraseIdentityGdpr({ identityId: recipient.id });
  return { db, app, auth, privacy, exchange, sender, recipient, selection, register, issue, invite, source, transfer, pass, scan, erase };
}

describe("Recipient privacy and ticket ownership", () => {
  it("reserves a ticket once and returns only the invitation receipt to the sender", async () => {
    const { app, db, auth, sender, recipient, issue } = await setup();
    const ticket = await issue();
    const session = await auth.mintSession(sender.id);
    const send = () => app.request("/api/transfers", {
      method: "POST",
      headers: { authorization: "Bearer " + session.sessionToken, "content-type": "application/json" },
      body: JSON.stringify({ ticketId: ticket.id, toEmail: recipient.email })
    });
    const responses = await Promise.all([send(), send()]);
    expect(responses.map((response) => response.status).sort()).toEqual([201, 400]);
    const rows = await db.select().from(ticketTransfers).where(eq(ticketTransfers.ticketId, ticket.id));
    expect(rows).toHaveLength(1);
    expect(await responses.find((response) => response.status === 201)!.json()).toEqual({
      transfer: { id: rows[0]!.id, status: "PENDING", expiresAt: rows[0]!.expiresAt.toISOString() }
    });
  });

  it("cancels pending and overdue invitations, revokes sessions and isolates a new account at the same address", async () => {
    const { db, app, auth, exchange, recipient, sender, issue, invite, source, transfer, pass, scan, erase } = await setup();
    const ticket = await issue();
    const original = await pass(ticket.id, sender.id);
    const open = await invite(ticket.id, " " + recipient.email.toUpperCase() + " ");
    const overdue = await invite((await issue()).id, recipient.email, new Date(Date.now() - 72 * 3600_000));
    const unrelated = await invite((await issue()).id, "unregistered@example.invalid");
    const session = await auth.mintSession(recipient.id);
    const second = await auth.mintSession(recipient.id);
    const challenge = await auth.requestFanCode(recipient.email);
    const headers = { authorization: "Bearer " + session.sessionToken };
    const requestErase = () => app.request("/api/privacy/gdpr-erase", { method: "POST", headers });
    expect((await readWallet(db, recipient)).transfers.map((item) => item.id)).toContain(open.id);
    expect((await requestErase()).status).toBe(200);
    expect((await requestErase()).status).toBe(401);
    expect(await auth.resolveSession(second.sessionToken)).toBeNull();
    await expect(auth.verifyOtp({ challengeId: challenge.challengeId, code: challenge.devPreviewCode! }))
      .rejects.toThrow(/consumed/);
    await expect(auth.registerPasskey({
      identityId: recipient.id, accessRevision: recipient.accessRevision,
      publicKeyHex: randomBytes(32).toString("hex")
    })).rejects.toThrow();
    for (const invitation of [open, overdue]) {
      expect(await transfer(invitation.id)).toMatchObject({ status: "CANCELLED", toEmail: "[ERASED]" });
      expect(await source(invitation.ticketId)).toMatchObject({
        status: "ACTIVE", ownerIdentityId: sender.id, credentialVersion: 3
      });
    }
    expect(await transfer(unrelated.id)).toEqual(unrelated);
    expect((await source(unrelated.ticketId)).status).toBe("TRANSFER_PENDING");
    expect(await scan(original.token)).toMatchObject({
      admitted: false, reasonCode: "CREDENTIAL_VERSION_SUPERSEDED"
    });
    expect((await scan((await pass(ticket.id, sender.id)).token)).admitted).toBe(true);

    const signup = await auth.requestFanCode(recipient.email);
    const next = await auth.verifyOtp({ challengeId: signup.challengeId, code: signup.devPreviewCode! });
    expect(next.identity.id).not.toBe(recipient.id);
    expect((await readWallet(db, next.identity)).transfers).toEqual([]);
    await expect(exchange.acceptControlledTransfer({ transferId: open.id, recipientIdentityId: next.identity.id }))
      .rejects.toThrow(/Pending transfer not found/);
    const fresh = await invite(overdue.ticketId);
    await erase(); // A delayed retry for the old ID cannot affect the new account.
    expect((await readWallet(db, recipient)).transfers).toEqual([]);
    expect((await readWallet(db, next.identity)).transfers.map((row) => row.id)).toEqual([fresh.id]);
    const audits = await db.select().from(ticketAuditEvents).where(and(
      eq(ticketAuditEvents.actorIdentityId, recipient.id), eq(ticketAuditEvents.action, "GDPR_ART17_IDENTITY_ERASED")
    ));
    expect(audits).toHaveLength(1);
    expect(audits[0]?.metadata.incomingTransfersCancelled).toBe(2);
    expect(JSON.stringify(audits)).not.toContain(recipient.email);
    const [old] = await db.select().from(identities).where(eq(identities.id, recipient.id));
    expect(old).toMatchObject({ passkeyRegistered: false, accessRevision: recipient.accessRevision + 1 });
  });

  it("drops contact details on acceptance and scrubs historical rows without rewriting admissions or orders", async () => {
    const { db, exchange, recipient, issue, invite, source, transfer, pass, scan, erase, selection } = await setup();
    const accepted = await invite((await issue()).id);
    const { newTicket } = await exchange.acceptControlledTransfer({
      transferId: accepted.id, recipientIdentityId: recipient.id
    });
    expect(await transfer(accepted.id)).toMatchObject({ status: "ACCEPTED", toEmail: "[ERASED]" });
    // Simulate historical records that kept an address after closing.
    await db.update(ticketTransfers).set({ toEmail: recipient.email }).where(eq(ticketTransfers.id, accepted.id));
    await db.insert(ticketTransfers).values({ ...accepted, id: randomUUID(), status: "EXPIRED" });
    const other = await invite((await issue()).id);
    await expect(erase()).rejects.toThrow(/active\/unsettled/);
    expect(await transfer(other.id)).toEqual(other);
    expect((await transfer(accepted.id)).toEmail).toBe(recipient.email);
    expect((await scan((await pass(newTicket.id, recipient.id)).token)).admitted).toBe(true);
    const ledger = () => db.select().from(orders).where(eq(orders.eventId, selection.eventId)).orderBy(orders.id);
    const before = await ledger();
    await erase();
    expect(await ledger()).toEqual(before);
    expect((await source(newTicket.id)).status).toBe("CHECKED_IN");
    expect((await source(accepted.ticketId)).status).toBe("TRANSFERRED_OUT");
    const history = await db.select({ status: ticketTransfers.status, email: ticketTransfers.toEmail })
      .from(ticketTransfers).where(eq(ticketTransfers.ticketId, accepted.ticketId)).orderBy(ticketTransfers.status);
    expect(history).toEqual([
      { status: "ACCEPTED", email: "[ERASED]" }, { status: "EXPIRED", email: "[ERASED]" }
    ]);
  });

  it("leaves invitations intact during payment deferral and blocks erasure by an unsettled sender", async () => {
    const { db, selection, recipient, sender, privacy, issue, invite, transfer, source, erase } = await setup();
    const pending = await invite((await issue()).id);
    await db.insert(directSales).values({
      ...selection, id: randomUUID(), requestId: randomUUID(), identityId: recipient.id,
      quantity: 1, currency: "USD", amountCents: 100, expiresAt: new Date(Date.now() + 60000)
    });
    await expect(erase()).rejects.toThrow(/payment is pending/);
    await expect(privacy.eraseIdentityGdpr({ identityId: sender.id })).rejects.toThrow(/active\/unsettled/);
    expect(await transfer(pending.id)).toEqual(pending);
    expect((await source(pending.ticketId)).status).toBe("TRANSFER_PENDING");
  });

  it("does not reactivate terminal, reassigned or still-reserved tickets in older data", async () => {
    const { db, register, issue, invite, transfer, source, erase } = await setup();
    const checked = await invite((await issue()).id);
    const revoked = await invite((await issue()).id);
    const reassigned = await invite((await issue()).id);
    const shared = await invite((await issue()).id);
    await db.update(tickets).set({ status: "CHECKED_IN" }).where(eq(tickets.id, checked.ticketId));
    await db.update(tickets).set({ status: "REVOKED" }).where(eq(tickets.id, revoked.ticketId));
    await db.update(tickets).set({ ownerIdentityId: (await register()).id }).where(eq(tickets.id, reassigned.ticketId));
    const other = { ...shared, id: randomUUID(), toEmail: "elsewhere@example.invalid" };
    await db.insert(ticketTransfers).values(other);
    const ids = [checked, revoked, reassigned, shared].map((row) => row.ticketId);
    const before = await Promise.all(ids.map(source));
    await erase();
    expect(await Promise.all(ids.map(source))).toEqual(before);
    expect(await transfer(other.id)).toEqual(other);
    expect(await transfer(shared.id)).toMatchObject({ status: "CANCELLED", toEmail: "[ERASED]" });
  });
});
