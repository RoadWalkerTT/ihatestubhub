import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519";
import { eq } from "drizzle-orm";
import { hashIdentityForGate, verifyFairPassOffline } from "@ihatestubhub/core";
import { gateCheckins, tickets } from "../../apps/api/dist/db/schema.js";
import { provisionOperator } from "../../apps/api/dist/services/staff.service.js";

// Each simulated scanner signs in as a different invited employee. Use the
// same lane labels on both hosts, with independent credentials.
export async function prepareGate(site, count, full = false, slug = "entry-" + randomUUID()) {
  const capacity = full ? 2 * count + 1 : count;
  const { event, tiers } = await site.services.ticketing.createEvent({
    name: site.id + " admission", slug, city: "London", venueName: site.id,
    startsAt: new Date(Date.now() + 3600000), allocation: "DIRECT", currency: "USD",
    policyConfig: { identityVerificationLevel: "EMAIL_ONLY" },
    tiers: [{ name: "General", faceValueCents: 0, totalCapacity: capacity }]
  });
  const eventId = event.id;
  const path = "/api/events/" + eventId;
  const lanes = await Promise.all(Array.from({ length: count }, async (_, i) => {
    const gateId = "WEST-" + i;
    const email = "scanner-" + i + "@example.invalid";
    const staff = await provisionOperator(site.db, email, "GATE_STAFF");
    const { id } = await site.call("/api/organizer/staff", {
      token: site.admin, body: { email, eventId, gateId }, expected: 201
    });
    const { sessionToken: token } = await site.services.auth.mintSession(staff.id);
    const assignment = "/api/staff/assignments/" + id;
    await site.call(assignment + "/accept", { token, body: {} });
    const fan = site.fans[i];
    const order = await site.services.direct.start({
      eventId, tierId: tiers[0].id, identityId: fan.id, quantity: full ? (i === 0 ? 3 : 2) : 1,
      requestId: randomUUID(), amountCents: 0, currency: "USD"
    });
    assert.equal(order.status, "PAID");
    const rows = await site.db.select().from(tickets).where(eq(tickets.orderId, order.orderId));
    const passes = await Promise.all(rows.map(async ({ id: ticketId }) =>
      site.call("/api/tickets/" + ticketId + "/fairpass", { token: fan.token, body: {} })
    ));
    return { gateId, token, passes, assignment, id, staffId: staff.id, deviceId: randomUUID() };
  }));
  const bundle = await site.call(path + "/gate/bundle", { token: lanes[0].token });
  assert.ok(bundle.eventId === eventId && !bundle.checkedInTicketIds.length);
  const admitted = new Map();
  async function scan(i, { expected = 200, metric = "gate.admit", pass = lanes[i].passes[0] } = {}) {
    const { gateId, token, staffId } = lanes[i];
    const result = await site.call(path + "/gate/checkin", {
      token, body: { gateId, token: pass.token }, expected, metric
    });
    if (expected === 503 || expected === 421) return result;
    if (result.admitted) {
      assert.ok(expected === 200 || Array.isArray(expected));
      assert.ok(result.ticketId === pass.payload.tid && !admitted.has(result.ticketId));
      admitted.set(result.ticketId, { gateId, staffId, signature: result.receipt.signatureHex });
    } else {
      assert.ok(expected === 409 || Array.isArray(expected));
      assert.ok(result.admitted === false && result.reasonCode === "DUPLICATE_SCAN");
    }
    return result;
  }
  async function reports(pending) {
    await Promise.all(lanes.map(({ assignment, token, deviceId }) =>
      site.call(assignment + "/report", { token, body: { deviceId, pending, conflicts: [] } })
    ));
    const { reports } = await site.call("/api/organizer/staff", { token: site.admin });
    for (const lane of lanes) {
      const report = reports.find((r) => r.assignmentId === lane.id && r.deviceId === lane.deviceId);
      assert.ok(report?.pending === pending && !report.conflicts.length);
    }
  }
  async function queue() {
    for (const lane of lanes) {
      const { token } = lane.passes[1];
      const scannedAtUnixSec = Math.floor(Date.now() / 1000);
      const verified = verifyFairPassOffline(token, {
        eventPublicKeyHex: bundle.eventPublicKeyHex, expectedEventId: eventId,
        revocationList: bundle.revocationList, nowUnixSec: scannedAtUnixSec
      });
      assert.ok(verified.valid);
      lane.item = { token, gateId: lane.gateId, scanId: randomUUID(), scannedAtUnixSec };
    }
    await reports(1);
  }
  async function sync(i, replay) {
    const { token, item, passes, staffId } = lanes[i];
    const summary = await site.call(path + "/gate/sync-batch", {
      token, body: { scans: [item] }, metric: replay ? "gate.replay" : "gate.sync"
    });
    assert.equal(summary.syncedCount, 1);
    assert.equal(summary.conflictCount + summary.rejectedCount, 0);
    const ticketId = passes[1].payload.tid;
    assert.ok(summary.results[0].status === "SYNCED" && summary.results[0].ticketId === ticketId);
    if (!replay) admitted.set(ticketId, { gateId: item.gateId, staffId, scanId: item.scanId });
    else delete lanes[i].item;
  }
  async function verify(expected = capacity) {
    assert.equal(admitted.size, expected);
    const records = await site.db.select().from(gateCheckins).where(eq(gateCheckins.eventId, eventId));
    const issued = await site.db.select().from(tickets).where(eq(tickets.eventId, eventId));
    const telemetry = await site.call(path + "/telemetry", { token: site.admin });
    assert.ok(telemetry.eventId === eventId);
    const { metrics } = telemetry;
    assert.equal(metrics.totalCheckedIn, expected);
    assert.equal(metrics.totalActiveOrCheckedInTickets, capacity);
    assert.equal(issued.length, capacity);
    assert.equal(records.length, expected);
    assert.equal(new Set(records.map((r) => r.ticketId)).size, expected);
    assert.equal(issued.filter((ticket) => ticket.status === "CHECKED_IN").length, expected);
    // Rebuild the signed receipt from durable rows, including offline entries.
    for (const row of records) {
      const { ticketId, gateId, ownerHash, receiptSignatureHex } = row;
      const ticket = issued.find((t) => t.id === ticketId);
      const entry = admitted.get(ticketId);
      assert.ok(ticket?.status === "CHECKED_IN" && entry?.staffId === row.operatorId && entry.gateId === gateId);
      assert.ok(ownerHash === hashIdentityForGate(ticket.ownerIdentityId, eventId));
      assert.ok((entry.scanId ?? null) === row.offlineScanId);
      if (!entry.scanId) assert.ok(entry.signature === receiptSignatureHex);
      const checkedInAtUnixSec = Math.floor(row.checkedInAt.getTime() / 1000);
      const body = JSON.stringify({ ticketId, eventId, gateId, checkedInAtUnixSec, ownerHash });
      assert.ok(ed25519.verify(receiptSignatureHex, Buffer.from(body), bundle.eventPublicKeyHex));
    }
    return records.length;
  }
  async function rejectForeign(other) {
    const { token, gateId, passes } = lanes[0];
    const check = path + "/gate/checkin";
    await site.call(check, { token, expected: 403, body: { gateId: "UNASSIGNED", token: passes[0].token } });
    await site.call(check, { token: other.token, expected: 401, body: { gateId, token: passes[0].token } });
    const wrong = await site.call(check, { token, expected: 409, body: { gateId, token: other.passes[0].token } });
    assert.equal(wrong.reasonCode, "EVENT_MISMATCH");
  }
  async function retire(i) {
    const { assignment, token, deviceId, gateId, passes } = lanes[i];
    const result = await site.call(assignment + "/retire", {
      token, body: { deviceId }, metric: "gate.retire", replica: i % 2
    });
    assert.ok(result.retired);
    await site.call(path + "/gate/checkin", {
      token, body: { gateId, token: passes[0].token }, expected: 403, replica: 1 - i % 2
    });
  }
  return { scan, verify, lanes, queue, sync, reports, rejectForeign, retire };
}

export async function gates(h, n) {
  const slug = "entry-" + randomUUID();
  const rounds = await Promise.all(h.sites.map((site) => prepareGate(site, n / 2, true, slug)));
  const bySite = new Map(h.sites.map((site, i) => [site, rounds[i]]));
  await Promise.all(rounds.map((r, i) => r.rejectForeign(rounds[1 - i].lanes[0])));
  await h.wave("gate.admit", n, (site, i) => bySite.get(site).scan(i));
  const repeats = await h.wave("gate.repeat", n, (site, i) =>
    bySite.get(site).scan(i, { expected: 409, metric: "gate.repeat" })
  );
  // Every lane at the same company sees the very same still-valid ticket.
  const race = await h.wave("gate.race", n, (site, i) => {
    const r = bySite.get(site);
    return r.scan(i, { expected: [200, 409], metric: "gate.race", pass: r.lanes[0].passes[2] });
  });
  const duplicates = [...repeats, ...race].filter((result) => result.reasonCode === "DUPLICATE_SCAN").length;
  assert.equal(duplicates, 2 * n - 2);
  await Promise.all(rounds.map((r) => r.queue()));
  await h.wave("gate.sync", n, (site, i) => bySite.get(site).sync(i, false));
  // Simulate lost acknowledgements: keep the original scan IDs until retry.
  await h.wave("gate.replay", n, (site, i) => bySite.get(site).sync(i, true));
  const pending = rounds.flatMap((r) => r.lanes).filter((lane) => lane.item).length;
  assert.equal(pending, 0);
  await Promise.all(rounds.map((r) => r.reports(0)));
  await h.wave("gate.retire", n, (site, i) => bySite.get(site).retire(i));
  const counts = await Promise.all(rounds.map((r) => r.verify()));
  return { admitted: counts[0] + counts[1], duplicates, offlineSynced: n, pending, retired: n };
}
