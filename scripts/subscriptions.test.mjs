import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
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
import { directoryFor, hostingDirectory, openState, saveInstance, writePrivate } from "./company-stack.mjs";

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
    privateFile: (id, name) => join(process.env.COMPANY_STATE_DIR, id, name + ".private.json"),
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

function config(company) {
  return {
    company,
    recipient: company + "@example.invalid",
    url: "https://relay.example.invalid/send",
    token: randomUUID()
  };
}

test("only opted-in companies renew, with independent retries, closed invoice filtering and stable delivery keys", async (t) => {
  const { read, run, file, set, privateFile, ledger } = await fixture(t);
  const registry = readFileSync(file, "utf8");
  const first = await read("subscribe", "north", ...plan);
  await run("subscribe", "south", ...plan);
  const north = config("north");
  const south = config("south");
  writePrivate(privateFile("north", "billing-delivery"), north);
  await assert.rejects(run("deliver", ""), /Unknown company/);
  const requests = [];
  let outage = true;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const payload = JSON.parse(init.body);
    requests.push({ url, init, payload });
    return new Response("private relay diagnostics", {
      status: outage && payload.company === "north" ? 503 : 202
    });
  });
  set("2029-01-01T00:00:00Z");
  await assert.rejects(run("billing-run"), /Billing incomplete for north\./);
  assert.equal((await read("account", "south")).invoices.length, 1);
  writePrivate(privateFile("south", "billing-delivery"), south);
  await assert.rejects(run("billing-run"), /Billing incomplete for north\./);
  const other = await read("account", "south");
  assert.equal(other.invoices.length, 2);
  assert.ok(other.invoices.every((row) => row.relayAcceptedAt));
  const pending = await read("account", "north");
  assert.equal(pending.invoices.length, 2);
  assert.ok(pending.invoices.every((row) => row.relayAcceptedAt === null));
  assert.equal(requests[0].init.headers["idempotency-key"], first.invoices[0].id);
  assert.deepEqual(requests[0].payload, requests[1].payload);
  await run("void-invoice", "north", pending.invoices[1].id);
  outage = false;
  assert.equal((await read("deliver", "north"))[0].accepted, 1);
  const count = requests.length;
  await run("billing-run");
  assert.equal(requests.length, count);
  for (const { url, init, payload } of requests) {
    const expected = payload.company === "north" ? north : south;
    assert.equal(url, expected.url);
    assert.equal(init.redirect, "error");
    assert.equal(init.headers.authorization, "Bearer " + expected.token);
    assert.equal(payload.to, expected.recipient);
    assert.equal(payload.invoice.id, init.headers["idempotency-key"]);
    assert.ok(!init.body.includes(expected.token));
    assert.doesNotMatch(init.body, /fairfirst-|receipt|credentials/);
    assert.notEqual(payload.invoice.id, pending.invoices[1].id);
  }
  assert.equal(readFileSync(file, "utf8"), registry);
  for (const text of [await run("account", "north"), readFileSync(ledger.north, "utf8")]) {
    assert.ok(!text.includes(north.token) && !text.includes(north.recipient));
  }
  assert.doesNotMatch(readFileSync(ledger.north, "utf8"), /relayAcceptedAt|receiptMatched/);
});

test("invalid delivery configuration refuses new billing and leaks no settings", async (t) => {
  const { run, read, set, privateFile } = await fixture(t);
  await run("subscribe", "north", ...plan);
  set("2029-02-01T00:00:00Z");
  const path = privateFile("north", "billing-delivery");
  const good = config("north");
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response());
  for (const change of [
    { company: "south" },
    { url: "http://relay.example.invalid/" },
    { url: good.url + "?debug=true" },
    { url: "https://user@relay.example.invalid/" },
    { recipient: "invalid\nheader" },
    { token: "short" }
  ]) {
    writePrivate(path, { ...good, ...change });
    await assert.rejects(
      run("billing-run"),
      (err) =>
        err.message.startsWith("Billing incomplete for north.") &&
        !err.message.includes(good.token) &&
        !err.message.includes(good.recipient)
    );
  }
  writePrivate(path, good);
  chmodSync(path, 0o644);
  await assert.rejects(run("deliver", "north"), /Billing incomplete/);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal((await read("account", "north")).invoices.length, 1);
});

test("delivery releases the registry lock and preserves a settlement made before acknowledgement", async (t) => {
  const { run, read, privateFile, set } = await fixture(t);
  const first = await read("subscribe", "north", ...plan);
  set("2029-01-01T00:00:00Z");
  writePrivate(privateFile("north", "billing-delivery"), config("north"));
  const { invoices } = await read("bill", "north");
  let count = 0;
  t.mock.method(globalThis, "fetch", async () => {
    count++;
    await assert.rejects(run("billing-run"), /locked/);
    await run("settle", "north", first.invoices[0].id);
    await run("void-invoice", "north", invoices[1].id);
    await run("suspend", "north");
    return new Response(null, { status: 204 });
  });
  await run("billing-run");
  const account = await read("account", "north");
  assert.equal(account.route, "suspended");
  assert.equal(account.invoices[0].status, "paid");
  assert.ok(account.invoices[0].relayAcceptedAt);
  assert.equal(account.invoices[1].relayAcceptedAt, null);
  assert.equal(count, 1);
});

test("receipt matching rejects reused references, scope and amount errors, then retries safely", async (t) => {
  const { run, read, privateFile, ledger } = await fixture(t);
  const first = (await read("subscribe", "north", ...plan)).invoices[0];
  const second = (await read("subscribe", "south", ...plan)).invoices[0];
  const ref = {
    company: "north",
    invoiceId: first.id,
    amountMinor: 1900,
    currency: "USD",
    reference: randomUUID()
  };
  const path = privateFile("north", "receipt");
  for (const change of [
    { company: "south" },
    { invoiceId: second.id },
    { currency: "EUR" },
    { amountMinor: 1899 },
    { amountMinor: 1901 },
    { reference: "" }
  ]) {
    writePrivate(path, { ...ref, ...change });
    await assert.rejects(run("reconcile", "north", first.id), /Receipt not matched/);
  }
  assert.equal((await read("account", "north")).invoices[0].status, "open");
  writePrivate(path, ref);
  const paid = await run("reconcile", "north", first.id);
  assert.equal(await run("reconcile", "north", first.id), paid);
  assert.ok(JSON.parse(paid).invoices[0].receiptMatched);
  assert.ok(!paid.includes(ref.reference));
  assert.ok(!readFileSync(ledger.north, "utf8").includes(ref.reference));
  writePrivate(path, { ...ref, reference: randomUUID() });
  await assert.rejects(run("reconcile", "north", first.id), /Receipt not matched/);
  writePrivate(privateFile("south", "receipt"), { ...ref, company: "south", invoiceId: second.id });
  await assert.rejects(run("reconcile", "south", second.id), /Receipt not matched/);
  assert.equal((await read("account", "south")).invoices[0].status, "open");
});

test("only the latest intact backup for this installation can repair a missing account without replaying mail", async (t) => {
  const { run, read, privateFile, ledger, file } = await fixture(t);
  const original = readFileSync(file, "utf8");
  await run("subscribe", "north", ...plan);
  const backup = async (id) => privateFile(id, "billing-" + (await read("billing-backup", id)).revision);
  const early = await backup("north");
  writePrivate(privateFile("north", "billing-delivery"), config("north"));
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response());
  await run("deliver", "north");
  const latest = await backup("north");
  const expected = await run("account", "north");
  assert.equal(statSync(latest).mode & 0o777, 0o600);
  assert.notEqual(early, latest);
  await assert.rejects(run("billing-restore", "north"), /Restore refused/);
  renameSync(ledger.north, ledger.north + ".lost");
  await assert.rejects(run("billing-run"), /Billing incomplete/);
  const intact = readFileSync(latest);
  copyFileSync(early, latest);
  await assert.rejects(run("billing-restore", "north"), /Restore refused/);
  assert.ok(!existsSync(ledger.north));
  writeFileSync(latest, intact);
  renameSync(ledger.south, ledger.south + ".lost");
  copyFileSync(
    latest,
    privateFile("south", "billing-" + JSON.parse(readFileSync(privateFile("north", "billing-head"), "utf8")))
  );
  writePrivate(
    privateFile("south", "billing-head"),
    JSON.parse(readFileSync(privateFile("north", "billing-head"), "utf8"))
  );
  await assert.rejects(run("billing-restore", "south"), /Restore refused/);
  assert.equal(await run("billing-restore", "north"), expected);
  assert.deepEqual(readFileSync(ledger.north), readFileSync(ledger.north + ".lost"));
  await run("billing-run");
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(readFileSync(file, "utf8"), original);
});
