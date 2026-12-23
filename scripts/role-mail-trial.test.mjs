import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { sessionCookieName, teamRoles } from "@ihatestubhub/core";
import { DefaultIdentityAdapter } from "../apps/api/dist/adapters/identity.js";
import { MockPaymentAdapter } from "../apps/api/dist/adapters/payment.js";
import { createApp } from "../apps/api/dist/app.js";
import { createDatabase } from "../apps/api/dist/db/client.js";
import { authChallenges, authSessions, events, gateAssignments, identities } from "../apps/api/dist/db/schema.js";
import { provisionOperator } from "../apps/api/dist/services/staff.service.js";
import { pilotId } from "./company-stack.mjs";
import { roleMailTrial, staffMailTrial } from "./role-mail-trial.mjs";

const origin = "https://pilot.example.invalid";
const roles = ["ORGANIZER_ADMIN", ...teamRoles, "GATE_STAFF"];
const addresses = Object.fromEntries(roles.map(role => [role, randomUUID() + "@example.invalid"]));
const prefix = "/api-proxy/api/";
const admin = addresses.ORGANIZER_ADMIN;
const cookieName = sessionCookieName(pilotId);
const proof = randomBytes(32).toString("hex");
const selectAddresses = selected => Object.fromEntries(selected.map(role => [role, addresses[role]]));

async function exercise(t, selected, fault = false) {
  const staff = Boolean(selected);
  const activeRoles = selected ?? roles;
  const environment = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  t.after(() => {
    if (environment === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = environment;
  });
  const { db, close } = await createDatabase({ companyId: pilotId });
  t.after(close);
  const modes = [], delivered = [], stages = [], replays = [];
  const inbox = new Map();
  const { app, services } = createApp({
    db, pilot: staff ? undefined : { origin }, webhookSecret: randomUUID(),
    paymentAdapter: staff ? new MockPaymentAdapter() : Object.assign(new MockPaymentAdapter(), { stripeLiveMode: false }),
    identityAdapter: new DefaultIdentityAdapter(randomUUID()),
    async deliverCode(email, code) {
      if (modes.at(-1) !== "send") {
        assert.equal(email, admin);
        throw new Error("private provider detail");
      }
      inbox.set(email, code);
      delivered.push(email);
    }
  });
  const owner = await provisionOperator(db, admin, "ORGANIZER_ADMIN");
  const { event } = await services.ticketing.createEvent({
    actorIdentityId: owner.id, slug: "pilot", name: "Pilot", city: "Test City", venueName: "Hall",
    startsAt: new Date(Date.now() + 7200000), policyConfig: {},
    tiers: [{ name: "General", faceValueCents: staff ? 0 : 100, totalCapacity: 1 }]
  });
  const trialRun = staff ? staffMailTrial : roleMailTrial;
  const run = trialRun({
    origin, eventId: event.id, addresses: selectAddresses(activeRoles), roles: selected, proof,
    stage: label => stages.push(label),
    setMode: async mode => modes.push(mode),
    readCode: async role => inbox.get(addresses[role]),
    async request(path, options) {
      assert.ok(path.startsWith(prefix));
      assert.equal(options.redirect, "manual");
      assert.equal(options.cache, "no-store");
      assert.equal(options.headers.authorization, undefined);
      if (options.method === "POST") assert.equal(options.headers.origin, origin);
      if (options.headers.cookie) assert.ok(options.headers.cookie.startsWith(cookieName + "="));
      if (staff && path === prefix + "staff-trial") {
        assert.equal(options.method, "GET");
        assert.equal(modes.length, 0);
        return json({ origin, eventId: event.id, proof, email: true, stripe: false });
      }
      if (fault && path === prefix + "staff/assignments") return json({ assignments: [] });
      const response = await app.request(origin + "/companies/" + pilotId + path.slice("/api-proxy".length), options);
      if (path === prefix + "auth/otp/verify" && response.status === 400) replays.push(response.status);
      return response;
    }
  });
  if (fault) {
    await assert.rejects(run, { message: "Role mail trial incomplete at ORGANIZER_ADMIN access staff/assignments." });
    assert.equal(delivered.length, 1);
    assert.equal((await db.select().from(identities)).length, 1);
    const [session] = await db.select().from(authSessions);
    assert.ok(session.revokedAt);
    return;
  }
  const result = await run;
  assert.deepEqual(modes, ["offline", "redirect", "send"]);
  assert.deepEqual(delivered, activeRoles.map(role => addresses[role]));
  assert.equal(replays.length, activeRoles.length);
  assert.equal(result.accepted, true);
  assert.deepEqual(Object.keys(result.codeEntryMs), activeRoles);
  assert.ok(Object.values(result.codeEntryMs).every(ms => Number.isInteger(ms) && ms >= 0));
  assert.doesNotMatch(JSON.stringify({ result, stages }), /@|\d{6}|fth_|chl_/);
  const sessions = await db.select().from(authSessions);
  assert.equal(sessions.length, activeRoles.length);
  assert.ok(sessions.every(session => session.revokedAt));
  const challenges = await db.select().from(authChallenges);
  assert.equal(challenges.length, activeRoles.length);
  assert.ok(challenges.every(challenge => challenge.consumedAt));
  assert.equal((await db.select().from(events)).length, 1);
  assert.deepEqual((await db.select().from(identities)).map(row => row.role).sort(), [...activeRoles].sort());
  assert.equal(stages.filter(label => label.includes(" access ")).length, staff ? 6 * activeRoles.length : 0);
  const assignments = await db.select().from(gateAssignments);
  assert.equal(assignments.length, Number(activeRoles.includes("GATE_STAFF")));
  if (assignments.length) assert.ok(assignments[0].acceptedAt && assignments[0].eventId === event.id);
}

test("the pilot API recovers from two delivery failures, verifies all six roles and accepts one gate", t => exercise(t));
test("staff-only rehearsal checks six roles without Stripe or extra events", t => exercise(t, roles));
test("staff-only rehearsal grants only the approved delegated role", t => exercise(t, ["ORGANIZER_ADMIN", "FINANCE"]));
test("staff-only rehearsal can invite gate staff without other grants", t => exercise(t, ["ORGANIZER_ADMIN", "GATE_STAFF"]));
test("unexpected access stops further delivery and revokes the session", t => exercise(t, roles, true));

const trial = {
  origin, eventId: "evt_pilot", addresses, readCode: () => "123456", stage() {}, setMode() {}
};
const json = (data, status = 200, headers = {}) =>
  Response.json(data, { status, headers: { "cache-control": "no-store", ...headers } });
const pilot = { origin, email: true, stripe: true };

test("staff-only rehearsal requires a canonical selection of independent inboxes before connecting", async () => {
  let calls = 0;
  const request = async () => { calls++; throw new Error(); };
  const malformed = [
    [], ["ORGANIZER_ADMIN"], ["GATE_STAFF", "ORGANIZER_ADMIN"], ["ORGANIZER_ADMIN", "FAN"],
    ["ORGANIZER_ADMIN", "FINANCE", "FINANCE"], ["ORGANIZER_ADMIN", "GATE_STAFF", "SITE_DESIGNER"]
  ];
  const mailbox = randomUUID();
  for (const overrides of [
    { roles: undefined }, { proof: undefined }, { proof: "bad" },
    ...malformed.map(roles => ({ roles, addresses: selectAddresses(roles) })),
    { addresses: { ...addresses, FAN: randomUUID() + "@example.invalid" } },
    { addresses: { ...addresses, SITE_DESIGNER: admin.toUpperCase() } },
    { addresses: { ...addresses, GATE_STAFF: mailbox + "+staff@example.invalid" } },
    { addresses: { ...addresses, FINANCE: "a." + mailbox + "@gmail.com", GATE_STAFF: "a" + mailbox + "@googlemail.com" } }
  ]) {
    await assert.rejects(staffMailTrial({ ...trial, roles, proof, ...overrides, request }), /pilot settings/);
  }
  assert.equal(calls, 0);
});

test("staff-only proof must bind the private origin, event and mode before mail or grants", async () => {
  const site = { ...pilot, eventId: trial.eventId, proof, stripe: false };
  for (const response of [
    json({ ...site, proof: randomBytes(32).toString("hex") }), json({ ...site, origin: origin + "/other" }),
    json({ ...site, eventId: "other" }), json({ ...site, email: false }), json({ ...site, stripe: true }),
    json(site, 200, { "set-cookie": "unwanted=value" }), Response.json(site), new Response(null, { status: 307 })
  ]) {
    const calls = [];
    await assert.rejects(staffMailTrial({
      ...trial, roles, proof, request: async path => { calls.push(path); return response; },
      setMode: mode => calls.push(mode)
    }), { message: "Role mail trial incomplete at isolated staff site." });
    assert.deepEqual(calls, [prefix + "staff-trial"]);
  }
  await assert.rejects(roleMailTrial({ ...trial, roles, proof, request: async () => json(site) }), /isolated email pilot/);
});

test("rejects unsafe origins, duplicated inboxes and other sites before touching mail", async () => {
  let calls = 0;
  const request = async () => { calls++; return json({ ...pilot, origin: origin + "/other" }); };
  for (const overrides of [
    { origin: origin.replace("https", "http") }, { origin: origin + "/" }, { eventId: "" },
    { addresses: { ...addresses, GATE_STAFF: admin.toUpperCase() } },
    { addresses: { ...addresses, FAN: " " + addresses.FINANCE.toUpperCase() } },
    { addresses: { ...addresses, FINANCE: undefined } }
  ]) {
    await assert.rejects(roleMailTrial({ ...trial, ...overrides, request }), /pilot settings/);
  }
  assert.equal(calls, 0);
  await assert.rejects(roleMailTrial({ ...trial, request }), /isolated email pilot/);
  assert.equal(calls, 1);
});

test("restores sending after a fault, hides provider details and refuses leaked codes", async () => {
  for (const response of [
    () => json({ error: admin }, 400),
    () => json({ error: "Sign-in code delivery is unavailable. Contact the organizer.", devPreviewCode: "123456" }, 400),
    () => new Response(null, { status: 307 }),
    () => { throw new Error(admin); }
  ]) {
    const modes = [];
    await assert.rejects(roleMailTrial({
      ...trial, setMode: mode => modes.push(mode),
      request: async path => path === prefix + "pilot" ? json(pilot) : response()
    }), { message: "Role mail trial incomplete at administrator relay offline." });
    assert.deepEqual(modes, ["offline", "send"]);
  }
});

test("bad cookies, mismatches, replay and failed revocation stop the trial before further grants", async () => {
  for (const fault of ["flags", "missing", "role", "replay", "revocation"]) {
    let mode, issued = 0, granted = false;
    const active = new Set();
    const identity = { id: randomUUID(), email: admin, role: "ORGANIZER_ADMIN" };
    await assert.rejects(roleMailTrial({
      ...trial, setMode: value => { mode = value; },
      async request(path, { headers }) {
        if (path === prefix + "pilot") return json(pilot);
        if (path === prefix + "auth/otp/request") {
          if (mode !== "send") return json({ error: "Sign-in code delivery is unavailable. Contact the organizer." }, 400);
          return json({ challengeId: randomUUID(), expiresAt: new Date(Date.now() + 600000) }, 201);
        }
        if (path === prefix + "auth/otp/verify") {
          const sessionToken = "fth_" + randomBytes(32).toString("hex");
          const cookie = cookieName + "=" + sessionToken;
          issued++;
          active.add(cookie);
          return json({ identity, sessionToken }, 200, fault === "missing" ? {} : {
            "set-cookie": cookie + "; HttpOnly; Path=/; SameSite=Lax" + (fault === "flags" ? "" : "; Secure")
          });
        }
        if (path === prefix + "auth/session") {
          const actor = ["role", "revocation"].includes(fault) ? { ...identity, role: "FAN" } : identity;
          return json({ identity: active.has(headers.cookie) ? actor : null });
        }
        if (path === prefix + "auth/logout")
          return json({ loggedOut: fault === "revocation" || active.delete(headers.cookie) });
        granted = true;
        throw new Error(admin);
      }
    }), fault === "revocation" ? /session revocation/ : /ORGANIZER_ADMIN (session|replay rejection)\./);
    assert.equal(granted, false);
    assert.equal(issued, fault === "replay" ? 2 : 1);
    assert.equal(active.size, fault === "revocation" ? 1 : 0);
  }
});
