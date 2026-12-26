// Run after npm run build. Only the locally cached image and synthetic data are used.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client } from "pg";
import { POLICY_PRESETS } from "@ihatestubhub/core";
import { DefaultIdentityAdapter } from "../apps/api/dist/adapters/identity.js";
import { MockPaymentAdapter } from "../apps/api/dist/adapters/payment.js";
import { SCHEMA_DDL } from "../apps/api/dist/db/migrations.js";
import { ExchangeService } from "../apps/api/dist/services/exchange.service.js";
import { GateService } from "../apps/api/dist/services/gate.service.js";
import { TicketingService } from "../apps/api/dist/services/ticketing.service.js";

let stage = "local PostgreSQL startup";
const env = { ...process.env, POSTGRES_PASSWORD: randomBytes(32).toString("hex") };
const docker = (...args) => execFileSync("docker", args, {
  stdio: "pipe", env, encoding: "utf8", timeout: 30000
}).trim();

async function withDatabase(run) {
  const endpoint = (!env.DOCKER_CONTEXT && env.DOCKER_HOST) ||
    docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}");
  assert.ok(endpoint.startsWith("unix://"));
  delete env.DOCKER_CONTEXT;
  env.DOCKER_HOST = endpoint;
  const id = docker("run", "--detach", "--rm", "--pull=never", "--log-driver=none",
    "--tmpfs", "/var/lib/postgresql/data", "-p", "127.0.0.1::5432", "-e", "POSTGRES_PASSWORD", "postgres:17");
  const clients = [];
  const remove = () => docker("rm", "-f", id);
  const interrupt = () => {
    try { remove(); } catch { console.error("Check disposable database cleanup."); }
    process.exit(1);
  };
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  try {
    const address = docker("port", id, "5432/tcp");
    assert.match(address, /^127\.0\.0\.1:\d+$/);
    for (let retry = 0; ; retry++) {
      try {
        docker("exec", id, "pg_isready", "-h", "127.0.0.1", "-U", "postgres");
        break;
      } catch (error) {
        if (retry >= 60) throw error;
        await sleep(250);
      }
    }
    for (let i = 0; i < 3; i++) {
      const client = new Client({
        host: "127.0.0.1", port: Number(address.split(":")[1]), database: "postgres",
        user: "postgres", password: env.POSTGRES_PASSWORD, ssl: false,
        connectionTimeoutMillis: 5000, statement_timeout: 15000
      });
      clients.push(client);
      await client.connect();
    }
    assert.equal(new Set(clients.map(c => c.processID)).size, 3);
    await clients[0].query(SCHEMA_DDL);
    await run(...clients);
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
    await Promise.allSettled(clients.map(c => c.end()));
    try {
      remove();
      assert.equal(docker("ps", "-aq", "--filter", "id=" + id), "");
    } catch (error) {
      stage = "disposable database cleanup";
      throw error;
    }
  }
}

// Hold the seat while both service connections queue. Use observed blockers
// to establish ordering instead of relying on sleeps or request timing.
async function race(control, ticketId, first, second, skipLocked) {
  async function blockedBy(client, ...owners) {
    const deadline = Date.now() + 5000;
    do {
      const { rows: [row] } = await control.query("SELECT pg_blocking_pids($1) AS blockers", [client.processID]);
      if (owners.some(owner => row.blockers.includes(owner.processID))) return;
      await sleep(10);
    } while (Date.now() < deadline);
    assert.fail("Lock contention was not observed");
  }
  await control.query("BEGIN");
  let a, b;
  try {
    await control.query("SELECT id FROM tickets WHERE id = $1 FOR UPDATE", [ticketId]);
    a = Promise.allSettled([first.run()]);
    await blockedBy(first.client, control);
    b = Promise.allSettled([second.run()]);
    // Expiry must skip the transfer already locked by a claim.
    if (skipLocked) assert.deepEqual((await b)[0].value, { expiredTransferCount: 0, restoredTicketCount: 0 });
    else await blockedBy(second.client, first.client, control);
  } finally {
    await control.query("ROLLBACK");
  }
  return [(await a)[0], (await b)[0]];
}

const cases = [
  // Keep expiry drills first so no other pending invitations are due.
  ["expire", "claim", "ACTIVE"],
  ["claim", "expire", "TRANSFERRED_OUT"],
  ["claim", "claim", "TRANSFERRED_OUT"],
  ["gate", "transfer", "CHECKED_IN"],
  ["transfer", "gate", "TRANSFER_PENDING"],
  ["transfer", "transfer", "TRANSFER_PENDING"],
  ["list", "transfer", "LISTED_IN_POOL"],
  ["transfer", "list", "TRANSFER_PENDING"],
  ["list", "gate", "LISTED_IN_POOL"],
  ["gate", "list", "CHECKED_IN"],
  ["withdraw", "withdraw", "ACTIVE"],
  ["gate", "gate", "CHECKED_IN"],
  ["offline", "offline", "CHECKED_IN"],
  ["gate", "offline", "CHECKED_IN"],
  ["offline", "gate", "CHECKED_IN"]
];

async function verify(control, left, right) {
  const payments = new MockPaymentAdapter();
  const ticketing = new TicketingService(drizzle(control), payments, new DefaultIdentityAdapter(randomUUID()));
  const fan = n => ticketing.registerIdentity({
    email: "fan-" + n + "@example.invalid", displayName: "Test fan", phoneNumber: "+1212555010" + n
  });
  const sender = await fan(1);
  const recipient = await fan(2);
  const gate = new GateService(drizzle(control));
  for (const [first, second, expected] of cases) {
    stage = first + " then " + second;
    const now = new Date();
    const { event, tiers: [tier] } = await ticketing.createEvent({
      slug: "test-" + first + "-" + second, name: "Test event", city: "Test", venueName: "Test",
      startsAt: new Date(now.getTime() + 3600000), policyConfig: POLICY_PRESETS.US_TRANSFER_COMPLIANT,
      tiers: [{ name: "Floor", faceValueCents: 100, totalCapacity: 1 }]
    });
    const { tickets: [source] } = await ticketing.issuePrimaryOrder({
      eventId: event.id, tierId: tier.id, identityId: sender.id, quantity: 1
    });
    const { token } = await gate.issueLiveFairPass({ ticketId: source.id, ownerIdentityId: sender.id, now });
    const input = { ticketId: source.id, fromIdentityId: sender.id, toEmail: recipient.email, now };
    const invitation = [first, second].includes("claim") &&
      await new ExchangeService(drizzle(control), payments).initiateControlledTransfer(input);
    const listed = first === "withdraw" &&
      await new ExchangeService(drizzle(control), payments).listTicketInPool({
        ticketId: source.id, sellerIdentityId: sender.id, now
      });
    const scan = { eventId: event.id, token, gateId: "A", now };
    function operation(client, action) {
      const db = drizzle(client);
      const exchange = new ExchangeService(db, payments);
      const scanner = new GateService(db);
      const run = {
        transfer: () => exchange.initiateControlledTransfer(input),
        list: () => exchange.listTicketInPool({ ticketId: source.id, sellerIdentityId: sender.id, now }),
        withdraw: () => exchange.withdrawListing({ listingId: listed.listing.id, sellerIdentityId: sender.id, now }),
        gate: () => scanner.checkInAtGate({ ...scan, gateId: client === left ? "A" : "B" }),
        offline: () => scanner.syncOfflineCheckInBatch({
          eventId: event.id, scans: [{ token, gateId: "C", scannedAtUnixSec: Math.floor(now.getTime() / 1000) }]
        }),
        claim: () => exchange.acceptControlledTransfer({ transferId: invitation.id, recipientIdentityId: recipient.id, now }),
        expire: () => exchange.expireStaleTransfers(invitation.expiresAt)
      }[action];
      return { client, run };
    }

    const [winner, loser] = await race(control, source.id, operation(left, first), operation(right, second), second === "expire");
    assert.equal(winner.status, "fulfilled");
    if (first === "gate") assert.ok(winner.value.admitted);
    if (first === "offline") assert.equal(winner.value.syncedCount, 1);
    if (first === "expire") assert.deepEqual(winner.value, { expiredTransferCount: 1, restoredTicketCount: 1 });
    if (second === "gate") {
      assert.equal(loser.value.admitted, false);
      assert.equal(loser.value.reasonCode, expected === "CHECKED_IN" ? "DUPLICATE_SCAN" : "TICKET_REVOKED");
    } else if (second === "offline") {
      assert.equal(loser.value.conflictCount, 1);
    } else if (second !== "expire") {
      assert.equal(loser.status, "rejected");
      assert.match(loser.reason.message, /already reserved|no longer available|pending transfer not found/i);
    }

    const rows = async sql => (await control.query(sql, [event.id])).rows;
    const seats = () => rows("SELECT * FROM tickets WHERE event_id = $1");
    const seat = await seats();
    const accepted = expected === "TRANSFERRED_OUT";
    assert.equal(seat.length, accepted ? 2 : 1);
    const original = seat.find(t => t.id === source.id);
    assert.equal(original.status, expected);
    const listings = await rows("SELECT status FROM exchange_listings WHERE event_id = $1");
    assert.deepEqual(listings, listed ? [{ status: "WITHDRAWN" }] : expected === "LISTED_IN_POOL" ? [{ status: "OPEN" }] : []);
    const { rows: transfers } = await control.query(
      "SELECT status, reserved_version FROM ticket_transfers WHERE ticket_id = $1", [source.id]);
    const status = accepted ? "ACCEPTED" : first === "expire" ? "EXPIRED" : expected === "TRANSFER_PENDING" ? "PENDING" : null;
    assert.deepEqual(transfers, status ? [{ status, reserved_version: source.credentialVersion + 1 }] : []);
    // Replay at the original scan timestamp to exercise revocation independently of token expiry.
    const replay = await gate.checkInAtGate(scan);
    assert.equal(replay.admitted, false);
    if (expected === "ACTIVE") {
      assert.equal(original.credential_version, source.credentialVersion + 2);
      assert.equal(replay.reasonCode, "CREDENTIAL_VERSION_SUPERSEDED");
    }
    if (accepted || expected === "ACTIVE") {
      const live = seat.find(t => t.status === "ACTIVE");
      assert.equal(live.owner_identity_id, accepted ? recipient.id : sender.id);
      assert.equal(live.seat_label, source.seatLabel);
      const fresh = await gate.issueLiveFairPass({ ticketId: live.id, ownerIdentityId: live.owner_identity_id, now });
      assert.ok((await gate.checkInAtGate({ ...scan, token: fresh.token })).admitted);
      assert.equal((await gate.checkInAtGate({ ...scan, token: fresh.token })).reasonCode, "DUPLICATE_SCAN");
    }
    const admissions = Number(accepted || expected === "ACTIVE" || expected === "CHECKED_IN");
    assert.equal((await rows("SELECT id FROM gate_checkins WHERE event_id = $1")).length, admissions);
    assert.equal((await seats()).filter(t => t.status === "CHECKED_IN").length, admissions);
    const actions = (await rows("SELECT action FROM ticket_audit_events WHERE event_id = $1")).map(row => row.action);
    assert.equal(actions.filter(action => action === "TRANSFER_EXPIRED_TICKET_RESTORED").length, Number(first === "expire"));
    assert.equal(actions.filter(action => action === "TICKET_DIRECT_TRANSFER_ACCEPTED").length, Number(accepted));
    assert.equal(actions.filter(action => action === "LISTING_WITHDRAWN_RECLAIMED").length, Number(Boolean(listed)));
    const orders = await rows("SELECT id, status, payment_intent_id FROM orders WHERE event_id = $1");
    assert.equal(orders.length, 1);
    assert.equal(orders[0].id, source.orderId);
    assert.equal(orders[0].status, "PAID");
    assert.equal(payments.charges.get(orders[0].payment_intent_id).amountCents, 100);
  }
  assert.equal(payments.charges.size, cases.length);
  assert.equal(payments.refunds.length, 0);

  stage = "concurrent recovery after a lost charge response";
  const { event, tiers: [tier] } = await ticketing.createEvent({
    slug: "recovery", name: "Recovery", city: "Test", venueName: "Test",
    startsAt: new Date(Date.now() + 3600000), policyConfig: POLICY_PRESETS.US_TRANSFER_COMPLIANT,
    tiers: [{ name: "Floor", faceValueCents: 1000, totalCapacity: 1 }]
  });
  const seat = { eventId: event.id, tierId: tier.id };
  const { tickets: [ticket] } = await ticketing.issuePrimaryOrder({ ...seat, identityId: sender.id, quantity: 1 });
  const exchange = new ExchangeService(drizzle(control), payments);
  await exchange.joinWaitlist({ ...seat, identityId: recipient.id, autoBuy: true });
  const charge = payments.chargeOffSession.bind(payments);
  payments.chargeOffSession = async input => {
    await charge(input);
    throw new Error("Simulated lost reply");
  };
  const listed = await exchange.listTicketInPool({ ticketId: ticket.id, sellerIdentityId: sender.id });
  assert.equal(listed.matchOutcome.mode, "PAYMENT_PENDING");
  assert.equal(payments.refunds.length, 0);

  // Both workers must read the same unconfirmed reservation before either can commit.
  const lookup = payments.lookupExchangeCharge.bind(payments);
  const ready = Promise.withResolvers();
  let reads = 0;
  payments.lookupExchangeCharge = async key => {
    if (++reads === 2) ready.resolve();
    await ready.promise;
    return lookup(key);
  };
  const limit = setTimeout(() => ready.reject(new Error("Workers did not overlap")), 5000);
  try {
    const afterHold = new Date(Date.now() + 20 * 60_000);
    const results = await Promise.all([left, right].map(client =>
      new ExchangeService(drizzle(client), payments).recoverInterruptedCharges(afterHold)));
    assert.equal(reads, 2);
    assert.equal(results.reduce((n, r) => n + r.recoveredCount, 0), 1);
    await exchange.recoverInterruptedCharges(afterHold);
  } finally {
    clearTimeout(limit);
  }
  assert.equal(payments.charges.size, cases.length + 2);
  assert.equal(payments.refunds.length, 1);
  assert.equal(payments.refunds[0].amountCents, 1000);
  const rows = async sql => (await control.query(sql, [event.id])).rows;
  assert.deepEqual(await rows("SELECT owner_identity_id FROM tickets WHERE event_id=$1 AND status='ACTIVE'"),
    [{ owner_identity_id: recipient.id }]);
  assert.deepEqual(await rows("SELECT total_charged_cents FROM orders WHERE event_id=$1"),
    [{ total_charged_cents: 1000 }, { total_charged_cents: 1000 }]);
  assert.deepEqual(await rows("SELECT status,amount_cents FROM pending_settlements WHERE event_id=$1"),
    [{ status: "RELEASED", amount_cents: 1000 }]);
  assert.equal((await control.query("SELECT count(*)::int AS n FROM exchange_charge_attempts")).rows[0].n, 0);
}

try {
  await withDatabase(verify);
  console.log(`PostgreSQL passed ${cases.length} transfer orderings and concurrent payment recovery. Disposable database removed.`);
} catch (error) {
  // Error objects can include SQL parameters, local paths or Docker arguments.
  const line = error.stack?.match(/test-transfer-races\.mjs:(\d+):/)?.[1];
  console.error("PostgreSQL transfer checks failed at " + stage + (line ? " (line " + line + ")" : "") + ".");
  process.exitCode = 1;
}
