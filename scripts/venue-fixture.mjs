// Local venue rehearsal only. The gateway keeps both bearer tokens server-side
// and displays FairPass values as QR images on the operator's screen.
import { randomUUID } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519";
import { eq } from "drizzle-orm";
import { hashIdentityForGate } from "@ihatestubhub/core";
import { createApp } from "../apps/api/dist/app.js";
import { DefaultIdentityAdapter } from "../apps/api/dist/adapters/identity.js";
import { MockPaymentAdapter } from "../apps/api/dist/adapters/payment.js";
import { createDatabase } from "../apps/api/dist/db/client.js";
import { gateCheckins, gateReports, orders, ticketAuditEvents, tickets } from "../apps/api/dist/db/schema.js";
import { provisionOperator } from "../apps/api/dist/services/staff.service.js";

const price = 100;
const address = () => randomUUID() + "@example.invalid";
const check = ok => {
  if (!ok) throw new Error("Unexpected venue rehearsal state.");
};

function verifyReceipt(row, ticket, key, staff, audit) {
  const { ticketId, eventId, gateId, ownerHash, receiptSignatureHex } = row;
  const checkedInAtUnixSec = Math.floor(row.checkedInAt.getTime() / 1000);
  const body = JSON.stringify({ ticketId, eventId, gateId, checkedInAtUnixSec, ownerHash });
  check(ticketId === ticket.id && eventId === ticket.eventId && staff.has(gateId) &&
    staff.get(gateId) === row.operatorId && ownerHash === hashIdentityForGate(ticket.ownerIdentityId, eventId) &&
    ed25519.verify(receiptSignatureHex, Buffer.from(body), key));
  check(audit.ticketId === ticketId && audit.actorIdentityId === row.operatorId &&
    audit.metadata.gateId === gateId && audit.metadata.scannedAtUnixSec === checkedInAtUnixSec &&
    audit.metadata.receiptSignatureHex === receiptSignatureHex);
}

async function prepare(db, camera) {
  const payments = new MockPaymentAdapter({ sandbox: true });
  const pepper = randomUUID();
  // No environment overrides, real inbox, external identity service or preview
  // codes. Only challenges issued by signIn during setup can be delivered.
  let inbox;
  const { app } = createApp({
    db, demoSandboxMode: false, webhookSecret: randomUUID(),
    paymentAdapter: payments, identityAdapter: new DefaultIdentityAdapter(pepper),
    verification: { providers: {}, pepper },
    async deliverCode(email, code) {
      check(inbox?.email === email && !inbox.code);
      inbox.code = code;
    }
  });
  async function post(path, token, data = {}, status = 200) {
    const response = await app.request("/api/" + path, {
      method: "POST", body: JSON.stringify(data),
      headers: { "content-type": "application/json", ...(token && { authorization: "Bearer " + token }) }
    });
    check(response.status === status);
    return response.json();
  }
  async function signIn(email, role) {
    inbox = { email };
    try {
      const route = role === "FAN" ? "fan" : "otp";
      const challenge = await post("auth/" + route + "/request", null, { email }, 201);
      check(!challenge.devPreviewCode && inbox.code);
      const session = await post("auth/otp/verify", null, {
        challengeId: challenge.challengeId, code: inbox.code
      });
      check(session.identity.role === role && session.sessionToken);
      return { id: session.identity.id, token: session.sessionToken };
    } finally {
      inbox = undefined;
    }
  }

  const owner = await provisionOperator(db, address(), "ORGANIZER_ADMIN");
  const admin = await signIn(owner.email, owner.role);
  const fan = await signIn(address(), "FAN");
  const events = [], keys = [], lanes = [], staff = new Map();
  for (const name of ["Direct", "Lottery", "Offline"]) {
    const allocation = name === "Lottery" ? "LOTTERY" : "DIRECT";
    const { event, tiers: [tier] } = await post("events", admin.token, {
      name, slug: name.toLowerCase(), allocation, currency: "USD", city: "Test City", venueName: "Hall",
      startsAt: new Date(Date.now() + 3600000 + events.length * 60000).toISOString(),
      policyConfig: { identityVerificationLevel: "EMAIL_ONLY", credentialRevealHoursBeforeStart: 4,
        credentialTokenTtlSeconds: camera && name === "Direct" ? 30 : 300, maxTicketsPerIdentity: 1 },
      tiers: [{ name: "General", faceValueCents: price, totalCapacity: 1 }]
    }, 201);
    const path = "events/" + event.id;
    if (allocation === "DIRECT") {
      const result = await post(path + "/purchase", fan.token, {
        tierId: tier.id, quantity: 1, amountCents: price, currency: "USD", requestId: randomUUID()
      });
      check(result.status === "PAID");
    } else {
      const { entry } = await post(path + "/lottery/entries", fan.token, {
        tierId: tier.id, requestedQuantity: 1
      }, 201);
      await post(path + "/lottery/draw", admin.token, { publicBeacon: randomUUID() });
      await post("lottery/" + entry.id + "/claim", fan.token, {}, 201);
    }
    events.push({ id: event.id, name, allocation });
    keys.push(event.ed25519PublicKeyHex);
  }
  for (const gateId of ["A", "B"]) {
    const email = address(), assignments = [];
    for (const { id: eventId } of events) {
      const { id } = await post("organizer/staff", admin.token, { email, eventId, gateId }, 201);
      assignments.push({ id, eventId, gateId });
    }
    const { token, id } = await signIn(email, "GATE_STAFF");
    for (const grant of assignments)
      await post("staff/assignments/" + grant.id + "/accept", token);
    lanes.push({ gateId, token, assignments });
    staff.set(gateId, id);
  }
  const issued = await db.select().from(tickets);
  const ticketFor = index => {
    check(Number.isInteger(index) && events[index]);
    const ticket = issued.find(row => row.eventId === events[index].id);
    check(ticket && ticket.ownerIdentityId === fan.id);
    return ticket;
  };
  const displayed = new Map();
  async function issue(index) {
    const ticket = ticketFor(index);
    const result = await post("tickets/" + ticket.id + "/fairpass", fan.token);
    check(result.payload.tid === ticket.id && !result.delayedRevealBypassed);
    displayed.set(index, result.token);
    return { token: result.token, expires: result.payload.exp * 1000 };
  }

  async function pass(index) {
    const ticket = ticketFor(index);
    // The public API cannot issue a new pass after check-in. Keep the original
    // pixels reproducible for the duplicate test without extending their TTL.
    try {
      await issue(index);
    } catch {
      const [row] = await db.select({ status: tickets.status }).from(tickets).where(eq(tickets.id, ticket.id));
      check(row?.status === "CHECKED_IN" && displayed.has(index));
    }
    return displayed.get(index);
  }

  // Poll in one transaction so an admission cannot appear between reading
  // ticket status and its matching audit and receipt.
  async function snapshot() {
    const [paid, current, entries, reports, audit] = await db.transaction(async tx => {
      const rows = [];
      for (const table of [orders, tickets, gateCheckins, gateReports, ticketAuditEvents])
        rows.push(await tx.select().from(table));
      return rows;
    });
    check(paid.length === events.length && current.length === events.length &&
      payments.charges.size === events.length && new Set(paid.map(o => o.paymentIntentId)).size === events.length);
    return events.map(({ id }, index) => {
      const ticket = current.find(t => t.id === ticketFor(index).id);
      const order = paid.find(o => o.eventId === id);
      const charge = payments.charges.get(order?.paymentIntentId);
      check(ticket?.eventId === id && ticket.ownerIdentityId === fan.id && ticket.faceValueCents === price &&
        order?.id === ticket.orderId && order.identityId === fan.id && order.status === "PAID" &&
        order.orderType === "PRIMARY" && order.paymentProvider === payments.providerName &&
        order.totalChargedCents === price && charge?.amountCents === price && !charge.refundedCents);
      const receipt = entries.find(r => r.eventId === id);
      const trail = audit.filter(r => r.eventId === id);
      const checks = trail.filter(r => ["GATE_CHECKED_IN", "GATE_OFFLINE_BATCH_SYNCED"].includes(r.action));
      check(ticket.status === (receipt ? "CHECKED_IN" : "ACTIVE") && checks.length === Number(!!receipt));
      if (receipt) verifyReceipt(receipt, ticket, keys[index], staff, checks[0]);
      const grants = lanes.map(lane => lane.assignments[index]);
      const devices = reports.filter(r => grants.some(g => g.id === r.assignmentId));
      const summary = {
        orders: 1, tickets: 1, admitted: checks.length, receipts: Number(!!receipt),
        offline: Number(checks[0]?.action === "GATE_OFFLINE_BATCH_SYNCED"), lane: receipt?.gateId ?? null,
        pending: devices.reduce((n, r) => n + r.pending, 0),
        conflicts: devices.reduce((n, r) => n + r.conflicts.length, 0),
        reviewed: trail.filter(r => r.action === "GATE_CONFLICT_REVIEWED").length,
        reports: devices.length, retired: devices.filter(r => r.retiredAt).length
      };
      return { summary, grants, devices, trail };
    });
  }

  async function review(index) {
    const ticket = ticketFor(index);
    const { summary, grants, devices, trail } = (await snapshot())[index];
    const pending = devices.filter(r => !r.reviewed && r.conflicts.length);
    // Staff reports are untrusted. Confirm each duplicate against the signed
    // admission and server-recorded failed attempt before acknowledging it.
    for (const report of pending) {
      const { gateId } = grants.find(g => g.id === report.assignmentId);
      const [item] = report.conflicts;
      check(summary.admitted && report.conflicts.length === 1 && item.reason === "DUPLICATE_SCAN" &&
        item.ticketId === ticket.id && trail.some(row => row.action === "OFFLINE_GATE_CROSS_CONFLICT" &&
          row.actorIdentityId === staff.get(gateId) && row.ticketId === ticket.id &&
          row.metadata.gateId === gateId && row.metadata.scannedAtUnixSec === item.scannedAtUnixSec));
    }
    for (const { id, revision } of pending)
      check((await post("organizer/reports/" + id + "/review", admin.token, { revision })).reviewed);
    return pending.length;
  }

  // Use one snapshot for both lanes. A heartbeat can change the revision
  // between display and review, so the API must also check the exact report.
  async function pairState(acknowledge = false) {
    const index = 2;
    const ticket = ticketFor(index);
    const { summary, grants, devices, trail } = (await snapshot())[index];
    const reviews = trail.filter(row => row.action === "GATE_CONFLICT_REVIEWED");
    const retirements = trail.filter(row => row.action === "SCANNER_RETIRED");
    const states = grants.map(grant => {
      const rows = devices.filter(device => device.assignmentId === grant.id);
      return {
        gateId: grant.gateId,
        reports: rows.length,
        pending: rows.reduce((n, row) => n + row.pending, 0),
        conflicts: rows.reduce((n, row) => n + row.conflicts.length, 0),
        reviewed: reviews.filter(row => row.metadata.assignmentId === grant.id).length,
        retired: rows.filter(row => row.retiredAt).length
      };
    });
    const distinct = states.every(row => row.reports === 1) && new Set(devices.map(d => d.deviceId)).size === 2;
    const admitted = distinct && summary.admitted === 1 && summary.receipts === 1 && summary.offline === 1;
    const other = grants.find(g => g.gateId !== summary.lane);
    const report = devices.find(row => row.assignmentId === other.id);
    // A device cannot establish a duplicate by submitting a conflict report.
    // Match it to the *other* operator's server-recorded sync against this ticket.
    const failedSync = time => trail.some(row => row.action === "OFFLINE_GATE_CROSS_CONFLICT" &&
      row.actorIdentityId === staff.get(other.gateId) && row.ticketId === ticket.id &&
      row.metadata.gateId === other.gateId && row.metadata.scannedAtUnixSec === time);
    const item = report?.conflicts[0];
    const canReview = admitted && summary.pending === 1 && summary.conflicts === 1 && !summary.reviewed &&
      !report.reviewed && !report.retiredAt && report.pending === 1 && item?.reason === "DUPLICATE_SCAN" &&
      item.ticketId === ticket.id && failedSync(item.scannedAtUnixSec);
    if (acknowledge) {
      check(canReview);
      const result = await post("organizer/reports/" + report.id + "/review", admin.token, { revision: report.revision });
      check(result.reviewed);
      return 1;
    }
    const reviewed = reviews[0];
    const ready = admitted && summary.reviewed === 1 && !summary.pending && !summary.conflicts &&
      reviewed.actorIdentityId === admin.id && reviewed.ticketId === ticket.id &&
      reviewed.metadata.assignmentId === other.id && reviewed.metadata.gateId === other.gateId &&
      reviewed.metadata.deviceId === report.deviceId && reviewed.metadata.reason === "DUPLICATE_SCAN" &&
      failedSync(reviewed.metadata.scannedAtUnixSec) && retirements.length === 2 &&
      grants.every(grant => devices.some(device => device.assignmentId === grant.id && device.retiredAt &&
        retirements.some(row => row.actorIdentityId === staff.get(grant.gateId) &&
          row.metadata.assignmentId === grant.id && row.metadata.deviceId === device.deviceId)));
    return { ...summary, lanes: states, canReview, ready };
  }
  const summary = async () => (await snapshot()).map(row => row.summary);
  await summary();
  return { app, lanes, events, pass, summary, review, pairState: () => pairState(), reviewPair: () => pairState(true),
    ...(camera && { cameraPass: () => issue(0) }) };
}

export async function createVenueFixture({ camera = false } = {}) {
  const store = await createDatabase();
  try {
    const fixture = await prepare(store.db, camera);
    let closing;
    return { ...fixture, close: () => closing ??= store.close() };
  } catch {
    await store.close();
    throw new Error("Unable to prepare the local venue rehearsal.");
  }
}
