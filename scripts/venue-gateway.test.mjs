import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { test } from "node:test";
import { venueCameraGateway, venueGateway, venuePairGateway } from "./venue-gateway.mjs";

const host = "trial.example.invalid", origin = "https://" + host;
const webOrigin = "http://127.0.0.1:3431";
const prefix = "/api-proxy/api/";

// Exercise the actual handler without binding a port or contacting a web server.
function setup(t, create = venueGateway) {
  const assets = [], requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assets.push({ url, options });
    return new Response("asset", { headers: { "content-type": "text/javascript" } });
  });
  const events = ["Direct", "Lottery", "Offline"].map(name => ({ name, id: randomUUID() }));
  const lanes = ["A", "B"].map(gateId => ({
    gateId, token: randomUUID(),
    assignments: events.map(({ id: eventId }) => ({ id: randomUUID(), eventId, gateId }))
  }));
  const rows = events.map((_, i) => ({
    orders: 1, tickets: 1, admitted: 1, receipts: 1, lane: "A", offline: Number(i === 2),
    reports: 1, retired: 1, pending: 0, conflicts: 0, reviewed: 0
  }));
  const reply = { status: 200, data: { ok: true } };
  const fixture = {
    events, lanes, summary: async () => rows,
    app: {
      async fetch(request) {
        requests.push(request);
        return Response.json(reply.data, { status: reply.status, headers: { "set-cookie": "internal=only" } });
      }
    }
  };
  let now = 0;
  const gateway = create({ fixture, webOrigin, now: () => now });
  const send = async (url, { method = "GET", headers = {}, body = "" } = {}) => {
    const req = Object.assign(Readable.from([Buffer.from(body)]), { method, url, headers: { host, ...headers } });
    const res = {
      headers: {},
      setHeader(name, value) { this.headers[name] = value; },
      writeHead(status, extra) { this.status = status; Object.assign(this.headers, extra); return this; },
      end(data) { this.text = data.toString(); }
    };
    await gateway.handle(req, res);
    return res;
  };
  const code = gate => new URL(gateway.pairingUrl(gate)).hash.slice(1);
  const redeem = (body, headers = { origin }) => send("/pair", { method: "POST", headers, body });
  async function pair() {
    gateway.bind(origin);
    const result = await redeem(code());
    assert.equal(result.status, 204);
    return result.headers["set-cookie"].split(";")[0];
  }
  return { gateway, send, code, redeem, pair, rows, fixture, requests, assets, reply, advance(ms) { now += ms; } };
}

test("pairing requires one exact HTTPS origin and a fresh single-use fragment, even for simultaneous requests", async t => {
  const { gateway, send, redeem, code, advance, fixture } = setup(t);
  for (const invalid of [origin, "http://localhost:3000", webOrigin + "/extra"])
    assert.throws(() => venueGateway({ fixture, webOrigin: invalid }));
  assert.throws(code);
  assert.equal((await send("/probe")).status, 404);
  for (const bad of ["http://" + host, origin + "/", origin + "/path", origin + "?query"])
    assert.throws(() => gateway.bind(bad));
  gateway.bind(origin);
  assert.throws(() => gateway.bind(origin));
  assert.ok((await send("/probe")).text === gateway.proof);
  assert.equal((await send("/probe", { headers: { host: host + ".invalid" } })).status, 404);
  const first = code();
  assert.ok(/^[a-f0-9]{64}$/.test(first) && gateway.pairingUrl() === origin + "/pair#" + first);
  const page = await send("/pair");
  assert.equal(page.status, 200);
  assert.ok(!page.text.includes(first) && page.text.includes("history.replaceState"));
  assert.equal((await send("/pair?code=" + first)).status, 404);
  assert.equal((await redeem(first, { host: host + ":443", origin })).status, 404);
  for (const headers of [{}, { origin: origin + "/" }, { origin: "http://" + host }, { origin: "null" }])
    assert.equal((await redeem(first, headers)).status, 403);
  assert.equal((await redeem(gateway.proof)).status, 403);
  await assert.rejects(redeem(first + "x"), /too large/);
  advance(119999);
  assert.ok(first === code());
  advance(1);
  assert.equal((await redeem(first)).status, 403);
  const second = code();
  assert.ok(first !== second);
  assert.equal((await redeem(first)).status, 403);
  const results = await Promise.all([redeem(second), redeem(second)]);
  assert.deepEqual(results.map(r => r.status).sort(), [204, 403]);
  const cookies = results.filter(r => r.headers["set-cookie"]);
  assert.equal(cookies.length, 1);
  const [value, ...flags] = cookies[0].headers["set-cookie"].split("; ");
  assert.ok(/^__Host-venue-trial=[0-9a-f]{64}$/.test(value) && !value.includes(second));
  assert.deepEqual(flags, ["Path=/", "Secure", "HttpOnly", "SameSite=Strict"]);
  assert.equal((await redeem(second)).status, 404);
  assert.throws(code);
  assert.equal((await gateway.state()).paired, true);
  gateway.close();
  assert.equal((await send("/probe")).status, 404);
  assert.equal((await send("/staff", { headers: { cookie: value } })).status, 404);
});

test("offline phones use independent offers, credentials and assignment scopes", async t => {
  const { gateway, code, send, redeem, advance, fixture, requests, reply } = setup(t, venuePairGateway);
  gateway.bind(origin);
  assert.throws(() => code("C"));
  const a = code("A");
  advance(60000);
  const b = code("B");
  advance(60000);
  assert.equal((await redeem(a)).status, 403);
  const cookieB = (await redeem(b)).headers["set-cookie"].split(";")[0];
  assert.throws(() => code("B"));
  assert.equal((await redeem(b)).status, 403);
  assert.equal((await redeem(code("A"), { origin, cookie: cookieB })).status, 403);
  await assert.rejects(gateway.review(), /paired/);
  const cookieA = (await redeem(code("A"))).headers["set-cookie"].split(";")[0];
  assert.ok(cookieA !== cookieB);
  assert.equal((await send("/pair")).status, 404);
  assert.equal((await send("/staff", { headers: { cookie: cookieA + "; " + cookieB } })).status, 404);
  const event = fixture.events[2];
  const base = prefix + "events/" + event.id + "/gate/";
  const path = grant => prefix + "staff/assignments/" + grant.id + "/";
  for (const [i, lane] of fixture.lanes.entries()) {
    const headers = { origin, cookie: i ? cookieB : cookieA, authorization: "Bearer invalid" };
    const get = url => send(url, { headers });
    const post = url => send(url, { method: "POST", headers, body: "{}" });
    reply.data = { events: fixture.events };
    assert.deepEqual(JSON.parse((await get(prefix + "events")).text).events, [event]);
    reply.data = { assignments: fixture.lanes.flatMap(row => row.assignments) };
    const grant = lane.assignments[2];
    assert.deepEqual(JSON.parse((await get(prefix + "staff/assignments")).text).assignments, [grant]);
    reply.data = {};
    assert.equal((await get(base + "bundle")).status, 200);
    for (const url of [base + "sync-batch", path(grant) + "report", path(grant) + "retire"])
      assert.equal((await post(url)).status, 200);
    assert.ok(requests.splice(0).every(r => r.headers.get("authorization") === "Bearer " + lane.token));
    for (const url of [base + "checkin", path(lane.assignments[0]) + "report",
      path(fixture.lanes[1 - i].assignments[2]) + "retire", prefix + "organizer/reports/random/review",
      prefix + "events/" + fixture.events[0].id + "/gate/sync-batch"])
      assert.equal((await post(url)).status, 404);
    assert.equal(requests.length, 0);
  }
  assert.equal((await send(prefix + "auth/logout", { method: "POST", headers: { origin, cookie: cookieA } })).status, 200);
  assert.equal((await send("/staff", { headers: { cookie: cookieA } })).status, 404);
  assert.equal((await send("/staff", { headers: { cookie: cookieB } })).status, 200);
  gateway.close();
  assert.equal((await send("/staff", { headers: { cookie: cookieB } })).status, 404);
});

test("the camera rehearsal exposes only the online Direct assignment at gate A", async t => {
  const { send, pair, fixture, requests, reply } = setup(t, venueCameraGateway);
  const [a, b] = fixture.lanes;
  const [grant, other] = a.assignments;
  const headers = { origin, cookie: await pair() };
  const get = path => send(prefix + path, { headers });
  const post = path => send(prefix + path, { method: "POST", headers, body: "{}" });
  reply.data = { events: fixture.events };
  assert.deepEqual(JSON.parse((await get("events")).text).events, [fixture.events[0]]);
  reply.data = { assignments: fixture.lanes.flatMap(lane => lane.assignments) };
  assert.deepEqual(JSON.parse((await get("staff/assignments")).text).assignments, [grant]);
  reply.data = {};
  const gate = id => "events/" + id + "/gate/";
  const assignment = id => "staff/assignments/" + id + "/";
  assert.equal((await get(gate(grant.eventId) + "bundle")).status, 200);
  assert.equal((await post(assignment(grant.id) + "report")).status, 200);
  assert.equal((await post(assignment(grant.id) + "retire")).status, 200);
  assert.ok(requests.splice(0).every(r => r.headers.get("authorization") === "Bearer " + a.token));
  assert.equal((await get(gate(other.eventId) + "bundle")).status, 404);
  for (const path of [gate(grant.eventId) + "sync-batch", gate(other.eventId) + "checkin",
    assignment(b.assignments[0].id) + "retire", assignment(other.id) + "report", "organizer/staff"])
    assert.equal((await post(path)).status, 404);
  assert.equal(requests.length, 0);
});

async function camera(t) {
  const { gateway, send, pair, fixture, reply, rows } = setup(t, venueCameraGateway);
  const headers = { origin, cookie: await pair() };
  for (const row of rows) Object.assign(row, {
    admitted: 0, receipts: 0, offline: 0, lane: null, reports: 0, retired: 0
  });
  const path = prefix + "events/" + fixture.events[0].id + "/gate/checkin";
  async function scan(token, gateId = "A", reasonCode = "TOKEN_EXPIRED") {
    reply.status = reasonCode ? 409 : 200;
    reply.data = reasonCode ? { admitted: false, reasonCode } : { admitted: true };
    const response = await send(path, { method: "POST", headers, body: JSON.stringify({ token, gateId }) });
    assert.equal(response.status, reply.status);
    assert.deepEqual(JSON.parse(response.text), reply.data);
  }
  const original = randomUUID(), replacement = randomUUID();
  gateway.expectExpired(original);
  return { gateway, scan, original, replacement, rows };
}

test("the exact expired scan must precede admission of a displayed replacement and clean retirement", async t => {
  const { gateway, scan, original, replacement, rows } = await camera(t);
  const state = () => gateway.state();
  const [direct, other] = rows;
  assert.throws(() => gateway.expectExpired(randomUUID()));
  assert.throws(() => gateway.expectLive(replacement));
  await scan(original, "B");
  await scan(randomUUID());
  await scan(original, "A", "INVALID_SIGNATURE");
  assert.equal((await state()).expired, false);
  await scan(original);
  assert.equal((await state()).expired, true);
  assert.throws(() => gateway.expectLive(original));
  gateway.expectLive(replacement);
  gateway.expectLive(randomUUID()); // The image can rotate while the operator confirms the scan.
  await scan(replacement, "A", null);
  Object.assign(direct, { admitted: 1, receipts: 1, lane: "A", reports: 1 });
  assert.equal((await state()).rotated, true);
  assert.equal((await state()).ready, false);
  direct.retired = 1;
  assert.deepEqual(await state(), {
    paired: true, expired: true, rotated: true, admitted: 1, receipts: 1,
    reports: 1, retired: 1, pending: 0, conflicts: 0, ready: true
  });
  for (const [key, bad] of Object.entries({
    lane: "B", orders: 2, tickets: 2, admitted: 0, receipts: 0, reports: 2, retired: 0,
    pending: 1, conflicts: 1, reviewed: 1, offline: 1
  })) {
    const saved = direct[key];
    direct[key] = bad;
    assert.equal((await state()).ready, false, key);
    direct[key] = saved;
  }
  other.reports = 1;
  assert.equal((await state()).ready, false);
});

test("a late expiry denial cannot rescue a premature admission", async t => {
  const { gateway, scan, original } = await camera(t);
  await scan(original, "A", null);
  await scan(original);
  const state = await gateway.state();
  assert.equal(state.expired, false);
  assert.equal(state.rotated, false);
  assert.equal(state.ready, false);
});

test("an accepted pass never served by the private display cannot verify rotation", async t => {
  const { gateway, scan, original, replacement } = await camera(t);
  await scan(original);
  gateway.expectLive(replacement);
  await scan(randomUUID(), "A", null);
  assert.equal((await gateway.state()).rotated, false);
});

test("only the paired lane's staff endpoints are reachable and caller credentials never reach upstream", async t => {
  const { send, pair, requests, assets, fixture, reply } = setup(t);
  const [lane, other] = fixture.lanes;
  const assignment = prefix + "staff/assignments/";
  const post = (url, headers, body = "{}") => send(url, { method: "POST", headers, body });
  const cookie = await pair();
  const headers = { cookie: "ignored=1; " + cookie, origin, authorization: "Bearer " + other.token };
  for (const invalid of [{}, { cookie: "wrong=" + cookie }, { cookie: cookie + "x" },
    { cookie, host: host + ".invalid" }, { cookie, host: host + ":443" }])
    assert.equal((await send(prefix + "auth/session", { headers: invalid })).status, 404);
  for (const invalid of [{ cookie }, { cookie, origin: "null" }, { cookie, origin: origin + ".invalid" }])
    assert.equal((await post(prefix + "auth/logout", invalid)).status, 403);
  const base = prefix + "events/" + lane.assignments[0].eventId + "/gate/";
  for (const url of ["/", "/organizer", "/staff/../organizer", "/_next/static/../x", "/_next/static/%2e%2e/x",
    prefix + "wallet", prefix + "events?scope=all", prefix + "organizer/staff", base + "checkin"])
    assert.equal((await send(url, { headers })).status, 404);
  for (const url of [prefix + "events", prefix + "demo/reset", prefix + "auth/otp/request", base + "bundle",
    prefix + "events/unknown/gate/checkin", assignment + other.assignments[0].id + "/retire",
    assignment + lane.assignments[0].id + "/accept", "/api-proxy/webhooks/stripe"])
    assert.equal((await post(url, headers)).status, 404);
  await assert.rejects(post(base + "sync-batch", headers, "x".repeat(256 * 1024 + 1)), /too large/);
  assert.equal(requests.length + assets.length, 0);
  for (const url of ["/staff", "/_next/static/chunks/main.js?v=1"]) {
    assert.equal((await send(url, { headers })).status, 200);
    const asset = assets.at(-1);
    assert.equal(asset.url, webOrigin + url);
    assert.equal(asset.options.headers, undefined);
    assert.equal(asset.options.redirect, "error");
  }
  for (const path of ["events", "auth/session", "staff/assignments"]) {
    const response = await send(prefix + path, { headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers["set-cookie"], undefined);
  }
  for (const { id, eventId } of lane.assignments) {
    const gate = prefix + "events/" + eventId + "/gate/";
    assert.equal((await send(gate + "bundle", { headers })).status, 200);
    for (const url of [gate + "checkin", gate + "sync-batch", assignment + id + "/report", assignment + id + "/retire"]) {
      assert.equal((await post(url, headers)).status, 200);
      const request = requests.at(-1);
      assert.equal(request.url, "http://127.0.0.1" + url.slice("/api-proxy".length));
      assert.equal(await request.text(), "{}");
    }
  }
  assert.equal(requests.length, 18);
  for (const request of requests) {
    assert.ok(request.headers.get("authorization") === "Bearer " + lane.token);
    assert.ok(!request.headers.has("cookie") && !request.headers.has("origin"));
  }
  reply.status = 503;
  assert.equal((await post(prefix + "auth/logout", headers)).headers["set-cookie"], undefined);
  reply.status = 200;
  const logout = await post(prefix + "auth/logout", headers);
  assert.match(logout.headers["set-cookie"], /^__Host-venue-trial=; .*Max-Age=0$/);
  assert.equal((await send(prefix + "events", { headers })).status, 404);
});

test("completion requires a rejected Direct duplicate, three signed entries, one offline and all scanners retired", async t => {
  const { gateway, send, pair, rows, reply, fixture } = setup(t);
  const ready = async () => (await gateway.state()).ready;
  assert.equal(await ready(), false);
  const headers = { origin, cookie: await pair() };
  const post = (index, action = "checkin") =>
    send(prefix + "events/" + fixture.events[index].id + "/gate/" + action, { headers, method: "POST", body: "{}" });
  assert.equal(await ready(), false);
  reply.status = 409;
  reply.data = { reasonCode: "EVENT_MISMATCH" };
  await post(0);
  reply.data = { reasonCode: "DUPLICATE_SCAN" };
  await post(0, "sync-batch");
  await post(1);
  reply.status = 200;
  await post(0);
  assert.equal(await ready(), false);
  reply.status = 409;
  await post(0);
  const state = await gateway.state();
  assert.deepEqual(state.events.map(row => row.duplicates), [1, 1, 0]);
  assert.equal(state.ready, true);
  assert.ok(!JSON.stringify(state).includes(fixture.lanes[0].token));
  for (const row of rows) {
    for (const [key, bad] of Object.entries({
      orders: 2, tickets: 2, receipts: 0, admitted: 0, lane: "B", offline: 1 - row.offline,
      pending: 1, conflicts: 1, retired: 0, reports: 2
    })) {
      const original = row[key];
      row[key] = bad;
      assert.equal(await ready(), false, "incomplete " + key);
      row[key] = original;
    }
  }
  rows.pop();
  assert.equal(await ready(), false);
});
