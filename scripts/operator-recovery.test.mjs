import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync,
  statSync, symlinkSync, unlinkSync, writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { managedCompanyRoutes } from "@ihatestubhub/core";
import { administer } from "./company-admin.mjs";
import {
  directoryFor, hostingDirectory, openState, readPrivate, restore, saveInstance, writePrivate
} from "./company-stack.mjs";
import { digest } from "./move-package.mjs";
import { checkSnapshot, privateFingerprint } from "./operator-recovery.mjs";

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "operator-recovery-")));
  const original = { COMPANY_STATE_DIR: process.env.COMPANY_STATE_DIR, DOCKER_HOST: process.env.DOCKER_HOST };
  t.after(() => {
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(root, { recursive: true, force: true });
  });
  // Fail locally even if a regression reaches Docker before rejecting the input.
  process.env.DOCKER_HOST = "disabled";
  process.env.COMPANY_STATE_DIR = join(root, "state");
  mkdirSync(process.env.COMPANY_STATE_DIR, { mode: 0o700 });
  const file = join(root, "registry", "companies.local.json");
  mkdirSync(dirname(file), { mode: 0o700 });
  const source = join(root, "registry.private.json");
  const companies = ["active", "suspended", "pending"].map((status, index) => ({
    id: ["hall", "club", "park"][index],
    status,
    host: status + ".example.invalid",
    api: "http://127.0.0.1:" + (4300 + index),
    challenge: randomBytes(24).toString("hex"),
    ...(status === "active" && { verifiedAt: Date.now(), expiresAt: Date.now() + 3600000 })
  }));
  writePrivate(source, { version: 1, companies });
  const proofs = new Map(companies.map(row => ["_fairfirst." + row.host, row.challenge]));
  const run = (...args) => administer(file, args, {
    txt: async name => [["fairfirst-site-verification=" + proofs.get(name)]],
    expiry: async () => Date.now() + 3600000,
    ready: async () => true
  });
  return { file, source, companies, proofs, run };
}

function stack(t) {
  const fixtureData = fixture(t);
  const { file, companies } = fixtureData;
  writePrivate(file, { version: 1, companies });
  const entry = companies[1];
  const dir = directoryFor(file, entry.id);
  const state = openState(dir, entry, true);
  state.initialized = true;
  hostingDirectory(dir, state);
  state.hostingVersion = 1;
  saveInstance(dir, state);
  const fingerprint = () => privateFingerprint(file, entry, dir, state);
  return { ...fixtureData, entry, dir, state, fingerprint };
}

test("recovered routes stay closed and require fresh DNS proof for every company", async t => {
  const { file, source, companies, proofs, run } = fixture(t);
  await run("recover-registry", source);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(managedCompanyRoutes(readFileSync(file, "utf8")).size, 0);
  const recovered = readPrivate(file).companies;
  assert.equal(new Set(recovered.map(row => row.challenge)).size, companies.length);
  for (const [i, { id, host, api, status, challenge }] of companies.entries()) {
    const next = recovered[i];
    assert.deepEqual(next, {
      id, host, api, status: status === "active" ? "suspended" : status, challenge: next.challenge
    });
    assert.notEqual(next.challenge, challenge);
    await assert.rejects(run(status === "pending" ? "verify" : "resume", id), /DNS/);
  }
  assert.deepEqual(readPrivate(file).companies, recovered);
  assert.deepEqual(readPrivate(source).companies, companies);
  proofs.set("_fairfirst." + recovered[0].host, recovered[0].challenge);
  await run("resume", recovered[0].id);
  assert.equal(managedCompanyRoutes(readFileSync(file, "utf8")).size, 1);
});

test("registry recovery rejects unsafe sources and never overwrites an existing registry", async t => {
  const { file, source, companies, run } = fixture(t);
  const link = source + ".link";
  symlinkSync(source, link);
  await assert.rejects(run("recover-registry", link), /non-private/);
  chmodSync(source, 0o644);
  await assert.rejects(run("recover-registry", source), /non-private/);
  writePrivate(source, { version: 1, companies: [...companies, companies[0]] });
  await assert.rejects(run("recover-registry", source), /Invalid company registry/);
  assert.equal(existsSync(file), false);
  writePrivate(source, { version: 1, companies });
  await run("init");
  const before = readFileSync(file, "utf8");
  await assert.rejects(run("recover-registry", source), { code: "EEXIST" });
  assert.equal(readFileSync(file, "utf8"), before);
  assert.equal(existsSync(file + ".lock"), false);
});

const key = randomBytes(12).toString("hex");
const operations = id => [["checkpoint", id], ["recover-host", id, key]];

test("recovery commands require exact arguments and respect operator locks", async t => {
  const { file, source, run } = fixture(t);
  for (const args of [["checkpoint"], ["recover-host", "park"], ["recover-registry", source, "force"]])
    await assert.rejects(run(...args), /Usage:/);
  const locks = [".lock", ".billing.lock", ".provision.lock"];
  for (const suffix of locks) {
    writePrivate(file + suffix, {});
    await assert.rejects(run("recover-registry", source), /locked|provisioning/);
    assert.equal(existsSync(file), false);
    unlinkSync(file + suffix);
  }
  await run("recover-registry", source);
  for (const suffix of locks) {
    writePrivate(file + suffix, {});
    for (const args of operations("park")) await assert.rejects(run(...args), /locked|provisioning/);
    unlinkSync(file + suffix);
  }
});

test("active routes, migration barriers and uninitialized stacks prevent both recovery operations", async t => {
  const { file, entry, dir, state, run } = stack(t);
  for (const args of operations("hall")) await assert.rejects(run(...args), /Suspend/);
  const barrier = file + "." + entry.id + ".move";
  writePrivate(barrier, {});
  for (const args of operations(entry.id)) await assert.rejects(run(...args), /migration/);
  unlinkSync(barrier);
  for (const change of [{ move: { phase: "sent" } }, { initialized: false }, { hostingVersion: undefined }]) {
    saveInstance(dir, { ...state, ...change });
    for (const args of operations(entry.id)) await assert.rejects(run(...args), /initialized managed/);
  }
  saveInstance(dir, { ...state, api: "http://127.0.0.1:4900" });
  for (const args of operations(entry.id)) await assert.rejects(run(...args), /does not match/);
  assert.equal(existsSync(file + ".lock"), false);
});

test("host recovery binds the checkpoint to its key, manifest, settings and billing ledger", async t => {
  const { entry, dir, run, fingerprint } = stack(t);
  const manifest = { company: entry.id, digest: digest("archive") };
  const path = join(dir, key + ".dump.json");
  const checkpoint = join(dir, key + ".checkpoint.private.json");
  const record = {
    version: 1, key, privateState: fingerprint(), archive: digest(JSON.stringify(manifest)),
    full: digest("rows"), durable: digest("durable rows")
  };
  writePrivate(path, manifest);
  writePrivate(checkpoint, record);
  assert.deepEqual(checkSnapshot(dir, key, fingerprint()), record);
  const recover = () => run("recover-host", entry.id, key);
  await assert.rejects(run("recover-host", entry.id, "../other"), /Invalid checkpoint/);
  for (const change of [
    { key: randomBytes(12).toString("hex") },
    { full: "" },
    { durable: null },
    { full: [record.full] },
    { durable: [record.durable] }
  ]) {
    writePrivate(checkpoint, { ...record, ...change });
    await assert.rejects(recover(), /Checkpoint mismatch/);
  }
  writePrivate(checkpoint, record);
  writePrivate(path, { ...manifest, company: "other" });
  await assert.rejects(recover(), /Checkpoint mismatch/);
  writePrivate(path, manifest);
  const settings = join(dir, "settings.private.json");
  writePrivate(settings, { PAYMENT_PROVIDER: "mock" });
  await assert.rejects(recover(), /Checkpoint mismatch/);
  unlinkSync(settings);
  assert.equal(fingerprint(), record.privateState);
  await run("subscribe", entry.id, "small", "USD", "1900", "4", "7");
  await assert.rejects(recover(), /Checkpoint mismatch/);
  assert.deepEqual(readPrivate(checkpoint), record);
});

test("recovery accounts for interrupted receipt claims and rejects missing settlement bindings", async t => {
  const { entry, dir, state, run, fingerprint } = stack(t);
  const { invoices } = JSON.parse(await run("subscribe", entry.id, "small", "USD", "1900", "4", "7"));
  const invoiceId = invoices[0].id;
  const reference = randomUUID();
  const claim = join(dirname(dir), "receipt-" + digest(JSON.stringify(reference)) + ".private.json");
  const before = fingerprint();
  writePrivate(claim, { project: state.project, invoiceId });
  assert.notEqual(fingerprint(), before);
  writePrivate(join(dir, "receipt.private.json"), {
    company: entry.id, invoiceId, amountMinor: 1900, currency: "USD", reference
  });
  await run("reconcile", entry.id, invoiceId);
  assert.doesNotThrow(fingerprint);
  writePrivate(claim, { project: state.project, invoiceId: randomUUID() });
  assert.throws(fingerprint, /receipt reservation/);
  unlinkSync(claim);
  assert.throws(fingerprint, /receipt reservation/);
});

test("a corrupt dump cannot initialize replacement storage", async t => {
  const { dir, state } = stack(t);
  const dump = join(dir, key + ".dump");
  writePrivate(dump + ".json", { company: state.id, digest: digest("archive") });
  writeFileSync(dump, "corrupt", { mode: 0o600 });
  const unexpected = () => assert.fail("storage accessed before dump verification");
  await assert.rejects(restore(unexpected, state, dir, key, { prepare: unexpected }), /checksum/);
});
