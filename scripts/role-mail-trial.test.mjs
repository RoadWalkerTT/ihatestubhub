import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { sessionCookieName, teamRoles } from "@ihatestubhub/core";
import { DefaultIdentityAdapter } from "../apps/api/dist/adapters/identity.js";
import { MockPaymentAdapter } from "../apps/api/dist/adapters/payment.js";
import { createApp } from "../apps/api/dist/app.js";
import { createDatabase } from "../apps/api/dist/db/client.js";
import { authChallenges, authSessions, gateAssignments } from "../apps/api/dist/db/schema.js";
import { provisionOperator } from "../apps/api/dist/services/staff.service.js";
import { pilotId } from "./company-stack.mjs";
import { roleMailTrial } from "./role-mail-trial.mjs";

const origin = "https://pilot.example.invalid";
const roles = ["ORGANIZER_ADMIN", ...teamRoles, "GATE_STAFF"];
const addresses = Object.fromEntries(roles.map(role => [role, randomUUID() + "@example.invalid"]));
const prefix = "/api-proxy/api/";
const admin = addresses.ORGANIZER_ADMIN;
const cookieName = sessionCookieName(pilotId);

test("the pilot API recovers from two delivery failures, verifies all six roles and accepts one gate", async t => {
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
    db, pilot: { origin }, webhookSecret: randomUUID(),
    paymentAdapter: Object.assign(new MockPaymentAdapter(), { stripeLiveMode: false }),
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
    tiers: [{ name: "General", faceValueCents: 100, totalCapacity: 1 }]
  });
  const result = await roleMailTrial({
    origin, eventId: event.id, addresses,
    stage: label => stages.push(label),
    setMode: async mode => modes.push(mode),
    readCode: async role => inbox.get(addresses[role]),
    async request(path, options) {
      assert.ok(path.startsWith(prefix));
      assert.equal(options.redirect, "manual");
      assert.equal(options.headers.authorization, undefined);
      if (options.method === "POST") assert.equal(options.headers.origin, origin);
      if (options.headers.cookie) assert.ok(options.headers.cookie.startsWith(cookieName + "="));
      const response = await app.request(origin + "/companies/" + pilotId + path.slice("/api-proxy".length), options);
      if (path === prefix + "auth/otp/verify" && response.status === 400) replays.push(response.status);
      return response;
    }
  });
  assert.deepEqual(modes, ["offline", "redirect", "send"]);
  assert.deepEqual(delivered, roles.map(role => addresses[role]));
  assert.equal(replays.length, roles.length);
  assert.equal(result.accepted, true);
  assert.deepEqual(Object.keys(result.codeEntryMs), roles);
  assert.ok(Object.values(result.codeEntryMs).every(ms => Number.isInteger(ms) && ms >= 0));
  assert.doesNotMatch(JSON.stringify({ result, stages }), /@|\d{6}|fth_|chl_/);
  const sessions = await db.select().from(authSessions);
  assert.equal(sessions.length, roles.length);
  assert.ok(sessions.every(session => session.revokedAt));
  const challenges = await db.select().from(authChallenges);
  assert.equal(challenges.length, roles.length);
  assert.ok(challenges.every(challenge => challenge.consumedAt));
  const assignments = await db.select().from(gateAssignments);
  assert.equal(assignments.length, 1);
  assert.ok(assignments[0].acceptedAt && assignments[0].eventId === event.id);
});

const trial = {
  origin, eventId: "evt_pilot", addresses, readCode: () => "123456", stage() {}, setMode() {}
};
const json = (data, status = 200, headers = {}) =>
  Response.json(data, { status, headers: { "cache-control": "no-store", ...headers } });
const pilot = { origin, email: true, stripe: true };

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
