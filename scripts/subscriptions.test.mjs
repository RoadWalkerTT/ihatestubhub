import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  statSync,
  renameSync,
  symlinkSync,
  realpathSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { administer } from "./company-admin.mjs";
import { directoryFor, hostingDirectory, openState, saveInstance } from "./company-stack.mjs";

const plan = ["small", "USD", "1900", "4", "7"];
async function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "hosting-")));
  const original = process.env.COMPANY_STATE_DIR;
  t.after(() => {
    if (original === undefined) delete process.env.COMPANY_STATE_DIR;
    else process.env.COMPANY_STATE_DIR = original;
    rmSync(root, { recursive: true, force: true });
  });
  process.env.COMPANY_STATE_DIR = join(root, "state");
  mkdirSync(process.env.COMPANY_STATE_DIR, { mode: 0o700 });
  mkdirSync(join(root, "registry"), { mode: 0o700 });
  const file = join(root, "registry", "companies.local.json");
  let now = Date.parse("2028-12-28T12:00:00Z");
  const run = (...args) => administer(file, args, { now: () => now });
  await run("init");
  const ledger = {};
  for (const id of ["north", "south", "external"]) {
    const host = id + ".example.invalid";
    const api = "http://" + id + ":4000";
    await run("register", id, host, api);
    if (id === "external") continue;
    const dir = directoryFor(file, id);
    const instance = openState(dir, { id, host, api }, true);
    instance.initialized = true;
    ledger[id] = join(hostingDirectory(dir, instance), "account.json");
    instance.hostingVersion = 1;
    saveInstance(dir, instance);
  }
  return {
    file,
    ledger,
    run,
    read: (...args) => run(...args).then(JSON.parse),
    set: (value) => (now = Date.parse(value))
  };
}

test("monthly invoices catch up once across the year, preserve terms and keep currencies separate", async (t) => {
  const { read, run, set, file, ledger } = await fixture(t);
  const original = readFileSync(file, "utf8");
  const first = await read("subscribe", "north", ...plan);
  assert.equal(first.invoices.length, 1);
  assert.equal(first.status, "active");
  assert.equal(first.invoices[0].period, "2028-12");
  assert.doesNotMatch(JSON.stringify(first), /fairfirst-|credentials|example.invalid|challenge/);
  assert.equal(statSync(ledger.north).mode & 0o777, 0o644);
  await assert.rejects(run("subscribe", "north", ...plan), /Already/);
  await run("change-plan", "north", "venue", "JPY", "1500", "8", "1");
  set("2029-01-04T11:59:59Z");
  assert.equal((await read("account", "north")).status, "active");
  set("2029-01-04T12:00:00Z");
  assert.equal((await read("account", "north")).status, "past_due");
  set("2029-02-01T00:00:00Z");
  const all = await read("bill-all");
  assert.deepEqual(
    all.map((row) => row.status),
    ["past_due", "unsubscribed", "unmanaged"]
  );
  assert.deepEqual(all[0].outstandingMinor, { USD: 1900, JPY: 3000 });
  const snapshot = readFileSync(ledger.north, "utf8");
  const account = await read("bill", "north");
  assert.equal(readFileSync(ledger.north, "utf8"), snapshot);
  assert.deepEqual(
    account.invoices.map((row) => row.code),
    ["small", "venue", "venue"]
  );
  assert.equal(account.invoices[1].dueAt, Date.parse("2029-02-02T00:00:00Z"));
  assert.equal((await read("settle", "north", first.invoices[0].id)).status, "active");
  await run("settle", "north", first.invoices[0].id);
  await assert.rejects(run("void-invoice", "north", first.invoices[0].id), /closed/);
  await assert.rejects(run("settle", "south", first.invoices[0].id), /Unknown invoice/);
  await run("void-invoice", "north", account.invoices[2].id);
  assert.deepEqual((await read("account", "north")).outstandingMinor, { JPY: 1500 });
  assert.equal(readFileSync(file, "utf8"), original);
});

test("cancellation skips inactive periods, never suspends a route and does not erase debt", async (t) => {
  const { read, run, set } = await fixture(t);
  const { invoices } = await read("subscribe", "north", ...plan);
  await run("change-plan", "north", ...plan);
  await run("cancel-plan", "north");
  const end = await read("cancel-plan", "north");
  assert.equal(end.renewal, null);
  assert.equal(end.plan.code, "small");
  set("2029-01-01T00:00:00Z");
  assert.equal((await read("bill", "north")).status, "canceled");
  await assert.rejects(run("change-plan", "north", ...plan), /No active/);
  set("2029-03-01T00:00:00Z");
  const again = await read("subscribe", "north", ...plan);
  assert.equal(again.status, "past_due");
  assert.deepEqual(
    again.invoices.map((row) => row.period),
    ["2028-12", "2029-03"]
  );
  assert.equal(again.route, "pending");
  await run("suspend", "north");
  const paid = await read("settle", "north", invoices[0].id);
  assert.equal(paid.status, "active");
  assert.equal(paid.route, "suspended");
  set("2028-12-01T00:00:00Z");
  await assert.rejects(run("bill", "north"), /clock/);
});

test("invalid inputs, swapped, corrupt and linked accounts fail without leaking private data or blocking healthy renewals", async (t) => {
  const { run, read, set, ledger } = await fixture(t);
  for (const args of [
    ["../invalid", ...plan.slice(1)],
    ["small", "XXX", "1", "1", "7"],
    ["small", "EUR", "1.2", "1", "5"],
    ["small", "USD", "1", "0", "1"],
    ["small", "USD", "1", "1", "366"]
  ])
    await assert.rejects(run("subscribe", "north", ...args), /whole numbers|Invalid hosting plan/);
  await run("subscribe", "south", ...plan);
  const south = readFileSync(ledger.south, "utf8");
  for (const bad of [south, JSON.stringify({ ...JSON.parse(south), company: "north" }), "broken"]) {
    writeFileSync(ledger.north, bad);
    await assert.rejects(run("account", "north"), /Hosting account unavailable/);
    await assert.rejects(run("subscribe", "north", ...plan), /Hosting account unavailable/);
    assert.equal(readFileSync(ledger.north, "utf8"), bad);
  }
  renameSync(ledger.north, ledger.north + ".bak");
  symlinkSync(ledger.south, ledger.north);
  set("2029-01-01T00:00:00Z");
  await assert.rejects(run("bill-all"), /Failed companies: north/);
  assert.equal((await read("account", "south")).invoices.length, 2);
});
