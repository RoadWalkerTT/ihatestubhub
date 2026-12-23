import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createVenueFixture } from "./venue-fixture.mjs";

const initial = {
  orders: 1, tickets: 1, admitted: 0, receipts: 0, offline: 0, lane: null,
  pending: 0, conflicts: 0, reviewed: 0, reports: 0, retired: 0
};

// Use the gateway's server-side Request shape without opening any sockets.
function client({ app }, lane) {
  return async (path, data, expected = 200) => {
    const response = await app.fetch(new Request("http://127.0.0.1/api/" + path, {
      method: data ? "POST" : "GET",
      headers: {
        ...(lane && { authorization: "Bearer " + lane.token }),
        ...(data && { "content-type": "application/json" })
      },
      body: JSON.stringify(data)
    }));
    assert.equal(response.status, expected);
    return response.json();
  };
}

test("isolated mock purchases admit once per direct and lottery event with scoped staff sessions", async t => {
  const fixture = await createVenueFixture();
  t.after(fixture.close);
  const { events, lanes, pass, summary } = fixture;
  assert.deepEqual(events.map(event => [event.name, event.allocation]),
    [["Direct", "DIRECT"], ["Lottery", "LOTTERY"], ["Offline", "DIRECT"]]);
  assert.deepEqual(await summary(), [initial, initial, initial]);
  const anonymous = client(fixture);
  const session = "auth/session";
  assert.equal((await anonymous(session)).identity, null);
  const a = client(fixture, lanes[0]), b = client(fixture, lanes[1]);
  const staff = (await a(session)).identity;
  assert.equal(staff.role, "GATE_STAFF");
  assert.ok((await b(session)).identity.id !== staff.id);
  const denied = await anonymous("auth/otp/request", { email: staff.email }, 400);
  assert.deepEqual(Object.keys(denied), ["error"]);
  await a("organizer/staff", undefined, 403);
  await assert.rejects(pass(-1));
  await assert.rejects(pass("1"));
  await assert.rejects(fixture.review(3));
  for (const lane of lanes) {
    const { assignments } = await client(fixture, lane)("staff/assignments");
    assert.equal(assignments.length, events.length);
    for (const [index, grant] of lane.assignments.entries()) {
      assert.ok(assignments.some(row => row.id === grant.id && row.eventId === events[index].id &&
        row.gateId === grant.gateId && row.gateId === lane.gateId && row.acceptedAt && !row.revokedAt));
    }
  }
  const direct = await pass(0), lottery = await pass(1);
  assert.ok(direct.startsWith("FP1.") && lottery.startsWith("FP1.") && lottery !== direct);
  const checkin = index => "events/" + events[index].id + "/gate/checkin";
  const scan = { token: direct, gateId: "A" };
  await anonymous(checkin(0), scan, 401);
  await b(checkin(0), scan, 403);
  assert.equal((await a(checkin(1), scan, 409)).reasonCode, "EVENT_MISMATCH");
  assert.equal((await a(checkin(0), scan)).admitted, true);
  assert.ok(await pass(0) === direct);
  assert.equal((await b(checkin(0), { ...scan, gateId: "B" }, 409)).reasonCode, "DUPLICATE_SCAN");
  assert.equal((await b(checkin(1), { token: lottery, gateId: "B" })).admitted, true);
  assert.deepEqual(await summary(), [
    { ...initial, admitted: 1, receipts: 1, lane: "A" },
    { ...initial, admitted: 1, receipts: 1, lane: "B" },
    initial
  ]);
  await a("auth/logout", {});
  assert.equal((await a(session)).identity, null);
  assert.equal((await b(session)).identity.role, "GATE_STAFF");
});

test("two offline lanes reconcile one signed receipt, reject an unmatched review and retire empty devices", async t => {
  const fixture = await createVenueFixture();
  t.after(fixture.close);
  const { events, lanes, pass, summary, review, pairState, reviewPair } = fixture;
  assert.equal((await pairState()).canReview, false);
  await assert.rejects(reviewPair());
  const token = await pass(2);
  const gate = "events/" + events[2].id + "/gate/";
  const scannedAtUnixSec = Math.floor(Date.now() / 1000);
  const devices = lanes.map(lane => {
    const request = client(fixture, lane);
    const grant = "staff/assignments/" + lane.assignments[2].id;
    const deviceId = randomUUID();
    const scan = { token, gateId: lane.gateId, scannedAtUnixSec, scanId: randomUUID() };
    return {
      sync: (status = 200) => request(gate + "sync-batch", { scans: [scan] }, status),
      report: (pending, conflicts = []) => request(grant + "/report", { deviceId, pending, conflicts }),
      retire: (status = 200) => request(grant + "/retire", { deviceId }, status)
    };
  });
  for (const device of devices) {
    await device.report(1);
    await device.retire(409);
  }
  assert.equal((await summary())[2].pending, 2);
  const attempts = await Promise.all(devices.map(device => device.sync()));
  assert.equal(attempts.filter(row => row.syncedCount === 1).length, 1);
  assert.equal(attempts.filter(row => row.conflictCount === 1).length, 1);
  const accepted = attempts.findIndex(row => row.syncedCount === 1);
  const winner = devices[accepted], other = devices[1 - accepted];
  assert.equal((await winner.sync()).syncedCount, 1);
  await winner.report(0);
  const [{ ticketId, reasonCode }] = attempts[1 - accepted].results;
  const conflict = { ticketId, scannedAtUnixSec, reason: reasonCode };
  await other.report(1, [{ ...conflict, scannedAtUnixSec: scannedAtUnixSec - 1 }]);
  await assert.rejects(review(2));
  assert.equal((await pairState()).canReview, false);
  await assert.rejects(reviewPair());
  assert.equal((await summary())[2].reviewed, 0);
  await other.report(1, [conflict]);
  assert.equal((await pairState()).canReview, true);
  assert.equal(await reviewPair(), 1);
  await assert.rejects(reviewPair());
  assert.equal(await review(2), 0);
  assert.equal((await other.report(1, [conflict])).reviewed, true);
  await other.retire(409);
  const record = { ...initial, lane: lanes[accepted].gateId,
    admitted: 1, receipts: 1, offline: 1, reports: 2, reviewed: 1 };
  assert.deepEqual((await summary())[2], { ...record, pending: 1, conflicts: 1 });
  await other.report(0);
  assert.equal((await pairState()).ready, false);
  for (const device of devices) {
    assert.equal((await device.retire()).retired, true);
    await device.sync(403);
  }
  assert.deepEqual(await summary(), [initial, initial, { ...record, retired: 2 }]);
  const result = await pairState();
  assert.equal(result.ready, true);
  assert.equal(result.canReview, false);
  assert.equal(result.lanes[1 - accepted].reviewed, 1);
  assert.equal(result.lanes[accepted].reviewed, 0);
});

test("the same browser reporting both lanes cannot satisfy the two-device review", async t => {
  const fixture = await createVenueFixture();
  t.after(fixture.close);
  const { events, lanes, pass, pairState, reviewPair } = fixture;
  const token = await pass(2);
  const path = "events/" + events[2].id + "/gate/sync-batch";
  const scannedAtUnixSec = Math.floor(Date.now() / 1000);
  const deviceId = randomUUID();
  for (const [index, lane] of lanes.entries()) {
    const request = client(fixture, lane);
    const scans = [{ token, gateId: lane.gateId, scanId: randomUUID(), scannedAtUnixSec }];
    const { results: [result] } = await request(path, { scans });
    assert.equal(result.status, index ? "CONFLICT_DUPLICATE" : "SYNCED");
    const conflicts = index ? [{ ticketId: result.ticketId, scannedAtUnixSec, reason: result.reasonCode }] : [];
    await request("staff/assignments/" + lane.assignments[2].id + "/report", { deviceId, pending: index, conflicts });
  }
  const state = await pairState();
  assert.deepEqual(state.lanes.map(row => row.reports), [1, 1]);
  assert.equal(state.conflicts, 1);
  assert.equal(state.canReview, false);
  await assert.rejects(reviewPair());
  assert.equal((await pairState()).reviewed, 0);
});
