// Fixtures for the operator-loss rehearsal's disposable databases only.
import assert from "node:assert/strict";
import { createHash, randomInt, randomUUID } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519";
import { hashIdentityForGate, verifyFairPassOffline } from "@ihatestubhub/core";

const gateId = "WEST";
const verify = "/api/auth/otp/verify";

// Simulate a private inbox by inserting a one-time challenge, not a session.
// Let the deployed API verify it, enroll the fan and issue all session tokens.
async function challenge(site, role) {
  const challengeId = randomUUID();
  const code = String(randomInt(100000, 1000000));
  const digest = createHash("sha256").update(code).digest("hex");
  const fields = role
    ? `SELECT id, NULL, 'OTP', access_revision FROM identities WHERE role = '${role}'`
    : "SELECT NULL::text, 'guest@example.invalid', 'FAN_SIGNUP', 0";
  await site.sql(`INSERT INTO auth_challenges
      (id, code_hash, expires_at, identity_id, signup_email, kind, access_revision)
    SELECT '${challengeId}', '${digest}', now() + interval '10 minutes', account.*
    FROM (${fields}) account`);
  return { challengeId, code };
}

async function signIn(site, role) {
  const { sessionToken, identity } = await site.call(verify, { body: await challenge(site, role) });
  assert.ok(sessionToken && identity.role === (role ?? "FAN"));
  return { token: sessionToken, id: identity.id };
}

async function report(site, fixture, staff, pending) {
  await site.call(fixture.assignment + "/report", {
    token: staff.token, body: { deviceId: fixture.deviceId, pending, conflicts: [] }
  });
}

// Check the same facts before backup, after restore and after replay. Compare
// against the original key and receipt, independently of the restored API.
async function reconcile(site, f, { admin, fan, staff }, pending) {
  const expected = 2 - pending;
  const { events } = await site.call("/api/events");
  const tiers = events.find(event => event.id === f.eventId)?.tiers;
  assert.ok(tiers?.length === 1 && tiers[0].id === f.purchase.tierId);
  assert.ok(tiers[0].allocatedCount === 2 && tiers[0].totalCapacity === 2 && tiers[0].heldCount === 0);
  const finance = await site.call("/api/organizer/finance", { token: admin.token });
  const summary = finance.events.find(event => event.id === f.eventId);
  assert.ok(summary?.paidOrders === 1 && summary.charged === 0);
  const wallet = await site.call("/api/wallet", { token: fan.token });
  assert.equal(wallet.tickets.length, 2);
  for (const [i, id] of f.tickets.entries()) {
    const ticket = wallet.tickets.find(row => row.id === id);
    assert.ok(ticket?.ownerIdentityId === f.fan.id && ticket.orderId === f.orderId);
    assert.ok(ticket.eventId === f.eventId && ticket.tierId === f.purchase.tierId);
    assert.equal(ticket.status, i < expected ? "CHECKED_IN" : "ACTIVE");
  }
  const team = await site.call("/api/organizer/staff", { token: admin.token });
  const device = team.reports.find(row => row.assignmentId === f.assignmentId && row.deviceId === f.deviceId);
  assert.ok(device?.pending === pending && !device.conflicts.length && !device.retiredAt);
  const bundle = await site.call(f.path + "/gate/bundle", { token: staff.token });
  assert.ok(bundle.eventPublicKeyHex === f.key && bundle.eventId === f.eventId);
  assert.equal(bundle.checkedInTicketIds.length, expected);
  const rows = JSON.parse(await site.sql(`SELECT json_agg(r) FROM (
    SELECT ticket_id, event_id, operator_id, gate_id, owner_hash, receipt_signature_hex,
           floor(extract(epoch FROM checked_in_at)) AS scanned, offline_scan_id
    FROM gate_checkins
  ) r`));
  assert.equal(rows.length, expected);
  for (const ticketId of f.tickets.slice(0, expected)) {
    const row = rows.find(item => item.ticket_id === ticketId);
    assert.ok(row?.event_id === f.eventId && row.operator_id === f.staff.id && row.gate_id === gateId);
    assert.ok(bundle.checkedInTicketIds.includes(ticketId));
    const ownerHash = hashIdentityForGate(f.fan.id, f.eventId);
    assert.ok(row.owner_hash === ownerHash);
    if (ticketId === f.tickets[0]) {
      assert.ok(row.offline_scan_id === null && row.receipt_signature_hex === f.signature);
    } else {
      assert.ok(row.offline_scan_id === f.scan.scanId && row.scanned === f.scan.scannedAtUnixSec);
    }
    const signed = { ticketId, eventId: f.eventId, gateId, checkedInAtUnixSec: row.scanned, ownerHash };
    assert.ok(ed25519.verify(row.receipt_signature_hex, Buffer.from(JSON.stringify(signed)), f.key));
  }
}

export async function seedTickets(site) {
  const admin = await signIn(site, "ORGANIZER_ADMIN");
  const fan = await signIn(site);
  const { event, tiers } = await site.call("/api/events", {
    token: admin.token, expected: 201, body: {
      name: site.id + " recovery", slug: "recovery", city: "London", venueName: "Test hall",
      startsAt: new Date(Date.now() + 3600000).toISOString(), allocation: "DIRECT",
      policyConfig: { identityVerificationLevel: "EMAIL_ONLY" },
      tiers: [{ name: "General", faceValueCents: 0, totalCapacity: 2 }]
    }
  });
  const eventId = event.id;
  const path = "/api/events/" + eventId;
  const purchase = { tierId: tiers[0].id, currency: event.currency, amountCents: 0, quantity: 2, requestId: randomUUID() };
  const order = await site.call(path + "/purchase", { token: fan.token, body: purchase });
  assert.ok(order.status === "PAID" && order.orderId);
  const wallet = await site.call("/api/wallet", { token: fan.token });
  const tickets = wallet.tickets.map(ticket => ticket.id);
  const { id: assignmentId } = await site.call("/api/organizer/staff", {
    token: admin.token, expected: 201, body: { email: "reader@example.invalid", eventId, gateId }
  });
  const staff = await signIn(site, "GATE_STAFF");
  const assignment = "/api/staff/assignments/" + assignmentId;
  await site.call(assignment + "/accept", { token: staff.token, body: {} });
  const pass = id => site.call("/api/tickets/" + id + "/fairpass", { token: fan.token, body: {} });
  const first = await pass(tickets[0]);
  const entry = await site.call(path + "/gate/checkin", { token: staff.token, body: { gateId, token: first.token } });
  assert.ok(entry.admitted && entry.ticketId === tickets[0]);

  // The disconnected device holds this scan. Only the queue count reaches the backup.
  const bundle = await site.call(path + "/gate/bundle", { token: staff.token });
  const { token } = await pass(tickets[1]);
  const scan = { gateId, token, scanId: randomUUID(), scannedAtUnixSec: Math.floor(Date.now() / 1000) };
  const checked = verifyFairPassOffline(token, {
    expectedEventId: eventId, eventPublicKeyHex: bundle.eventPublicKeyHex,
    revocationList: bundle.revocationList, nowUnixSec: scan.scannedAtUnixSec
  });
  assert.ok(checked.valid && checked.payload.tid === tickets[1]);
  const fixture = {
    admin, fan, staff, tickets, path, eventId, purchase, orderId: order.orderId, scan, assignmentId, assignment,
    deviceId: randomUUID(), key: bundle.eventPublicKeyHex, signature: entry.receipt.signatureHex,
    unused: await challenge(site, "FAN")
  };
  await report(site, fixture, staff, 1);
  await reconcile(site, fixture, fixture, 1);
  return fixture;
}

export async function verifyTickets(site, f) {
  for (const { token } of [f.admin, f.fan, f.staff]) await site.call("/api/auth/me", { token, expected: 401 });
  await site.call(verify, { body: f.unused, expected: 400 });
  const admin = await signIn(site, "ORGANIZER_ADMIN");
  const fan = await signIn(site, "FAN");
  const staff = await signIn(site, "GATE_STAFF");
  assert.ok(admin.id === f.admin.id && fan.id === f.fan.id && staff.id === f.staff.id);
  await reconcile(site, f, { admin, fan, staff }, 1);
  const retry = await site.call(f.path + "/purchase", { token: fan.token, body: f.purchase });
  assert.ok(retry.orderId === f.orderId && retry.status === "PAID");
  // Simulate a lost acknowledgement. Retry the same recorded scan, even if the QR has since expired.
  for (let attempt = 0; attempt < 2; attempt++) {
    const sync = await site.call(f.path + "/gate/sync-batch", { token: staff.token, body: { scans: [f.scan] } });
    assert.equal(sync.syncedCount, 1);
    assert.equal(sync.rejectedCount + sync.conflictCount, 0);
    assert.ok(sync.results[0].ticketId === f.tickets[1] && sync.results[0].status === "SYNCED");
  }
  await report(site, f, staff, 0);
  await reconcile(site, f, { admin, fan, staff }, 0);
  return { orders: 1, tickets: 2, restoredAdmissions: 1, synced: 1, signedAdmissions: 2, pending: 0 };
}
