import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POLICY_PRESETS } from "@ihatestubhub/core";
import { createApp } from "../app.js";
import { DefaultIdentityAdapter } from "../adapters/identity.js";
import { MockPaymentAdapter } from "../adapters/payment.js";
import type { MailDelivery } from "../adapters/mail.js";
import type { DatabaseHandle } from "../db/client.js";
import { gateCheckins, identities, staffAssignments, ticketAuditEvents } from "../db/schema.js";
import { InvitationUnavailable, provisionFirstOrganizer } from "../services/staff.service.js";
import { createLocalTestDatabase } from "./local-database.js";

let handle: DatabaseHandle;
const email = () => randomUUID() + "@example.invalid";
const organizerEmail = email();
let sequence = 0;

beforeAll(async () => {
  handle = await createLocalTestDatabase();
  await provisionFirstOrganizer(handle.db, organizerEmail);
});
afterAll(async () => { await handle?.close(); });

async function fixture() {
  const { db } = handle;
  const sent: string[] = [];
  const mail: MailDelivery = {
    async sendCode() { throw new Error("Unexpected mail"); },
    async sendInvitation({ to }) { sent.push(to); }
  };
  const deps = {
    db, paymentAdapter: new MockPaymentAdapter(), identityAdapter: new DefaultIdentityAdapter(randomUUID())
  };
  const { app, services } = createApp({ ...deps, mail });
  const { ticketing, auth, gate } = services;
  const session = async (id: string) => (await auth.mintSession(id)).sessionToken;
  const [admin] = await db.select().from(identities).where(eq(identities.email, organizerEmail));
  const organizer = await session(admin!.id);
  const fan = await ticketing.registerIdentity({
    email: email(), displayName: "Test fan", phoneNumber: "+120255501" + String(++sequence).padStart(2, "0")
  });
  const signedIn = await session(fan.id);
  const event = () => ticketing.createEvent({
    slug: randomUUID(), name: "Fixture", city: "Test city", venueName: "Test arena",
    startsAt: new Date(Date.now() + 3600_000), policyConfig: POLICY_PRESETS.US_TRANSFER_COMPLIANT,
    tiers: [{ name: "Main", faceValueCents: 0, totalCapacity: 10 }]
  });
  const primary = await event();
  const other = await event();
  const eventId = primary.event.id;
  const path = "/api/events/" + eventId;
  const second = "/api/events/" + other.event.id;
  const request = (route: string, token?: string, data?: unknown, target = app) => target.request(route, {
    method: data === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", ...(token && { authorization: "Bearer " + token }) },
    body: data === undefined ? undefined : JSON.stringify(data)
  });
  const invite = (address = fan.email, gateId = "East") =>
    request(path + "/staff", organizer, { email: address, gateId });
  const accept = (id: string, as = signedIn) => request("/api/staff/" + id + "/accept", as, {});
  const revoke = (id: string, at = path) => request(at + "/staff/" + id + "/revoke", organizer, {});
  const grant = async () => {
    const response = await invite();
    expect(response.status).toBe(201);
    const { assignment } = await response.json();
    expect((await accept(assignment.id)).status).toBe(200);
    return assignment.id as string;
  };
  const issue = async () => {
    const { tickets } = await ticketing.issuePrimaryOrder({
      eventId, tierId: primary.tiers[0]!.id, identityId: fan.id, quantity: 1
    });
    const { token, payload } = await gate.issueLiveFairPass({ ticketId: tickets[0]!.id, ownerIdentityId: fan.id });
    return { token, scannedAtUnixSec: payload.iat, gateId: "EAST" };
  };
  const receipts = () => db.select({ id: gateCheckins.id }).from(gateCheckins).where(eq(gateCheckins.eventId, eventId));
  return {
    admin: admin!, organizer, fan, signedIn, session, deps, mail, sent, services, eventId, path, second,
    request, invite, accept, revoke, grant, issue, receipts
  };
}

describe("Invited venue staff", () => {
  it("provisions only the initial organizer and never upgrades an existing account", async () => {
    const f = await fixture();
    await expect(provisionFirstOrganizer(handle.db, email())).rejects.toThrow();
    await expect(provisionFirstOrganizer(handle.db, f.fan.email)).rejects.toThrow();
    expect((await f.request(f.path + "/staff", f.signedIn)).status).toBe(403);
  });

  it("allows local organizer recovery after erasure but never while suspended", async () => {
    const f = await fixture();
    const admin = eq(identities.id, f.admin.id);
    await handle.db.update(identities).set({ isBanned: true }).where(admin);
    await expect(provisionFirstOrganizer(handle.db, email())).rejects.toThrow();
    await handle.db.update(identities).set({ isBanned: false }).where(admin);
    expect((await f.request("/api/privacy/gdpr-erase", f.organizer, {})).status).toBe(200);
    expect((await f.request(f.path + "/staff", f.organizer)).status).toBe(401);
    await expect(provisionFirstOrganizer(handle.db, f.fan.email)).rejects.toThrow();
    await provisionFirstOrganizer(handle.db, organizerEmail);
    const admins = await handle.db.select({ id: identities.id }).from(identities)
      .where(eq(identities.role, "ORGANIZER_ADMIN"));
    expect(admins).toHaveLength(1);
    expect(admins[0]!.id).not.toBe(f.admin.id);
  });

  it("restricts roster, invitations and revocation to organizers and enforces the event scope", async () => {
    const f = await fixture();
    const input = { email: f.fan.email, gateId: "A" };
    const staff = f.path + "/staff";
    expect((await f.request(staff)).status).toBe(401);
    expect((await f.request(staff, f.signedIn, input)).status).toBe(403);
    expect((await f.request(staff, f.organizer, { ...input, role: "ORGANIZER_ADMIN" })).status).toBe(400);
    expect((await f.invite(f.fan.email, "A/B")).status).toBe(400);
    expect((await f.invite(f.admin.email)).status).toBe(409);
    expect(f.sent).toHaveLength(0);
    const { assignment } = await (await f.invite()).json();
    const revokePath = staff + "/" + assignment.id + "/revoke";
    expect((await f.request(revokePath, f.signedIn, {})).status).toBe(403);
    expect((await f.revoke(assignment.id, f.second)).status).toBe(409);
    expect((await f.revoke(assignment.id)).status).toBe(200);
    expect((await f.accept(assignment.id)).status).toBe(409);
    expect(await (await f.request(staff, f.organizer)).json()).toMatchObject({
      assignments: [{ status: "REVOKED", gateId: "EAST" }]
    });
    expect(JSON.stringify(await handle.db.select().from(ticketAuditEvents)
      .where(eq(ticketAuditEvents.eventId, f.eventId))).includes(f.fan.email)).toBe(false);
  });

  it("creates an email-only invitee, with no rights before acceptance or outside the assigned event", async () => {
    const f = await fixture();
    const address = email();
    const { assignment } = await (await f.invite(address.toUpperCase())).json();
    expect(f.sent.length === 1 && f.sent[0] === address).toBe(true);
    const [person] = await handle.db.select().from(identities).where(eq(identities.email, address));
    expect(person?.verificationLevel).toBe("EMAIL_ONLY");
    const operator = await f.session(person!.id);
    const bundle = "/gate/bundle";
    expect((await f.request(f.path + bundle, operator)).status).toBe(403);
    expect((await f.accept(assignment.id)).status).toBe(409);
    const mine = await (await f.request("/api/staff/me", operator)).json();
    expect(mine.assignments[0].status).toBe("PENDING");
    expect(mine.assignments[0]).not.toHaveProperty("email");
    expect(await (await f.request("/api/staff/me", f.signedIn)).json()).toEqual({ assignments: [] });
    expect((await f.accept(assignment.id, operator)).status).toBe(200);
    expect((await f.request(f.path + bundle, operator)).status).toBe(200);
    expect((await f.request(f.second + bundle, operator)).status).toBe(403);
    expect((await f.request(f.path + "/telemetry", operator)).status).toBe(403);
    expect((await f.request(f.path + "/staff", operator)).status).toBe(403);
    expect((await f.request("/api/admin/jobs/expire-offers", operator, {})).status).toBe(403);
  });

  it("permits a fan to work at one gate without a role change and blocks the same cookie after revocation", async () => {
    const f = await fixture();
    const id = await f.grant();
    const scan = await f.issue();
    const route = f.path + "/gate/checkin";
    expect((await f.request(route, f.signedIn, { ...scan, gateId: "WEST" })).status).toBe(403);
    expect((await f.request(f.second + "/gate/checkin", f.signedIn, scan)).status).toBe(403);
    expect(await f.receipts()).toHaveLength(0);
    expect((await f.request(route, f.signedIn, scan)).status).toBe(200);
    expect((await f.request(route, f.signedIn, scan)).status).toBe(409);
    await f.revoke(id);
    expect((await f.request(route, f.signedIn, await f.issue())).status).toBe(403);
    expect((await f.request(f.path + "/gate/bundle", f.signedIn)).status).toBe(403);
    expect((await f.request("/api/wallet", f.signedIn)).status).toBe(200);
    expect((await (await f.request("/api/auth/me", f.signedIn)).json()).identity.role).toBe("FAN");
    expect(await f.receipts()).toHaveLength(1);
  });

  it("rejects the whole mixed batch before writing and fences old queues after re-invitation", async () => {
    const f = await fixture();
    const assignmentId = await f.grant();
    const scan = { ...await f.issue(), assignmentId };
    const batch = (scans: unknown[]) => f.request(f.path + "/gate/sync-batch", f.signedIn, { scans });
    expect((await batch([scan, { ...scan, gateId: "WEST" }])).status).toBe(403);
    expect((await batch([{ ...scan, assignmentId: undefined }])).status).toBe(403);
    await f.revoke(assignmentId);
    expect((await batch([scan])).status).toBe(403);
    const next = await f.grant();
    expect(next).not.toBe(assignmentId);
    expect((await batch([scan])).status).toBe(403);
    expect(await f.receipts()).toHaveLength(0);
    const good = { ...await f.issue(), assignmentId: next };
    // A replacement grant must reject a scan from before it was accepted,
    // even if the queued record has been relabelled with the new ID.
    const old = { ...scan, assignmentId: next, scannedAtUnixSec: scan.scannedAtUnixSec - 1 };
    expect((await batch([good, old])).status).toBe(403);
    expect(await f.receipts()).toHaveLength(0);
    expect(await (await batch([good])).json()).toMatchObject({ syncedCount: 1 });
    expect(await f.receipts()).toHaveLength(1);
  });

  it("reconciles reversed concurrent batches once and returns results in each scanner's order", async () => {
    const f = await fixture();
    const assignmentId = await f.grant();
    const first = { ...await f.issue(), assignmentId };
    const second = { ...await f.issue(), assignmentId };
    const send = async (scans: typeof first[]) => {
      const response = await f.request(f.path + "/gate/sync-batch", f.signedIn, { scans });
      expect(response.status).toBe(200);
      return (await response.json()).results as Array<{ status: string; ticketId: string }>;
    };
    const [a, b] = await Promise.all([send([first, second]), send([second, first])]);
    expect(a.map(r => r.ticketId)).toEqual(b.map(r => r.ticketId).reverse());
    expect(a.concat(b).map(r => r.status).sort()).toEqual([
      "CONFLICT_DUPLICATE", "CONFLICT_DUPLICATE", "SYNCED", "SYNCED"
    ]);
    expect(await f.receipts()).toHaveLength(2);
    const repeated = await f.issue();
    const pair = { ...repeated, assignmentId };
    expect((await send([pair, pair])).map(r => r.status)).toEqual(["SYNCED", "CONFLICT_DUPLICATE"]);
  });

  it("serializes duplicate deliveries and accepts a pending invitation only once", async () => {
    const f = await fixture();
    const responses = await Promise.all([f.invite(), f.invite()]);
    expect(responses.map(r => r.status).sort()).toEqual([201, 409]);
    expect(f.sent).toHaveLength(1);
    const { assignment } = await responses.find(r => r.ok)!.json();
    const accepts = await Promise.all([f.accept(assignment.id), f.accept(assignment.id)]);
    expect(accepts.map(r => r.status).sort()).toEqual([200, 409]);
    expect((await f.invite()).status).toBe(409);
  });

  it("expires on the exact deadline and supports a fresh invitation", async () => {
    const f = await fixture();
    const staff = f.services.staffAccess;
    const start = new Date();
    const grant = await staff.invite(f.admin.id, f.eventId, f.fan.email, "A", start);
    expect(grant.expiresAt.getTime() - start.getTime()).toBe(48 * 3600_000);
    await expect(staff.accept(f.fan.id, grant.id, grant.expiresAt)).rejects.toThrow(InvitationUnavailable);
    expect(await staff.mine(f.fan.id, grant.expiresAt)).toEqual([]);
    const next = await staff.invite(f.admin.id, f.eventId, f.fan.email, "A", grant.expiresAt);
    await staff.accept(f.fan.id, next.id, grant.expiresAt);
    expect(await staff.mine(f.fan.id, next.expiresAt)).toMatchObject([{ id: next.id, status: "ACTIVE" }]);
  });

  it("does not leave a pending account or expose mail diagnostics on failed or disabled delivery", async () => {
    const f = await fixture();
    const address = email();
    const failing: MailDelivery = { ...f.mail, async sendInvitation() { throw new Error("provider detail"); } };
    for (const mail of [undefined, failing]) {
      const { app } = createApp({ ...f.deps, mail });
      const response = await f.request(f.path + "/staff", f.organizer, { email: address, gateId: "A" }, app);
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "Email delivery is unavailable." });
    }
    expect(await handle.db.select({ id: identities.id }).from(identities).where(eq(identities.email, address))).toEqual([]);
    expect(await f.services.staffAccess.roster(f.eventId)).toEqual([]);
  });

  it("revokes assignments on account erasure and hides the old address from the roster", async () => {
    const f = await fixture();
    const id = await f.grant();
    await f.services.privacy.eraseIdentityGdpr({ identityId: f.fan.id });
    const [row] = await handle.db.select().from(staffAssignments).where(eq(staffAssignments.id, id));
    expect(row?.status).toBe("REVOKED");
    expect((await f.request("/api/staff/me", f.signedIn)).status).toBe(401);
    expect(await f.services.staffAccess.roster(f.eventId)).toEqual([]);
    const next = await f.services.ticketing.registerIdentity({
      email: f.fan.email, displayName: "New account", phoneNumber: "+120255501" + String(++sequence).padStart(2, "0")
    });
    expect(await f.services.staffAccess.mine(next.id)).toEqual([]);
  });
});
