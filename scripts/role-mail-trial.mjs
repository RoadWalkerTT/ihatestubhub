// Operator-only rehearsal on a disposable ticket pilot after the fan purchase.
// The caller supplies private transport, relay controls and a hidden code prompt.
// The new members and gate assignment belong to the pilot until its teardown.
import { sessionCookieName, teamRoles } from "@ihatestubhub/core";
import { z } from "zod";
import { pilotId } from "./company-stack.mjs";

const roles = ["ORGANIZER_ADMIN", ...teamRoles, "GATE_STAFF"];
const cookieName = sessionCookieName(pilotId);
const gateId = "PILOT";

function check(condition) {
  if (!condition) throw new Error("Unexpected role trial state.");
}

export async function roleMailTrial({ origin, eventId, addresses, readCode, stage, request, setMode }) {
  let step = "pilot settings";
  const at = label => {
    step = label;
    stage(label);
  };
  const inbox = {};
  const codeEntryMs = {};
  const grants = new Map();
  let invitation;

  async function send(path, body, cookie) {
    return request("/api-proxy/api/" + path, {
      method: body ? "POST" : "GET",
      headers: {
        ...(cookie && { cookie }),
        ...(body && { origin, "content-type": "application/json" })
      },
      body: JSON.stringify(body),
      redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(15000)
    });
  }

  function checkResponse(response, status) {
    check(response.status === status && !response.redirected &&
      response.headers.get("cache-control")?.toLowerCase().split(/,\s*/).includes("no-store"));
  }

  function json(response, status = 200) {
    checkResponse(response, status);
    return response.json();
  }

  async function failures() {
    try {
      for (const mode of ["offline", "redirect"]) {
        at("administrator relay " + mode);
        await setMode(mode);
        const response = await send("auth/otp/request", { email: inbox.ORGANIZER_ADMIN });
        const body = await json(response, 400);
        check(!response.headers.has("set-cookie") && Object.keys(body).length === 1 &&
          body.error === "Sign-in code delivery is unavailable. Contact the organizer.");
      }
    } finally {
      await setMode("send");
    }
  }

  async function invite(cookie) {
    for (const role of teamRoles) {
      at(role + " grant");
      const email = inbox[role];
      const member = await json(await send("organizer/members", { email, role }, cookie), 201);
      check(member.id && member.role === role && member.email === email);
      grants.set(role, member.id);
    }
    at("GATE_STAFF invitation");
    const body = { eventId, gateId, email: inbox.GATE_STAFF };
    const { id } = await json(await send("organizer/staff", body, cookie), 201);
    invitation = z.uuid().parse(id);
  }

  async function accept(cookie) {
    at("GATE_STAFF acceptance");
    const path = "staff/assignments";
    const result = await json(await send(path + "/" + invitation + "/accept", {}, cookie));
    check(result.id === invitation);
    const { assignments } = await json(await send(path, undefined, cookie));
    check(assignments.some(row => row.id === invitation && row.eventId === eventId &&
      row.email === inbox.GATE_STAFF && row.gateId === gateId && row.acceptedAt && !row.revokedAt));
  }

  async function signIn(role) {
    at(role + " delivery");
    const email = inbox[role];
    const started = performance.now();
    const response = await send("auth/otp/request", { email });
    const challenge = await json(response, 201);
    check(!response.headers.has("set-cookie") && Object.keys(challenge).sort().join() === "challengeId,expiresAt" &&
      challenge.challengeId && Date.parse(challenge.expiresAt) > Date.now());
    at(role + " inbox");
    const code = await readCode(role);
    codeEntryMs[role] = Math.round(performance.now() - started);
    check(typeof code === "string" && /^\d{6}$/.test(code) && Date.parse(challenge.expiresAt) > Date.now());

    const sessions = new Set();
    const session = async cookie => (await json(await send("auth/session", undefined, cookie))).identity;
    async function verify(replay) {
      const result = await send("auth/otp/verify", { challengeId: challenge.challengeId, code });
      const header = result.headers.getSetCookie().find(value => value.startsWith(cookieName + "="));
      const [cookie, ...flags] = (header ?? "").split(";").map(value => value.trim());
      if (cookie) sessions.add(cookie);
      const body = await result.json();
      // The API also returns the token in JSON. If a proxy stripped the
      // cookie, use this only to revoke the orphaned session and fail the run.
      if (!cookie && typeof body.sessionToken === "string" && /^fth_[a-f0-9]{64}$/.test(body.sessionToken))
        sessions.add(cookieName + "=" + body.sessionToken);
      checkResponse(result, replay ? 400 : 200);
      if (replay) {
        check(!result.headers.has("set-cookie") && body.error === "Invalid or already consumed OTP challenge.");
        return;
      }
      const attributes = new Set(flags.map(flag => flag.toLowerCase()));
      check(cookie && attributes.has("secure") && attributes.has("httponly") &&
        attributes.has("samesite=lax") && attributes.has("path=/"));
      const matches = identity => identity?.id && identity.email === email && identity.role === role;
      const active = await session(cookie);
      check(matches(body.identity) && matches(active) && active.id === body.identity.id &&
        (!grants.has(role) || grants.get(role) === active.id));
      return cookie;
    }

    try {
      at(role + " session");
      const cookie = await verify(false);
      at(role + " replay rejection");
      await verify(true);
      if (role === "ORGANIZER_ADMIN") await invite(cookie);
      if (role === "GATE_STAFF") await accept(cookie);
    } finally {
      // Also revoke a second session if a regression ever accepts the replay.
      const results = await Promise.allSettled([...sessions].map(async cookie => {
        const logout = await json(await send("auth/logout", {}, cookie));
        check(logout.loggedOut === true && await session(cookie) === null);
      }));
      if (results.some(result => result.status === "rejected")) {
        at(role + " session revocation");
        throw new Error("Unable to verify session revocation.");
      }
    }
    at(role + " logout verified");
  }

  try {
    check(origin?.startsWith("https://") && URL.parse(origin)?.origin === origin &&
      typeof eventId === "string" && /^[\w-]{1,128}$/.test(eventId) &&
      [request, readCode, stage, setMode].every(callback => typeof callback === "function"));
    for (const role of roles) inbox[role] = z.email().max(254).parse(addresses[role].trim().toLowerCase());
    check(new Set(Object.values(inbox)).size === roles.length);
    if (addresses.FAN !== undefined) {
      const fan = z.email().max(254).parse(addresses.FAN.trim().toLowerCase());
      check(!Object.values(inbox).includes(fan));
    }
    at("isolated email pilot");
    const pilot = await json(await send("pilot"));
    check(pilot.origin === origin && pilot.email === true && pilot.stripe === true);
    await failures();
    for (const role of roles) await signIn(role);
    return { codeEntryMs, accepted: true };
  } catch {
    // Transport errors, API responses and prompt failures may contain secrets.
    throw new Error("Role mail trial incomplete at " + step + ".");
  }
}
