import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lookupCompany, readerToken, registryOrigin } from "@ihatestubhub/core/registry-client";
import { administer } from "./company-admin.mjs";
import { directoryFor, openState, saveInstance, writePrivate } from "./company-stack.mjs";
import { webOptions } from "./managed-web.mjs";

const north = { id: "north", host: "north.example.invalid", port: 4511 };
const south = { id: "south", host: "south.example.invalid", port: 4512 };
const endpoint = "http://127.0.0.1:4530";
const origin = (row) => "http://127.0.0.1:" + row.port;
async function fixture(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "provision-"));
  const old = process.env.COMPANY_STATE_DIR;
  t.after(() => {
    if (old) process.env.COMPANY_STATE_DIR = old;
    else delete process.env.COMPANY_STATE_DIR;
    rmSync(root, { recursive: true, force: true });
  });
  const state = join(root, "state");
  const registry = join(root, "routes", "companies.local.json");
  for (const dir of [state, join(root, "routes")]) mkdirSync(dir, { mode: 0o700 });
  process.env.COMPANY_STATE_DIR = state;
  const plan = join(state, "provision.private.json");
  const configure = (companies) => writePrivate(plan, { version: 1, companies });
  const calls = [];
  const checks = {
    async provision(file, entry, command) {
      assert.equal(command, "provision");
      const dir = directoryFor(file, entry.id);
      const saved = openState(dir, entry, true);
      calls.push({ id: entry.id, project: saved.project });
      await checks.during?.(entry);
      saveInstance(dir, { ...saved, initialized: true });
    }
  };
  const run = (...args) => administer(registry, args, checks);
  const read = () => JSON.parse(readFileSync(registry, "utf8")).companies;
  const steps = async (command) => JSON.parse(await run(command)).companies.map((row) => row.step);
  await run("init");
  const tokenFile = join(root, "web.registry-token");
  const token = randomBytes(32).toString("hex");
  writeFileSync(tokenFile, token, { mode: 0o600 });
  return { root, state, registry, plan, configure, calls, checks, run, read, steps, tokenFile, token };
}

test("the complete batch is validated before writes, including private settings and duplicates", async (t) => {
  const { state, plan, configure, calls, run, read, steps } = await fixture(t);
  configure([north, south]);
  assert.deepEqual(await steps("plan"), ["create", "create"]);
  assert.ok(!existsSync(join(state, north.id)));
  for (const value of [
    { ...south, host: north.host },
    { ...south, port: north.port },
    { ...south, id: north.id },
    { ...south, id: "../escape" },
    { ...south, host: "*.invalid" },
    { ...south, port: 0 },
    { ...south, port: "4512" },
    { ...south, token: "never-print-this" }
  ]) {
    configure([north, value]);
    await assert.rejects(run("apply"), (error) => !error.message.includes("never-print-this"));
  }
  configure([north, south]);
  chmodSync(plan, 0o644);
  await assert.rejects(run("apply"), /private/);
  chmodSync(plan, 0o600);
  mkdirSync(join(state, "south"), { mode: 0o700 });
  writePrivate(join(state, "south", "settings.private.json"), { OTP_DELIVERY_TOKEN: "never-print-this" });
  await assert.rejects(run("apply"), /private stack/);
  assert.deepEqual(calls, []);
  assert.deepEqual(read(), []);
});

test("checkpoints survive partial failure and retries keep the same project and DNS challenge", async (t) => {
  const { configure, calls, checks, run, read, steps } = await fixture(t);
  configure([north, south]);
  checks.during = ({ id }) => {
    if (id === "north") throw new Error("private failure details");
  };
  await assert.rejects(
    run("apply"),
    (error) => error.message.includes("incomplete for north") && !error.message.includes("failure details")
  );
  assert.deepEqual(
    read().map((row) => row.id),
    ["south"]
  );
  const challenge = read()[0].challenge;
  checks.during = undefined;
  assert.deepEqual(await steps("plan"), ["retry", "keep"]);
  assert.deepEqual(await steps("apply"), ["created", "keep"]);
  assert.equal(calls[0].project, calls[2].project);
  assert.equal(read()[0].challenge, challenge);
  assert.ok(read().every((row) => row.status === "pending"));
  assert.deepEqual(await steps("apply"), ["keep", "keep"]);
  assert.equal(calls.length, 3);
  configure([{ ...north, port: 4550 }]);
  await assert.rejects(run("apply"), /differs/);
  configure([north]);
  assert.deepEqual(await steps("apply"), ["keep"]);
  assert.equal(read().length, 2);
});

test("a long batch permits suspensions, excludes conflicting additions and preserves concurrent writes", async (t) => {
  const { run, read, configure, checks, steps, calls } = await fixture(t);
  configure([north]);
  await run("apply");
  configure([north, south]);
  let reached = false;
  checks.during = async () => {
    await assert.rejects(run("apply"), /locked/);
    await assert.rejects(run("register", "other", "other.example.invalid", origin(south)), /batch/);
    await run("suspend", north.id);
    reached = true;
  };
  await run("apply");
  assert.equal(reached, true);
  assert.deepEqual(
    read().map((row) => row.status),
    ["suspended", "pending"]
  );
  assert.deepEqual(await steps("apply"), ["keep", "keep"]);
  assert.equal(calls.length, 2);
  assert.equal(read()[0].status, "suspended");
});

test("a batch refuses unmanaged sites, occupied bindings, migration barriers and mismatched state", async (t) => {
  const { registry, configure, run, calls } = await fixture(t);
  await run("register", north.id, north.host, origin(north));
  configure([south, north]);
  await assert.rejects(run("apply"), /private stack/);
  for (const row of [
    { ...south, host: north.host },
    { ...south, port: north.port }
  ]) {
    configure([row]);
    await assert.rejects(run("apply"), /Invalid company registry/);
  }
  configure([south]);
  const dir = directoryFor(registry, south.id);
  openState(dir, { ...south, api: origin(north) }, true);
  await assert.rejects(run("apply"), /private stack/);
  writeFileSync(registry + ".south.move", "");
  await assert.rejects(run("apply"), /migration/);
  assert.deepEqual(calls, []);
});

test("replica startup rejects mixed sources, insecure transport, exposed credentials and port conflicts", async (t) => {
  const { token, tokenFile, registry } = await fixture(t);
  const input = {
    COMPANY_REGISTRY_URL: endpoint,
    COMPANY_REGISTRY_TOKEN_FILE: tokenFile,
    COMPANY_STATE_DIR: "private",
    OTP_DELIVERY_TOKEN: token
  };
  const options = webOptions(input);
  assert.equal(options.env.COMPANY_REGISTRY_URL, endpoint);
  assert.ok(!JSON.stringify(options).includes(token));
  assert.ok(!("COMPANY_STATE_DIR" in options.env || "COMPANY_ROUTES_FILE" in options.env));
  for (const patch of [
    { COMPANY_ROUTES_FILE: registry },
    { COMPANY_ROUTES_JSON: "[]" },
    { MANAGED_WEB_PORT: "4530" },
    { NEXT_PUBLIC_API_BASE_URL: endpoint },
    { COMPANY_REGISTRY_TOKEN_FILE: "" },
    { COMPANY_REGISTRY_URL: "" }
  ])
    assert.throws(() => webOptions({ ...input, ...patch }));
  for (const url of [
    "http://registry.example.invalid",
    "https://user@registry.example.invalid",
    endpoint + "/route",
    endpoint + "?q",
    endpoint + "#x",
    "file:///tmp",
    "null"
  ])
    assert.throws(() => registryOrigin(url));
  symlinkSync(tokenFile, tokenFile + ".link");
  assert.throws(() => readerToken(tokenFile + ".link"));
  chmodSync(tokenFile, 0o644);
  assert.throws(() => webOptions(input));
  chmodSync(tokenFile, 0o600);
  writeFileSync(tokenFile, "malformed");
  assert.throws(() => readerToken(tokenFile), /private/);
});

test("replicas reject cached, expired, cross-company and malformed responses without disclosing the reader credential", async (t) => {
  const { token, tokenFile } = await fixture(t);
  const good = { id: north.id, host: north.host, api: origin(north), expiresAt: Date.now() + 60000 };
  let patch = {},
    cached = false,
    status = 200;
  const requests = new Set();
  let valid = true;
  const server = createServer((req, res) => {
    const id = req.headers["x-registry-request"];
    valid &&= req.url === "/v1/route" && req.method === "GET" &&
      req.headers.authorization === "Bearer " + token && req.headers["x-company-host"] === north.host &&
      req.headers["cache-control"] === "no-store" && typeof id === "string" && !requests.has(id);
    requests.add(id);
    res.writeHead(status, {
      "x-registry-request": cached ? "old" : id, "content-type": "application/json", location: "/other"
    });
    res.end(JSON.stringify({ ...good, ...patch }));
  });
  await new Promise((resolve, reject) => server.on("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const endpoint = "http://127.0.0.1:" + server.address().port;
  const resolve = () => lookupCompany("NORTH.example.invalid:443", endpoint, tokenFile, "3000");
  assert.equal((await resolve()).base, good.api + "/companies/north");
  for (patch of [
    { host: south.host },
    { api: endpoint },
    { api: "http://127.0.0.1:3000" },
    { challenge: "private" },
    { host: "a".repeat(20000) },
    { id: "../north" },
    { api: "http://bad.invalid/extra" }
  ])
    await assert.rejects(resolve(), /registry unavailable/);
  patch = { expiresAt: Date.now() - 1 };
  assert.equal(await resolve(), null);
  patch = {};
  cached = true;
  await assert.rejects(resolve(), /registry unavailable/);
  cached = false;
  status = 421;
  assert.equal(await resolve(), null);
  status = 503;
  await assert.rejects(resolve(), /registry unavailable/);
  const beforeRedirect = requests.size;
  status = 307;
  await assert.rejects(resolve(), /registry unavailable/);
  assert.equal(requests.size, beforeRedirect + 1);
  assert.equal(valid, true);
  const calls = requests.size;
  assert.equal(await lookupCompany("bad.host/forged", endpoint, tokenFile), null);
  assert.equal(requests.size, calls);
});

test("a remote registry can only direct web replicas to HTTPS APIs reachable outside loopback", async (t) => {
  const { tokenFile } = await fixture(t);
  const remote = "https://registry.example.invalid";
  const response = {
    id: north.id,
    host: north.host,
    api: "https://private.example.invalid",
    expiresAt: Date.now() + 60000
  };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, remote + "/v1/route");
    return Response.json(response, {
      headers: { "x-registry-request": options.headers["x-registry-request"] }
    });
  });
  const lookup = () => lookupCompany(north.host, remote, tokenFile);
  assert.equal((await lookup()).base, response.api + "/companies/north");
  for (const api of [
    remote,
    origin(north),
    "http://private.example.invalid",
    "https://127.0.0.1:4511",
    "https://localhost"
  ]) {
    response.api = api;
    await assert.rejects(lookup(), /registry unavailable/);
  }
});
