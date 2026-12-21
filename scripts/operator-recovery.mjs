// Called under the company registry lock. Keep the public registry closed
// while restoring a managed installation to a new local Docker engine.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseManagedRegistry } from "@ihatestubhub/core";
import { loadAccount } from "./billing-store.mjs";
import {
  backup, clearSignIn, directoryFor, dockerFor, localDocker, openState, readPrivate,
  relayCertificate, restore, saveInstance, settings, sql, writePrivate
} from "./company-stack.mjs";
import { inventory, requireStopped } from "./hosting-migration.mjs";
import { digest } from "./move-package.mjs";

function idle(file) {
  if ([".provision.lock", ".billing.lock"].some(suffix => existsSync(file + suffix)))
    throw new Error("Stop provisioning and billing before host recovery.");
}

export function recoverRegistry(file, source) {
  idle(file);
  const saved = parseManagedRegistry(JSON.stringify(readPrivate(source)));
  const companies = saved.companies.map(({ id, host, api, status }) => ({
    id, host, api,
    status: status === "pending" ? "pending" : "suspended",
    challenge: randomBytes(24).toString("hex")
  }));
  const json = JSON.stringify({ version: 1, companies }, null, 2) + "\n";
  parseManagedRegistry(json);
  writeFileSync(file, json, { flag: "wx", mode: 0o600, flush: true });
  return "Registry recovered with fresh challenges. All routes are closed.";
}

// Include claims made just before an interrupted ledger commit. Losing a
// reservation would allow the same receipt to settle another company's invoice.
function reservations(dir, project, receipts) {
  const root = dirname(dir);
  const claims = new Map();
  for (const name of readdirSync(root).sort()) {
    const key = /^receipt-([a-f0-9]{64})\.private\.json$/.exec(name)?.[1];
    if (!key) continue;
    const claim = readPrivate(join(root, name));
    if (claim.project === project) claims.set(key, claim.invoiceId);
  }
  for (const [invoice, key] of Object.entries(receipts)) {
    if (claims.get(key) !== invoice) throw new Error("Missing or mismatched receipt reservation.");
  }
  return [...claims];
}

export function privateFingerprint(file, entry, dir, state) {
  const { book } = loadAccount(file, entry);
  const delivery = join(dir, "billing-delivery.private.json");
  const head = join(dir, "billing-head.private.json");
  return digest(JSON.stringify({
    state, settings: settings(dir), ca: relayCertificate(dir)?.fingerprint256,
    delivery: existsSync(delivery) ? readPrivate(delivery) : null,
    head: existsSync(head) ? readPrivate(head) : null,
    book, claims: reservations(dir, state.project, book.receipts)
  }));
}

function checkpointPath(dir, key) {
  if (!/^[a-f0-9]{24}$/.test(key)) throw new Error("Invalid checkpoint ID.");
  return join(dir, key + ".checkpoint.private.json");
}

export function checkSnapshot(dir, key, fingerprint) {
  const record = readPrivate(checkpointPath(dir, key));
  if (record?.version !== 1 || record.key !== key || record.privateState !== fingerprint ||
      record.archive !== digest(JSON.stringify(readPrivate(join(dir, key + ".dump.json")))) ||
      ![record.full, record.durable].every(value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value)))
    throw new Error("Checkpoint mismatch. Use the matching private files, ledger and backup.");
  return record;
}

async function checkpoint(file, entry, dir, state, fingerprint) {
  const compose = dockerFor(state, dir);
  requireStopped({ state, compose }, entry.id);
  compose(["start", "--wait", "postgres"]);
  try {
    const full = digest(inventory(compose, state.current));
    const key = await backup(compose, state, dir);
    const durable = digest(inventory(compose, state.current, true));
    if (full !== digest(inventory(compose, state.current)) ||
        fingerprint !== privateFingerprint(file, entry, dir, openState(dir, entry, false)))
      throw new Error("Company changed during backup. Stop writers and repeat the checkpoint.");
    writePrivate(checkpointPath(dir, key), {
      version: 1, key, full, durable, privateState: fingerprint,
      archive: digest(JSON.stringify(readPrivate(join(dir, key + ".dump.json"))))
    });
    return key;
  } finally {
    compose(["stop", "postgres"]);
  }
}

function initializeReplacement(compose, state) {
  const name = state.project + "_company_data";
  let volumes;
  try {
    volumes = execFileSync("docker", ["volume", "ls", "-q", "--filter", "name=" + name], {
      env: localDocker(), encoding: "utf8", stdio: "pipe", timeout: 15000
    });
  } catch {
    throw new Error("Cannot verify replacement storage. Check the local Docker engine.");
  }
  if (volumes.split(/\s+/).includes(name) || compose(["ps", "--all", "--quiet"]))
    throw new Error("Recovery requires an unused project and empty storage.");
  // A build failure should leave storage untouched. Keep all maintenance
  // workers offline until the operator has reconciled the restored data.
  compose(["build", "api"]);
  compose(["up", "--wait", "-d", "postgres"]);
  if (sql(compose, "postgres",
    "SELECT 1 FROM pg_database WHERE NOT datistemplate AND datname <> 'postgres' " +
    "UNION ALL SELECT 1 FROM pg_roles WHERE rolname='ticket_app';"))
    throw new Error("Replacement storage is not empty.");
  sql(compose, "postgres", "CREATE ROLE ticket_app LOGIN PASSWORD '" + state.credentials.APP_PASSWORD + "';");
}

export async function recoverCompany(file, entry, command, key) {
  idle(file);
  if (entry.status === "active") throw new Error("Suspend the company before host recovery.");
  const dir = directoryFor(file, entry.id, false);
  const state = openState(dir, entry, false);
  if (!state.initialized || !state.hostingVersion || state.move || existsSync(file + "." + entry.id + ".move"))
    throw new Error("Use an initialized managed stack with no migration in progress.");
  const fingerprint = privateFingerprint(file, entry, dir, state);
  if (command === "checkpoint") return checkpoint(file, entry, dir, state, fingerprint);
  const record = checkSnapshot(dir, key, fingerprint);
  const compose = dockerFor(state, dir);
  const database = await restore(compose, state, dir, key, {
    prepare: () => initializeReplacement(compose, state),
    verify(candidate) {
      if (digest(inventory(compose, candidate)) !== record.full)
        throw new Error("Restored inventory differs from the checkpoint.");
      clearSignIn(compose, candidate);
      if (digest(inventory(compose, candidate, true)) !== record.durable)
        throw new Error("Durable records changed while revoking credentials.");
    }
  });
  // The old server's other databases do not exist on this host.
  state.current = database;
  state.databases = [database];
  const pepper = state.identityPeppers?.[database];
  if (pepper) state.identityPeppers = { [database]: pepper };
  else delete state.identityPeppers;
  saveInstance(dir, state);
  return "Database recovered. Reconcile last writes before start. Keep routes closed until scanner checks pass.";
}
