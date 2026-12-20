import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { companyUpstream, managedCompanyRoutes } from "@ihatestubhub/core";
import { administer } from "./company-admin.mjs";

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
