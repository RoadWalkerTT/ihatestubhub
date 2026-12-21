import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { companyUpstream, managedCompanyRoutes } from "@ihatestubhub/core";
import { administer } from "./company-admin.mjs";
import { webOptions } from "./managed-web.mjs";

const host = "hall.example.invalid";
const api = "http://hall-internal:4000";
async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "company-admin-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "companies.local.json");
  const read = () => readFileSync(file, "utf8");
  let txt;
  const expiry = Date.now() + 3600000;
  const checks = {
    txt: async (name) => (name === "_fairfirst." + host ? [[txt.slice(0, 20), txt.slice(20)]] : []),
    expiry: async (name) => (name === host ? expiry : NaN),
    ready: async (entry) => entry.api === api && entry.id === "hall"
  };
  const run = (...args) => administer(file, args, checks);
  await run("init");
  const instruction = await run("register", "hall", host, api);
  assert.match(
    instruction,
    /^_fairfirst\.hall\.example\.invalid TXT fairfirst-site-verification=[a-f0-9]{48}$/
  );
  txt = instruction.split(" ")[2];
  const target = (now) => companyUpstream(managedCompanyRoutes(read()), host, now);
  return {
    run,
    file,
    read,
    target,
    expiry,
    checks,
    setProof: (value) => {
      txt = value;
    }
  };
}

test("a private migration prevents routing even when the API is ready", async (t) => {
  const { run, file, target } = await fixture(t);
  writeFileSync(file + ".hall.move", "", { mode: 0o600 });
  for (const command of ["verify", "issue", "resume"])
    await assert.rejects(run(command, "hall"), /roll back the migration/);
  assert.equal(target(), undefined);
});

test("only verified routes serve traffic and a suspension requires a new proof", async (t) => {
  const { run, read, target, expiry, setProof } = await fixture(t);
  assert.equal(target(), undefined);
  assert.match(await run("list"), /pending/);
  const proof = await run("challenge", "hall");
  assert.match(await run("verify", "hall"), /active/);
  assert.equal(target().base, api + "/companies/hall");
  assert.equal(target(expiry), undefined);
  assert.equal(target(expiry - 1).company, "hall");
  assert.doesNotMatch(await run("list"), /internal|verification=/);
  await run("register", "studio", "studio.example.invalid", "http://studio:4000");
  await assert.rejects(run("verify", "studio"), /DNS/);
  assert.equal(target().company, "hall");
  await run("suspend", "hall");
  assert.equal(target(), undefined);
  const next = await run("challenge", "hall");
  assert.notEqual(next, proof);
  await assert.rejects(run("verify", "hall"), /resume/);
  await assert.rejects(run("resume", "hall"), /DNS/);
  assert.equal(target(), undefined);
  setProof(next.split(" ")[2]);
  await run("resume", "hall");
  assert.equal(target().company, "hall");
  assert.equal(JSON.parse(read()).companies[1].status, "pending");
});

test("renewal replaces the verified expiry only after all checks succeed", async (t) => {
  const { run, read, checks, target, expiry } = await fixture(t);
  await run("verify", "hall");
  const first = read();
  checks.expiry = async () => expiry + 3600000;
  checks.ready = async () => false;
  await assert.rejects(run("verify", "hall"), /API/);
  assert.equal(read(), first);
  assert.equal(target(expiry), undefined);
  checks.ready = async () => true;
  await run("verify", "hall");
  assert.equal(target(expiry).company, "hall");
  assert.equal(target(expiry + 3600000), undefined);
});

test("wrong DNS, expired certificates and unavailable APIs leave the previous file untouched", async (t) => {
  const { run, read, checks, target } = await fixture(t);
  const original = read();
  const ok = { ...checks };
  for (const [failure, pattern] of [
    [{ txt: async () => [["fairfirst-site-verification=wrong"]] }, /DNS/],
    [{ expiry: async () => Date.now() - 100 }, /TLS/],
    [
      {
        expiry: async () => {
          throw new Error(api);
        }
      },
      /TLS/
    ],
    [{ ready: async () => false }, /API/],
    [
      {
        ready: async () => {
          throw new Error(api);
        }
      },
      /API/
    ]
  ]) {
    Object.assign(checks, ok, failure);
    await assert.rejects(run("verify", "hall"), pattern);
    assert.equal(read(), original);
    assert.equal(target(), undefined);
  }
});

test("rejects invalid or overlapping routes, reinitialization and concurrent writes", async (t) => {
  const { file, read, run } = await fixture(t);
  const original = read();
  await assert.rejects(run("init"), { code: "EEXIST" });
  for (const [id, domain, upstream] of [
    ["hall", "second.example.invalid", "https://second"],
    ["second", host, "https://second"],
    ["second", "second.example.invalid", api],
    ["second", "*.example.invalid", "https://second"],
    ["second", "127.0.0.1", "https://second"],
    ["second", "second.example.invalid", "https://second/path"],
    ["second", "second.example.invalid", "https://invalid@second"]
  ]) {
    await assert.rejects(run("register", id, domain, upstream), /Invalid company registry/);
  }
  assert.equal(read(), original);
  writeFileSync(file + ".lock", "");
  await assert.rejects(run("suspend", "hall"), /locked/);
  assert.equal(read(), original);
  for (const invalid of [
    "{",
    "",
    "[]",
    original.replace("pending", "active"),
    original.replace("pending", "unknown"),
    original.replace('"version": 1', '"version": 2')
  ]) {
    assert.throws(() => managedCompanyRoutes(invalid), /Invalid company registry/);
  }
});

test("initial issuance requires DNS and the assigned API before running the certificate hook", async (t) => {
  const { run, checks, target, setProof } = await fixture(t);
  const proof = (await run("challenge", "hall")).split(" ")[2];
  const calls = [];
  checks.issue = async (domain) => {
    calls.push(domain);
  };
  setProof("different");
  await assert.rejects(run("issue", "hall"), /DNS/);
  setProof(proof);
  checks.ready = async () => false;
  await assert.rejects(run("issue", "hall"), /unavailable/);
  assert.deepEqual(calls, []);
  checks.ready = async () => true;
  const good = checks.expiry;
  checks.expiry = async () => NaN;
  await assert.rejects(run("issue", "hall"), /TLS/);
  assert.equal(target(), undefined);
  checks.expiry = good;
  assert.match(await run("issue", "hall"), /active/);
  assert.deepEqual(calls, [host, host]);
  await assert.rejects(run("issue", "hall"), /pending/);
});

test("renew picks up an edge rotation, skips healthy and suspended sites, and checks hook results", async (t) => {
  const { run, checks, expiry, read, target } = await fixture(t);
  await run("verify", "hall");
  const original = read();
  let calls = 0;
  checks.issue = async () => {
    calls++;
  };
  await assert.rejects(run("renew"), /failed for hall/);
  assert.equal(read(), original);
  assert.equal(calls, 1);
  checks.issue = async (domain) => {
    calls++;
    assert.equal(domain, host);
    checks.expiry = async () => expiry + 86400000;
  };
  assert.match(await run("renew"), /Updated hall/);
  assert.equal(target(expiry).company, "hall");
  checks.expiry = async () => expiry + 86400000 * 60;
  assert.match(await run("renew"), /Updated hall/);
  assert.match(await run("renew"), /No certificates due/);
  assert.equal(calls, 2);
  await run("suspend", "hall");
  assert.match(await run("renew"), /No certificates due/);
  assert.equal(target(), undefined);
});

test("one broken provider does not prevent renewal in another company", async (t) => {
  const { run, checks, read, expiry, setProof } = await fixture(t);
  const second = "second.example.invalid";
  const next = await run("register", "second", second, "http://second:4000");
  const firstTxt = checks.txt;
  checks.txt = async (name) => (name === "_fairfirst." + second ? [[next.split(" ")[2]]] : firstTxt(name));
  checks.expiry = async () => expiry;
  checks.ready = async () => true;
  for (const id of ["hall", "second"]) await run("verify", id);
  setProof("unverified");
  checks.expiry = async () => expiry + 86400000 * 90;
  await assert.rejects(run("renew"), /failed for hall\./);
  assert.deepEqual(
    JSON.parse(read()).companies.map((c) => c.expiresAt),
    [expiry, expiry + 86400000 * 90]
  );
});

test("invalid ports, conflicting registration and private storage overlap fail before provisioning", async (t) => {
  const { run, file, read } = await fixture(t);
  const prior = process.env.COMPANY_STATE_DIR;
  t.after(() => {
    if (prior === undefined) delete process.env.COMPANY_STATE_DIR;
    else process.env.COMPANY_STATE_DIR = prior;
  });
  process.env.COMPANY_STATE_DIR = join(file, "..");
  const original = read();
  for (const port of ["80", "01234", "65536", "4400/path", "4000@host"]) {
    await assert.rejects(run("provision", "new", "new.example.invalid", port), /loopback port/);
  }
  await assert.rejects(run("provision", "new", host, "4500"), /Invalid company registry/);
  await assert.rejects(run("onboard", "new", host, "4500"), /Invalid company registry/);
  await assert.rejects(run("onboard", "new", "new.example.invalid", "4500", "private"), /Usage/);
  for (const cmd of ["status", "usage", "stage-managed", "stage-self-host"])
    await assert.rejects(run(cmd, "missing"), /Unknown company/);
  await assert.rejects(run("provision", "new", "new.example.invalid", "4500"), /private 0700/);
  assert.equal(read(), original);
});

test("shared web startup requires a valid registry and passes no private operator settings", async (t) => {
  const { file, run } = await fixture(t);
  const input = {
    COMPANY_ROUTES_FILE: file,
    MANAGED_WEB_PORT: "3481",
    COMPANY_STATE_DIR: "private",
    ORGANIZER_EMAIL: randomUUID() + "@example.invalid",
    OTP_DELIVERY_TOKEN: randomUUID(),
    SITE_CONFIG_JSON: "private"
  };
  const options = webOptions(input);
  assert.equal(options.env.COMPANY_ROUTES_FILE, file);
  assert.ok(
    !["COMPANY_STATE_DIR", "ORGANIZER_EMAIL", "OTP_DELIVERY_TOKEN"].some((key) => key in options.env)
  );
  assert.equal(options.env.SITE_CONFIG_JSON, "");
  assert.deepEqual(options.args.slice(-4), ["-H", "127.0.0.1", "-p", "3481"]);
  for (const override of [
    { COMPANY_ROUTES_FILE: "" },
    { COMPANY_ROUTES_JSON: "[]" },
    { NEXT_PUBLIC_API_BASE_URL: api },
    { MANAGED_WEB_PORT: "0" }
  ])
    assert.throws(() => webOptions({ ...input, ...override }));
  await run("register", "other", "other.example.invalid", "http://127.0.0.1:3481");
  assert.throws(() => webOptions(input), /port conflicts/);
  writeFileSync(file, "{bad data");
  assert.throws(() => webOptions(input), /registry access/);
});
