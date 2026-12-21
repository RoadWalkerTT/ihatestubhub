// Timed, local operator loss. All business evidence and offline scan queues
// are held independently of the operator tree that is destroyed below.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seedBilling, verifyBilling } from "./disaster/billing.mjs";
import { ids, operator, protect, website } from "./disaster/host.mjs";
import { seedTickets, verifyTickets } from "./disaster/tickets.mjs";

const args = process.argv.slice(2);
const gap = args.length === 1 && args[0] === "--gap";
if (args.length && !gap) throw new Error("Usage: npm run trial:disaster [-- --gap]");
const root = realpathSync(mkdtempSync(join(tmpdir(), "ticket-recovery-")));
const cleanup = [];
const result = { scenario: gap ? "missing draft" : "current checkpoint", reopened: false };
let stage;
let interrupted = false;
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { interrupted = true; });

function step(name) {
  stage = name;
  if (interrupted) throw new Error();
  console.error("Checking " + name);
}

async function dispose() {
  let failed = false;
  while (cleanup.length) {
    try { await cleanup.pop()(); } catch { failed = true; }
  }
  if (failed) throw new Error("Cleanup failed.");
}

function revision(site) {
  return Number(site.sql("SELECT revision FROM site_state WHERE id=1;"));
}

async function draft(site, token, from) {
  await site.call("/api/organizer/site", {
    token, body: { action: "save", revision: from, config: { site: { title: site.id + " draft " + (from + 1) } } }
  });
  assert.equal(revision(site), from + 1);
}

async function rehearse() {
  const source = operator(join(root, "source"), cleanup);
  await source.run("init");
  const projects = {}, tickets = {}, keys = {}, last = {};
  for (const id of ids) {
    step("provision " + id);
    projects[id] = await source.provision(id);
    step("sale and entry " + id);
    const site = source.site(id);
    tickets[id] = await seedTickets(site);
    await draft(site, tickets[id].admin.token, 0);
  }
  step("billing and suspension");
  const billing = await seedBilling(source.run, ids, source.file);
  await source.run("suspend", "south");
  await source.run("suspend", "north");
  for (const id of ids) {
    step("checkpoint " + id);
    await source.run("stop", id);
    keys[id] = await source.run("checkpoint", id);
    await assert.rejects(source.run("recover-host", id, keys[id]), /unused project/);
    await source.run("start", id);
  }
  await source.activate("north", "resume");
  const before = await website(source, cleanup);
  await before("north", 200);
  await before("south", 421);
  step("protected copy");
  const unpack = protect(source, keys, join(root, "protected.bin"));
  const checkpoint = Object.fromEntries(ids.map(id => [id, source.site(id).fingerprint()]));
  if (gap) await draft(source.site("north"), tickets.north.admin.token, 1);
  for (const id of ids) {
    const site = source.site(id);
    last[id] = { inventory: site.fingerprint(), revision: revision(site) };
  }
  await before("north", 200);
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  step("operator loss");
  await dispose();
  rmSync(source.root, { recursive: true });
  assert.ok(!existsSync(source.root));
  result.teardownMs = elapsed();

  step("closed registry");
  const replacement = operator(join(root, "replacement"), cleanup);
  await replacement.run("recover-registry", unpack(replacement));
  const after = await website(replacement, cleanup);
  for (const id of [...ids, "unknown"]) await after(id, 421);
  for (const id of ids) {
    step("fresh storage " + id);
    replacement.track(id, projects[id]);
    await replacement.run("recover-host", id, keys[id]);
    assert.match(await replacement.run("databases", id), /^recovery_[a-f0-9]{24} \(selected\)$/);
    await after(id, 421);
  }
  result.storageReadyMs = elapsed();
  step("last acknowledged writes");
  const differences = [];
  for (const id of ids) {
    const site = replacement.site(id);
    site.assertStorageOnly();
    const recovered = revision(site);
    const actual = site.fingerprint();
    // A known missing edit must never mask an unrelated data change.
    assert.ok(actual === checkpoint[id]);
    const matches = actual === last[id].inventory;
    if (!matches || recovered !== last[id].revision)
      differences.push({ company: id, expected: last[id].revision, recovered, matches });
  }
  result.draftDifferences = differences;
  if (differences.length) {
    assert.ok(gap);
    assert.deepEqual(differences, [{ company: "north", expected: 2, recovered: 1, matches: false }]);
    await after("north", 421);
    await after("south", 421);
    result.detectedMs = elapsed();
    result.lostWrites = 1;
    return;
  }
  assert.ok(!gap);
  step("invoice and receipt reconciliation");
  result.billing = await verifyBilling(replacement.run, ids, billing, replacement.file);
  step("private startup");
  for (const id of ids) {
    await replacement.run("start", id);
    assert.ok(replacement.site(id).fingerprint() === checkpoint[id]);
    await after(id, 421);
  }
  result.privateReadyMs = elapsed();
  result.companies = {};
  for (const id of ids) {
    step("ownership and scanner replay " + id);
    result.companies[id] = await verifyTickets(replacement.site(id), tickets[id]);
    await after(id, 421);
  }
  result.lostWrites = 0;
  step("verified reopening");
  await assert.rejects(replacement.run("resume", "north"), /DNS verification failed/);
  await after("north", 421);
  await replacement.activate("north", "resume");
  await after("north", 200);
  result.downtimeMs = elapsed();
  result.reopened = true;
  await after("south", 421);
  await after("unknown", 421);
}

try {
  await rehearse();
  if (interrupted) throw new Error();
} catch (error) {
  // No raw errors, paths, SQL, backup handles, receipt details or ticket data.
  const frames = [...(error.stack ?? "").matchAll(/scripts\/(?:disaster\/)?([a-z-]+\.mjs:\d+)/g)];
  result.failure = { stage, at: frames.slice(0, 4).map(m => m[1]) };
  process.exitCode = 1;
} finally {
  try {
    await dispose();
    rmSync(root, { recursive: true, force: true });
    result.cleaned = true;
  } catch {
    result.cleaned = false;
    process.exitCode = 1;
  }
  console.log(JSON.stringify(result));
}
