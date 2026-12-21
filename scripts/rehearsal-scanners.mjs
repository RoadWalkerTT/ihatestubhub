import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

// Two generated device reports exercise the real assignment, admission and
// retirement APIs. QR capture and local storage require separate device checks.
export async function checkScanners({ api, eventId, staffInbox, signIn, organizer, originalTicket, pass }) {
  const gateId = "TRIAL";
  const invitation = await api("/organizer/staff", { email: staffInbox, eventId, gateId }, organizer);
  assert.equal(invitation.status, 201);
  const grant = JSON.parse(invitation.body).id;
  const path = "/staff/assignments/" + grant;
  const devices = [randomUUID(), randomUUID()];
  const staff = await signIn(staffInbox);
  const request = async (route, body, status = 200) => {
    const res = await api(route, body, staff);
    assert.equal(res.status, status, "Unexpected scanner response");
    return JSON.parse(res.body);
  };
  await request(path + "/accept", {});
  const gate = "/events/" + eventId + "/gate/";
  const before = await request(gate + "bundle");
  assert.ok(before.checkedInTicketIds.length === 1 && before.checkedInTicketIds[0] === originalTicket);
  const report = (deviceId, pending) => request(path + "/report", { deviceId, pending, conflicts: [] });
  for (const device of devices) await report(device, 0);

  if (pass) {
    // Run only after the reverse transfer is committed. Retry the queued item,
    // then try it as a distinct entry. Only one new receipt may exist.
    const scan = {
      gateId,
      token: pass,
      scanId: randomUUID(),
      scannedAtUnixSec: Math.floor(Date.now() / 1000)
    };
    await report(devices[0], 1);
    await request(path + "/retire", { deviceId: devices[0] }, 409);
    for (let attempt = 0; attempt < 2; attempt++) {
      const synced = await request(gate + "sync-batch", { scans: [scan] });
      assert.equal(synced.syncedCount, 1);
    }
    await report(devices[0], 0);
    const duplicate = await request(gate + "checkin", { gateId, token: pass }, 409);
    assert.equal(duplicate.reasonCode, "DUPLICATE_SCAN");
    const after = await request(gate + "bundle");
    assert.ok(
      after.checkedInTicketIds.includes(originalTicket) && new Set(after.checkedInTicketIds).size === 2
    );
  }

  for (const deviceId of devices) await request(path + "/retire", { deviceId });
  await request(gate + "bundle", undefined, 403);
  const result = await api("/organizer/staff", undefined, organizer);
  assert.equal(result.status, 200);
  const { assignments, reports } = JSON.parse(result.body);
  assert.ok(assignments.find((row) => row.id === grant)?.revokedAt);
  for (const deviceId of devices) {
    const report = reports.find((row) => row.assignmentId === grant && row.deviceId === deviceId);
    assert.ok(report?.retiredAt && report.pending === 0 && !report.conflicts.length);
  }
  return staff;
}

export function remainingPass(compose) {
  // The disposable test fixture owns the two synthetic tickets. Keep the
  // pass in memory and never put it on the command line or in the report.
  return compose(["exec", "-T", "api", "node", "--input-type=module"], {
    input: `
    import {createDatabase} from "./apps/api/dist/db/client.js";
    import {tickets} from "./apps/api/dist/db/schema.js";
    import {GateService} from "./apps/api/dist/services/gate.service.js";
    const store = await createDatabase({companyId:process.env.COMPANY_ID,databaseUrl:process.env.DATABASE_URL});
    try {
      const active = (await store.db.select().from(tickets)).filter(ticket => ticket.status === "ACTIVE");
      if (active.length !== 1) throw new Error("Unexpected fixture");
      const [ticket] = active;
      const pass = await new GateService(store.db).issueLiveFairPass({
        ticketId:ticket.id,ownerIdentityId:ticket.ownerIdentityId,bypassDelayForDemo:true
      });
      process.stdout.write(pass.token);
    } finally {await store.close();}
  `
  });
}
