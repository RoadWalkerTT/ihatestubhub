import { PGlite } from "@electric-sql/pglite";
import { ed25519 } from "@noble/curves/ed25519";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";
import { generateEventKeyPair, hashIdentityForGate, issueFairPassToken, POLICY_PRESETS } from "@ihatestubhub/core";
import { SCHEMA_DDL } from "../db/migrations.js";
import * as schema from "../db/schema.js";
import { GateService } from "../services/gate.service.js";

const { events, identities, orders, ticketTiers, tickets, gateAssignments, gateCheckins, ticketAuditEvents } = schema;
const client = new PGlite();
const queries: string[] = [];
const db = drizzle(client, { schema, logger: { logQuery: query => queries.push(query) } });
const gate = new GateService(db);
const keys = generateEventKeyPair();
const eventId = "event";
const now = new Date("2030-01-01T12:00:00Z");
const scannedAtUnixSec = now.getTime() / 1000;
const scope = { eventId, staffId: "staff", scoped: true };

function scan(ticketId: string, gateId = "north", owner = "fan", credentialVersion = 1) {
  const { token } = issueFairPassToken({
    eventId, ticketId, credentialVersion, ownerHash: hashIdentityForGate(owner, eventId),
    nowUnixSec: scannedAtUnixSec, ttlSeconds: 60
  }, keys.privateKeyHex);
  return { ...scope, now, gateId, token };
}

beforeAll(async () => {
  await client.exec(SCHEMA_DDL);
  await db.insert(identities).values(["staff", "fan"].map(id => ({
    id, email: id + "@example.invalid", displayName: id, role: id === "staff" ? "GATE_STAFF" : "FAN",
    phoneHash: id, identityDedupHash: id, verificationLevel: "EMAIL_ONLY"
  })));
  await db.insert(events).values({
    id: eventId, slug: eventId, name: eventId, city: "Test", venueName: "Test", startsAt: now,
    policyConfig: POLICY_PRESETS.STRICT_FACE_VALUE, ed25519PrivateKeyHex: keys.privateKeyHex,
    ed25519PublicKeyHex: keys.publicKeyHex, lotteryCommitmentHash: eventId, lotterySecretSeedHex: eventId
  });
  await db.insert(ticketTiers).values({ id: "tier", eventId, name: "Test", faceValueCents: 0, totalCapacity: 5 });
  await db.insert(orders).values({
    id: "order", eventId, identityId: "fan", orderType: "PRIMARY", subtotalCents: 0, totalChargedCents: 0,
    paymentProvider: "mock", paymentIntentId: "free"
  });
  await db.insert(tickets).values(["online", "offline", "held", "failure"].map(id => ({
    id, eventId, tierId: "tier", orderId: "order", seatLabel: id, faceValueCents: 0, ownerIdentityId: "fan"
  })));
  await db.insert(tickets).values({
    id: "expired", eventId, tierId: "tier", orderId: "order", seatLabel: "expired",
    faceValueCents: 0, ownerIdentityId: "fan", status: "EXPIRED"
  });
  await db.insert(gateAssignments).values(["north", "south", "revoked", "pending"].map(gateId => ({
    id: gateId, gateId, eventId, staffId: "staff", invitedBy: "admin", expiresAt: now,
    acceptedAt: gateId === "pending" ? null : now, revokedAt: gateId === "revoked" ? now : null
  })));
  await client.exec("ALTER TABLE ticket_audit_events ADD CONSTRAINT fail_audit CHECK (ticket_id <> 'failure')");
});

afterAll(async () => { await client.close(); });

async function records(id: string) {
  const [ticket] = await db.select().from(tickets).where(eq(tickets.id, id));
  const receipts = await db.select().from(gateCheckins).where(eq(gateCheckins.ticketId, id));
  const audit = await db.select().from(ticketAuditEvents).where(eq(ticketAuditEvents.ticketId, id));
  return { status: ticket?.status, receipts, audit };
}

it("rejects a current code for an expired ticket and a stale code for an active ticket without admitting either", async () => {
  expect(await gate.checkInAtGate(scan("expired"))).toMatchObject({ admitted: false, reasonCode: "TICKET_REVOKED" });
  expect(await records("expired")).toEqual({ status: "EXPIRED", receipts: [], audit: [] });
  const afterGrace = new Date(now.getTime() + 76000);
  expect(await gate.checkInAtGate({ ...scan("held"), now: afterGrace })).toMatchObject({
    admitted: false, reasonCode: "TOKEN_EXPIRED"
  });
  expect(await records("held")).toEqual({ status: "ACTIVE", receipts: [], audit: [] });
});

it("reads the event, locks the assigned ticket and persists a signed admission in three queries", async () => {
  const request = scan("online");
  queries.length = 0;
  const result = await gate.checkInAtGate(request);
  const statements = queries.filter(query => /^(select|with|update|insert)\b/i.test(query.trim()));
  expect(statements).toHaveLength(3);
  // The ticket lookup includes a multiline check for used parent tickets.
  expect(statements[1]).toMatch(/for share.*left join lateral.*gate_checkins.*for update/is);
  expect(result).toMatchObject({ admitted: true, ticketId: "online", seatLabel: "online" });
  if (!result.admitted) throw new Error("Missing receipt");
  const { signatureHex, ...payload } = result.receipt;
  expect(ed25519.verify(signatureHex, new TextEncoder().encode(JSON.stringify(payload)), keys.publicKeyHex)).toBe(true);
  expect(await gate.checkInAtGate({ ...request, gateId: "south" })).toMatchObject({
    admitted: false, reasonCode: "DUPLICATE_SCAN"
  });
  expect(await records("online")).toMatchObject({
    status: "CHECKED_IN",
    receipts: [{ gateId: "north", operatorId: "staff", checkedInAt: now, receiptSignatureHex: signatureHex }],
    audit: [{ actorIdentityId: "staff", action: "GATE_CHECKED_IN", metadata: { receiptSignatureHex: signatureHex } }]
  });
});

it("distinguishes a missing ticket from a missing grant and rechecks owner and version", async () => {
  for (const lane of ["pending", "revoked", "wrong"]) {
    await expect(gate.checkInAtGate(scan("held", lane))).rejects.toThrow(/assignment/);
  }
  expect(await gate.checkInAtGate(scan("missing"))).toMatchObject({ admitted: false, reasonCode: "TICKET_REVOKED" });
  for (const request of [scan("held", "north", "other"), scan("held", "north", "fan", 2)]) {
    expect(await gate.checkInAtGate(request)).toMatchObject({
      admitted: false, reasonCode: "CREDENTIAL_VERSION_SUPERSEDED"
    });
  }
  expect(await records("held")).toEqual({ status: "ACTIVE", receipts: [], audit: [] });
});

it("acknowledges only the original offline queue item without another receipt", async () => {
  const { token, gateId } = scan("offline");
  const sync = (scanId: string) => gate.syncOfflineCheckInBatch({
    ...scope, scans: [{ gateId, token, scanId, scannedAtUnixSec }]
  });
  expect((await sync("one")).syncedCount).toBe(1);
  expect((await sync("one")).syncedCount).toBe(1);
  expect((await sync("two")).conflictCount).toBe(1);
  const { receipts, audit } = await records("offline");
  expect(receipts).toMatchObject([{ offlineScanId: "one" }]);
  expect(audit.map(row => row.action).sort()).toEqual(["GATE_OFFLINE_BATCH_SYNCED", "OFFLINE_GATE_CROSS_CONFLICT"]);
});

it("rolls back the ticket and receipt if the audit cannot be stored", async () => {
  await expect(gate.checkInAtGate(scan("failure"))).rejects.toMatchObject({ cause: { constraint: "fail_audit" } });
  expect(await records("failure")).toEqual({ status: "ACTIVE", receipts: [], audit: [] });
});
