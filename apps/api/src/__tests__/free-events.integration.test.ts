import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../app.js";
import { DefaultIdentityAdapter } from "../adapters/identity.js";
import { MockPaymentAdapter } from "../adapters/payment.js";
import type { DatabaseHandle } from "../db/client.js";
import {
  events, gateCheckins, identities, lotteryEntries, orders, ticketAuditEvents, tickets, ticketTiers, waitlistEntries
} from "../db/schema.js";
import { createLocalTestDatabase } from "./local-database.js";

let handle: DatabaseHandle;
let api: ReturnType<typeof createApp>;
let admin: string, staff: string, fan: string, other: string;
const adminId = randomUUID();
const payment = new MockPaymentAdapter({ disabled: true });
const charge = vi.spyOn(payment, "createPrimaryCharge");
const organizer = "/api/organizer/events";
const startsAt = new Date(Date.now() + 90 * 86400_000).toISOString();
const input = {
  name: "Practice match", venueName: "Test ground", city: "Test city",
  venueTimeZone: "Asia/Hong_Kong", startsAt, capacity: 3, allocationMode: "DIRECT"
};

async function login(role: string, id: string = randomUUID()) {
  await handle.db.insert(identities).values({
    id, email: id + "@example.invalid", displayName: "Fixture", phoneHash: randomUUID(),
    identityDedupHash: randomUUID(), verificationLevel: "EMAIL_ONLY", role
  });
  return (await api.services.auth.mintSession(id)).sessionToken;
}

beforeAll(async () => {
  handle = await createLocalTestDatabase();
  api = createApp({
    db: handle.db, defaultCurrency: "AUD", paymentAdapter: payment,
    identityAdapter: new DefaultIdentityAdapter(randomUUID())
  });
  admin = await login("ORGANIZER_ADMIN", adminId);
  staff = await login("GATE_STAFF");
  fan = await login("FAN");
  other = await login("FAN");
});

afterAll(async () => {
  // Other suites share this disposable PostgreSQL instance and exercise first organizer setup.
  if (handle) {
    await handle.db.update(identities).set({ role: "FAN" }).where(eq(identities.id, adminId));
    await handle.close();
  }
  expect(charge).not.toHaveBeenCalled();
  charge.mockRestore();
});

function request(path: string, token?: string, body?: unknown) {
  return api.app.request(path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", ...(token && { authorization: "Bearer " + token }) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}

async function makeEvent(mode: "DIRECT" | "LOTTERY" = "DIRECT", capacity = 3, publish = true) {
  const response = await request(organizer, admin, { ...input, allocationMode: mode, capacity });
  expect(response.status).toBe(201);
  const { event } = await response.json();
  const id = event.id as string;
  const tierId = event.tiers[0].id as string;
  const path = "/api/events/" + id;
  const publishDraft = () => request(organizer + "/" + id + "/publish", admin, {});
  if (publish) expect((await publishDraft()).status).toBe(200);
  const claim = (as = fan) => request(path + "/direct-claim", as, { tierId });
  const enter = (as = fan) => request(path + "/lottery/entries", as, { tierId, requestedQuantity: 1 });
  const draw = () => request(path + "/lottery/draw", admin, { publicBeacon: randomUUID() });
  const ledger = async () => ({
    orders: (await handle.db.select({ total: orders.totalChargedCents, provider: orders.paymentProvider })
      .from(orders).where(eq(orders.eventId, id))),
    tickets: (await handle.db.select({ id: tickets.id }).from(tickets).where(eq(tickets.eventId, id))).length,
    allocated: (await handle.db.select().from(ticketTiers).where(eq(ticketTiers.id, tierId)))[0]!.allocatedCount
  });
  return { id, path, tierId, event, claim, enter, draw, ledger, publishDraft };
}

const free = { total: 0, provider: "free" };
const emptyLedger = { orders: [], tickets: 0, allocated: 0 };
const lotteryClaim = (entry: string, token: string) => request("/api/lottery/" + entry + "/claim", token, {});
const erase = (as: string) => request("/api/privacy/gdpr-erase", as, {});
const deadline = (eventId: string) =>
  handle.db.update(events).set({ startsAt: new Date() }).where(eq(events.id, eventId));

describe("Guided free events", () => {
  it("validates organizer rights, future UTC time, venue zone, bounds and server-owned fields", async () => {
    for (const [actor, expected] of [[undefined, 401], [fan, 403], [staff, 403]] as const) {
      expect((await request(organizer, actor)).status).toBe(expected);
      expect((await request(organizer, actor, input)).status).toBe(expected);
      expect((await request(organizer + "/any/publish", actor, {})).status).toBe(expected);
    }
    for (const invalid of [
      { name: "   " }, { city: "X".repeat(101) }, { venueName: "A\nB" }, { venueTimeZone: "Unknown/Zone" },
      { venueTimeZone: "+08:00" }, { startsAt: "2030-01-01T13:00" }, { capacity: 0 }, { capacity: 10001 },
      { capacity: 1.5 }, { allocationMode: "MANUAL" }, { faceValueCents: 1 }, { publicationStatus: "PUBLISHED" }
    ]) {
      expect((await request(organizer, admin, { ...input, ...invalid })).status).toBe(400);
    }
    expect((await request(organizer, admin, { ...input, startsAt: new Date(0).toISOString() })).status).toBe(409);
  });

  it("recovers concurrent saves of an identical draft without exposing its retry key", async () => {
    const body = { ...input, requestId: randomUUID() };
    const saved = await Promise.all([request(organizer, admin, body), request(organizer, admin, body)]);
    expect(saved.map(r => r.status)).toEqual([201, 201]);
    const records = await Promise.all(saved.map(r => r.json()));
    expect(records[0].event.id === records[1].event.id).toBe(true);
    expect(JSON.stringify(records).includes(body.requestId)).toBe(false);
    expect((await request(organizer, admin, { ...body, capacity: 2 })).status).toBe(409);
    const rows = await handle.db.select({ action: ticketAuditEvents.action }).from(ticketAuditEvents)
      .where(eq(ticketAuditEvents.eventId, records[0].event.id));
    expect(rows).toEqual([{ action: "FREE_EVENT_DRAFT_CREATED" }]);
  });

  it("hides drafts from public and operational routes and publishes once under contention", async () => {
    const f = await makeEvent("DIRECT", 3, false);
    expect(f.event).toMatchObject({
      publicationStatus: "DRAFT", allocationMode: "DIRECT", venueTimeZone: input.venueTimeZone,
      startsAt, currency: "AUD", lotteryEntryCount: 0, tiers: [{ faceValueCents: 0, totalCapacity: 3 }],
      policyConfig: { transferMode: "DISABLED", identityVerificationLevel: "EMAIL_ONLY", maxTicketsPerIdentity: 1 }
    });
    expect(f.event).not.toHaveProperty("ed25519PrivateKeyHex");
    expect(f.event).not.toHaveProperty("lotterySecretSeedHex");
    const list = async (path: string, as?: string) =>
      (await (await request(path, as)).json()).events.find((e: { id: string }) => e.id === f.id);
    expect((await list(organizer, admin)).publicationStatus).toBe("DRAFT");
    expect(await list("/api/events")).toBeUndefined();
    for (const endpoint of ["lottery", "gate/bundle", "staff", "telemetry", "exchange"]) {
      expect((await request(f.path + "/" + endpoint, admin)).status).toBe(404);
    }
    expect((await request(f.path + "/staff", admin, {})).status).toBe(404);
    expect((await f.claim()).status).toBe(404);
    expect((await f.enter()).status).toBe(404);
    expect((await f.draw()).status).toBe(404);
    expect(await f.ledger()).toEqual(emptyLedger);
    const results = await Promise.all([f.publishDraft(), f.publishDraft()]);
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    expect(await list("/api/events")).toMatchObject({ publicationStatus: "PUBLISHED", tiers: [{ id: f.tierId }] });
    const audit = await handle.db.select({ actor: ticketAuditEvents.actorIdentityId }).from(ticketAuditEvents)
      .where(and(eq(ticketAuditEvents.eventId, f.id), eq(ticketAuditEvents.action, "FREE_EVENT_PUBLISHED")));
    expect(audit).toEqual([{ actor: adminId }]);
  });

  it("requires a fan, the assigned tier and the correct allocation path", async () => {
    const f = await makeEvent();
    const lottery = await makeEvent("LOTTERY");
    expect((await request(f.path + "/direct-claim", undefined, { tierId: f.tierId })).status).toBe(401);
    expect((await f.claim(admin)).status).toBe(403);
    expect((await f.claim(staff)).status).toBe(403);
    expect((await f.enter()).status).toBe(409);
    expect((await f.draw()).status).toBe(409);
    expect((await lottery.claim()).status).toBe(409);
    for (const data of [{ tierId: lottery.tierId }, { tierId: f.tierId, quantity: 2 }, { tierId: f.tierId, identityId: adminId }]) {
      expect((await request(f.path + "/direct-claim", fan, data)).status).toBe(400);
    }
    await handle.db.update(ticketTiers).set({ faceValueCents: 5 }).where(eq(ticketTiers.id, f.tierId));
    expect((await f.claim()).status).toBe(409);
    expect(await f.ledger()).toEqual(emptyLedger);
  });

  it("prevents duplicate claims before and after admission and allows only the owner to reveal the pass", async () => {
    const f = await makeEvent();
    const responses = await Promise.all([f.claim(), f.claim()]);
    expect(responses.map(r => r.status).sort()).toEqual([201, 409]);
    const { tickets: issued } = await responses.find(r => r.ok)!.json();
    const ticketId = issued[0].id as string;
    expect((await request("/api/exchange/listings", fan, { ticketId })).ok).toBe(false);
    expect((await request("/api/transfers", fan, { ticketId, toEmail: randomUUID() + "@example.invalid" })).ok).toBe(false);
    expect((await request(f.path + "/waitlist", other, { tierId: f.tierId, autoBuy: false })).ok).toBe(false);
    const pass = "/api/tickets/" + ticketId + "/fairpass";
    expect((await request(pass, other, {})).ok).toBe(false);
    const live = await request(pass, fan, {});
    expect(live.status).toBe(200);
    const { token, delayedRevealBypassed } = await live.json();
    expect(delayedRevealBypassed).toBe(false);
    const scan = (as = admin) => request(f.path + "/gate/checkin", as, { gateId: "NORTH", token });
    expect((await scan(staff)).status).toBe(403);
    expect((await Promise.all([scan(), scan()])).map(r => r.status).sort()).toEqual([200, 409]);
    expect((await f.claim()).status).toBe(409);
    expect((await request(pass, fan, {})).ok).toBe(false);
    expect(await f.ledger()).toEqual({ orders: [free], tickets: 1, allocated: 1 });
    expect(await handle.db.select({ id: gateCheckins.id }).from(gateCheckins).where(eq(gateCheckins.eventId, f.id))).toHaveLength(1);
  });

  it("keeps legacy events published without allowing direct claims on free or paid tiers", async () => {
    const created = await request("/api/events", admin, {
      name: input.name, venueName: input.venueName, city: input.city, startsAt, slug: randomUUID(),
      policyConfig: { identityVerificationLevel: "EMAIL_ONLY" },
      tiers: [{ name: "A", faceValueCents: 0, totalCapacity: 1 }, { name: "B", faceValueCents: 100, totalCapacity: 1 }]
    });
    expect(created.status).toBe(201);
    const { event, tiers } = await created.json();
    expect(event).toMatchObject({ publicationStatus: "PUBLISHED", venueTimeZone: null, allocationMode: "LOTTERY" });
    for (const tier of tiers) {
      expect((await request("/api/events/" + event.id + "/direct-claim", fan, { tierId: tier.id })).status).toBe(409);
    }
    expect((await request(organizer + "/" + event.id + "/publish", admin, {})).status).toBe(409);
    expect(await handle.db.select({ id: orders.id }).from(orders).where(eq(orders.eventId, event.id))).toHaveLength(0);
  });

  it("serializes two fans competing for the last ticket", async () => {
    const f = await makeEvent("DIRECT", 1);
    const responses = await Promise.all([f.claim(), f.claim(other)]);
    expect(responses.map(r => r.status).sort()).toEqual([201, 409]);
    expect(await f.ledger()).toEqual({ orders: [free], tickets: 1, allocated: 1 });
  });

  it("allocates only winners, discloses no fan IDs and closes the lottery without an exchange waitlist", async () => {
    const f = await makeEvent("LOTTERY", 1);
    expect((await f.draw()).status).toBe(409);
    const first = (await (await f.enter()).json()).entry;
    const second = (await (await f.enter(other)).json()).entry;
    expect((await f.enter()).ok).toBe(false);
    expect((await request(f.path + "/lottery/draw", fan, { publicBeacon: randomUUID() })).status).toBe(403);
    const draws = await Promise.all([f.draw(), f.draw()]);
    expect(draws.filter(r => r.ok)).toHaveLength(1);
    const { tierProofs } = await draws.find(r => r.ok)!.json();
    expect(JSON.stringify(tierProofs).includes("identityId")).toBe(false);
    expect((await f.enter()).ok).toBe(false);
    const aWon = tierProofs[0].proof.winners[0].entryId === first.id;
    const [winner, loser] = aWon ? [fan, other] : [other, fan];
    const win = aWon ? first : second;
    const lost = aWon ? second : first;
    expect(await (await request(f.path + "/lottery", loser)).json())
      .toMatchObject({ entries: [{ id: lost.id, status: "NOT_SELECTED" }] });
    expect((await lotteryClaim(win.id, loser)).ok).toBe(false);
    expect((await lotteryClaim(lost.id, loser)).ok).toBe(false);
    const claims = await Promise.all([lotteryClaim(win.id, winner), lotteryClaim(win.id, winner)]);
    expect(claims.filter(r => r.ok)).toHaveLength(1);
    expect(await f.ledger()).toEqual({ orders: [free], tickets: 1, allocated: 1 });
    expect(await handle.db.select({ id: waitlistEntries.id }).from(waitlistEntries)
      .where(eq(waitlistEntries.eventId, f.id))).toHaveLength(0);
  });

  it("withdraws an erased account before drawing and skips suspended entrants", async () => {
    const f = await makeEvent("LOTTERY", 1);
    const departing = await login("FAN");
    const suspendedId = randomUUID();
    const suspended = await login("FAN", suspendedId);
    expect((await f.enter(departing)).status).toBe(201);
    expect((await erase(departing)).status).toBe(200);
    expect((await request("/api/wallet", departing)).status).toBe(401);
    const catalog = await (await request("/api/events")).json();
    expect(catalog.events.find((e: { id: string }) => e.id === f.id).lotteryEntryCount).toBe(0);
    expect((await f.enter(suspended)).status).toBe(201);
    await handle.db.update(identities).set({ isBanned: true }).where(eq(identities.id, suspendedId));
    expect((await f.draw()).status).toBe(409);
    expect(await f.ledger()).toEqual(emptyLedger);
    const { entry } = await (await f.enter()).json();
    const { tierProofs } = await (await f.draw()).json();
    expect(tierProofs[0].proof.winners).toMatchObject([{ entryId: entry.id }]);
    expect(tierProofs[0].proof.waitlistOrder).toHaveLength(0);
    expect((await lotteryClaim(entry.id, fan)).status).toBe(201);
  });

  it("serializes registration with erasure without leaving a pending entry", async () => {
    const f = await makeEvent("LOTTERY", 1);
    const departing = await login("FAN");
    const [registration, removal] = await Promise.all([f.enter(departing), erase(departing)]);
    expect([201, 400, 401]).toContain(registration.status);
    expect(removal.status).toBe(200);
    const rows = await handle.db.select({ status: lotteryEntries.status }).from(lotteryEntries)
      .where(eq(lotteryEntries.eventId, f.id));
    expect(rows).toEqual(registration.ok ? [{ status: "WITHDRAWN" }] : []);
    expect((await f.draw()).status).toBe(409);
    expect(await f.ledger()).toEqual(emptyLedger);
  });

  it("either withdraws before the draw or preserves the winning account through the claim", async () => {
    const f = await makeEvent("LOTTERY", 1);
    const entrant = await login("FAN");
    const { entry } = await (await f.enter(entrant)).json();
    const [draw, removal] = await Promise.all([f.draw(), erase(entrant)]);
    if (removal.ok) {
      expect(draw.status).toBe(409);
      expect(await f.ledger()).toEqual(emptyLedger);
    } else {
      expect(removal.status).toBe(400);
      expect(draw.status).toBe(200);
      expect((await lotteryClaim(entry.id, entrant)).status).toBe(201);
    }
  });

  it("defers erasure for a claimable win or active ticket and releases an expired win", async () => {
    const f = await makeEvent("LOTTERY", 2);
    const first = await login("FAN");
    const second = await login("FAN");
    const { entry } = await (await f.enter(first)).json();
    expect((await f.enter(second)).status).toBe(201);
    expect((await f.draw()).status).toBe(200);
    expect((await erase(second)).status).toBe(400);
    const [claim, removal] = await Promise.all([lotteryClaim(entry.id, first), erase(first)]);
    expect(claim.status).toBe(201);
    expect(removal.status).toBe(400);
    await deadline(f.id);
    expect((await erase(first)).status).toBe(400);
    expect((await erase(second)).status).toBe(200);
    expect(await f.ledger()).toEqual({ orders: [free], tickets: 1, allocated: 2 });
  });

  it("closes publication, direct claims, registration, drawing and winner claims at the venue start", async () => {
    const pending = await makeEvent("DIRECT", 1, false);
    await deadline(pending.id);
    expect((await pending.publishDraft()).status).toBe(409);
    const direct = await makeEvent();
    await deadline(direct.id);
    expect((await direct.claim()).status).toBe(409);
    const open = await makeEvent("LOTTERY");
    expect((await open.enter()).ok).toBe(true);
    await deadline(open.id);
    expect((await open.enter(other)).status).toBe(409);
    expect((await open.draw()).status).toBe(409);
    const drawn = await makeEvent("LOTTERY");
    const { entry } = await (await drawn.enter()).json();
    expect((await drawn.draw()).ok).toBe(true);
    await deadline(drawn.id);
    expect((await lotteryClaim(entry.id, fan)).status).toBe(409);
    expect((await drawn.ledger()).tickets).toBe(0);
  });

  it("rolls back direct order, ticket and capacity together if the issuance audit fails", async () => {
    const f = await makeEvent("DIRECT", 1);
    await handle.db.execute(sql`ALTER TABLE ticket_audit_events ADD CONSTRAINT test_free_failure CHECK (action <> 'TICKET_ISSUED_PRIMARY') NOT VALID`);
    try {
      expect((await f.claim()).ok).toBe(false);
      expect(await f.ledger()).toEqual(emptyLedger);
    } finally {
      await handle.db.execute(sql`ALTER TABLE ticket_audit_events DROP CONSTRAINT test_free_failure`);
    }
    expect((await f.claim()).status).toBe(201);
  });
});
