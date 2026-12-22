// Administrative access is local write access to the registry. The web service
// only needs a read-only mount of its parent directory.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { billingCommands, administerBilling } from "./subscriptions.mjs";
import { checkCloudReservations, provisionPlan as cloudPlan } from "./cloud/plan.mjs";
import { moveCommands, moveHelp } from "./move-package.mjs";
import { loopbackOrigin, manageStack } from "./company-stack.mjs";
import { randomBytes, randomUUID } from "node:crypto";
import { Resolver } from "node:dns/promises";
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { isAbsolute } from "node:path";
import { connect } from "node:tls";
import { pathToFileURL } from "node:url";
import { companyPath, parseManagedRegistry, verificationPrefix } from "@ihatestubhub/core";

const usage = [
  "Usage: npm run company -- COMMAND",
  "Hosts: init | list | onboard ID HOST PORT | status ID | usage ID [--sample idle|sale|entry]",
  "Batch: plan | apply (reads provision.private.json from COMPANY_STATE_DIR)",
  "Cloud: cloud-plan | cloud-prepare | cloud-register (reads cloud.private.json from COMPANY_STATE_DIR)",
  "DNS and TLS: challenge ID | verify ID | issue ID | renew | suspend ID | resume ID",
  "Operations: start ID | stop ID | backup ID | restore ID BACKUP | databases ID | switch ID DATABASE",
  "Host loss: checkpoint ID | recover-registry PRIVATE_BACKUP_PATH | recover-host ID BACKUP",
  "Hosting: enable-hosting ID | accounts | account ID | bill ID | bill-all | cancel-plan ID",
  "Plans: subscribe ID CODE CURRENCY PRICE_MINOR MONTHLY_EVENTS TERMS_DAYS | change-plan ID CODE CURRENCY PRICE_MINOR MONTHLY_EVENTS TERMS_DAYS",
  "Stripe sandbox: collection-on ID | collection-off ID | collection-sync ID | collection-retry ID INVOICE_UUID | collection-release ID INVOICE_UUID | collection-listen ID | collection-refund ID INVOICE_UUID | collection-studio ID",
  "Schedule: billing-run | deliver ID | reconcile ID INVOICE_UUID | billing-backup ID | billing-restore ID",
  "Invoices: settle ID INVOICE_UUID | void-invoice ID INVOICE_UUID (see docs/SUBSCRIPTIONS.md)",
  moveHelp,
  "Offline copy: stage-managed ID | stage-self-host ID",
  "Manual setup: register ID HOST API | provision ID HOST PORT",
  "Keep private settings out of arguments. See docs/MANAGED_HOSTING.md."
].join("\n");
const nonce = () => randomBytes(24).toString("hex");
const txtName = ({ host }) => verificationPrefix + host;
const txtValue = ({ challenge }) => "fairfirst-site-verification=" + challenge;
const instructions = (entry) => `${txtName(entry)} TXT ${txtValue(entry)}`;

export function certificateExpiry(host, port = 443, address = host) {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: address, port, servername: host, rejectUnauthorized: true });
    const timer = setTimeout(() => socket.destroy(new Error("TLS timeout")), 6000);
    socket.once("close", () => {
      clearTimeout(timer);
      reject(new Error("TLS connection closed before verification."));
    });
    socket.once("error", reject);
    socket.once("secureConnect", () => {
      const expiry = Date.parse(socket.getPeerCertificate().valid_to);
      socket.destroy();
      if (!socket.authorized || !Number.isFinite(expiry)) reject(new Error("Certificate rejected."));
      else resolve(expiry);
    });
  });
}

export async function companyReady({ api, id }) {
  const response = await fetch(api + companyPath(id) + "/ready", {
    redirect: "error",
    signal: AbortSignal.timeout(5000),
    cache: "no-store",
    credentials: "omit"
  });
  if (response.status !== 200) {
    await response.body?.cancel();
    return false;
  }
  return (await response.json()).status === "ready";
}

const liveChecks = {
  txt: (name) => new Resolver({ timeout: 3000, tries: 2 }).resolveTxt(name),
  expiry: certificateExpiry,
  ready: companyReady,
  issue: runCertificateHook
};

export async function runCertificateHook(host) {
  const hook = process.env.COMPANY_CERTIFICATE_HOOK;
  if (!hook || !isAbsolute(hook)) throw new Error("Missing certificate hook.");
  // Operator-owned executable. Only the validated hostname is passed as an argument.
  await promisify(execFile)(hook, [host], {
    timeout: 120000,
    killSignal: "SIGKILL",
    env: { PATH: process.env.PATH, HOME: process.env.HOME }
  });
}

async function verifyDns(entry, checks) {
  const records = await checks.txt(txtName(entry)).catch(() => []);
  if (!records.some((parts) => parts.join("") === txtValue(entry)))
    throw new Error("DNS verification failed. Check the current TXT challenge.");
}

async function activate(entry, checks) {
  await verifyDns(entry, checks);
  const expiresAt = await checks.expiry(entry.host).catch(() => NaN);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now())
    throw new Error("TLS verification failed. Check the certificate, hostname and expiry.");
  if (!(await checks.ready(entry).catch(() => false))) throw new Error("Scoped company API is unavailable.");
  return { ...entry, status: "active", verifiedAt: Date.now(), expiresAt };
}

// Issue or renew only after ownership and scoped API checks. The hook must
// install the certificate. Its exit code alone never activates a route.
async function issueCertificate(entry, checks) {
  await verifyDns(entry, checks);
  if (!(await checks.ready(entry).catch(() => false))) throw new Error("Scoped company API is unavailable.");
  try {
    await checks.issue(entry.host);
  } catch {
    throw new Error("Certificate hook failed. Check COMPANY_CERTIFICATE_HOOK.");
  }
  return activate(entry, checks);
}

const renewalWindow = 30 * 24 * 60 * 60 * 1000;
async function renew(file, registry, checks) {
  const failed = [];
  const renewed = [];
  for (const [i, entry] of registry.companies.entries()) {
    if (entry.status !== "active" || entry.expiresAt > Date.now() + renewalWindow) continue;
    try {
      // Managed edges may already have rotated the certificate. Check before requesting issuance.
      await verifyDns(entry, checks);
      const expiry = await checks.expiry(entry.host).catch(() => NaN);
      const next =
        expiry > Math.max(entry.expiresAt, Date.now())
          ? await activate(entry, checks)
          : await issueCertificate(entry, checks);
      if (next.expiresAt <= entry.expiresAt) throw new Error("No newer certificate.");
      const updated = { ...registry, companies: [...registry.companies] };
      updated.companies[i] = next;
      saveRegistry(file, updated);
      registry = updated;
      renewed.push(entry.id);
    } catch {
      failed.push(entry.id);
    }
  }
  if (failed.length)
    throw new Error(
      "Certificate renewal failed for " + failed.join(", ") + ". Successful updates were saved."
    );
  return renewed.length ? "Updated " + renewed.join(", ") : "No certificates due.";
}

function readRegistry(file) {
  let raw;
  try {
    raw = readFileSync(file, "utf8");
  } catch {
    throw new Error("Cannot read company registry. Initialize it first.");
  }
  return parseManagedRegistry(raw);
}

function saveRegistry(file, registry) {
  const json = JSON.stringify(registry, null, 2) + "\n";
  parseManagedRegistry(json);
  const temporary = file + "." + randomUUID();
  let fd;
  try {
    fd = openSync(temporary, "wx", 0o600);
    writeFileSync(fd, json);
    fsyncSync(fd);
    renameSync(temporary, file);
  } finally {
    if (fd !== undefined) {
      closeSync(fd);
      try {
        unlinkSync(temporary);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
  }
}

function summary(entry) {
  const { id, host, status } = entry;
  if (status !== "active") return [id, host, status].join("\t");
  return [
    id,
    host,
    entry.expiresAt <= Date.now() ? "expired" : status,
    new Date(entry.expiresAt).toISOString()
  ].join("\t");
}

function find(registry, id) {
  const entry = registry.companies.find((item) => item.id === id);
  if (!entry) throw new Error("Unknown company.");
  return entry;
}

export function lockedCompany(file, company, action) {
  return lockedRegistry(file, (registry) => action(find(registry, company)));
}

// Synchronous registry work only. Never hold this lock during a batch build.
function lockedRegistry(file, action) {
  const release = acquire(file + ".lock");
  try {
    return action(readRegistry(file));
  } finally {
    release();
  }
}

export function acquire(lock) {
  let fd;
  try {
    fd = openSync(lock, "wx", 0o600);
  } catch {
    throw new Error("Registry is locked or unwritable. Check the directory and retry.");
  }
  return () => {
    closeSync(fd);
    unlinkSync(lock);
  };
}

export async function administer(file, args, checks = liveChecks) {
  const [command, id, host, api] = args;
  if (command === "--help" && args.length === 1) return usage;
  const counts = {
    ...billingCommands,
    "collection-on": 2,
    "collection-sync": 2,
    "collection-retry": 3,
    "collection-release": 3,
    "collection-listen": 2,
    "collection-refund": 3,
    "collection-studio": 2,
    "billing-run": 1,
    deliver: 2,
    "enable-hosting": 2,
    onboard: 4,
    status: 2,
    usage: host === "--sample" && ["idle", "sale", "entry"].includes(api) ? 4 : 2,
    ...Object.fromEntries(moveCommands.map((name) => [name, name === "move-prepare" ? 2 : 3])),
    "stage-managed": 2,
    "stage-self-host": 2,
    "cloud-plan": 1,
    "cloud-prepare": 1,
    "cloud-register": 1,
    plan: 1,
    apply: 1,
    provision: 4,
    start: 2,
    stop: 2,
    backup: 2,
    checkpoint: 2,
    "recover-registry": 2,
    "recover-host": 3,
    restore: 3,
    databases: 2,
    switch: 3,
    issue: 2,
    renew: 1,
    init: 1,
    list: 1,
    register: 4,
    challenge: 2,
    verify: 2,
    suspend: 2,
    resume: 2
  };
  if (!Object.hasOwn(counts, command) || args.length !== counts[command]) throw new Error(usage);
  if (!file || !isAbsolute(file))
    throw new Error("Set COMPANY_ROUTES_FILE to an absolute path in a private directory.");
  if (command === "list")
    return readRegistry(file).companies.map(summary).join("\n") || "No companies registered.";
  if (command === "challenge") return instructions(find(readRegistry(file), id));

  const lock = file + ".lock";
  const collection = command.startsWith("collection-") && command !== "collection-off";
  const cloud = command.startsWith("cloud-");
  if (cloud || command === "plan" || command === "apply") {
    const provisionPlan = cloud ? cloudPlan : (await import("./company-plan.mjs")).provisionPlan;
    // Reserve additions while permitting unrelated emergency suspensions,
    // billing writes and renewals. Publish against the latest registry.
    const release = ["plan", "cloud-plan"].includes(command) ? undefined : acquire(file + ".provision.lock");
    try {
      const registry = lockedRegistry(file, (current) => current);
      const publish = (entry) =>
        lockedRegistry(file, (current) => {
          current.companies.push(entry);
          saveRegistry(file, current);
        });
      return await provisionPlan(file, registry, command, checks.ready, publish, checks.provision);
    } finally {
      release?.();
    }
  }
  if (command === "billing-run" || command === "deliver" || collection) {
    const { runBilling } = await import("./billing-run.mjs");
    // Release the registry lock during relay and provider calls. Re-open
    // the account under lock before submitting or recording a result.
    const locked = (company, action) => lockedCompany(file, company, action);
    const registry = readRegistry(file);
    const scheduled = command === "billing-run";
    const ids = scheduled ? registry.companies.map((entry) => entry.id) : [find(registry, id).id];
    if (command === "collection-studio") {
      try {
        const { startStudio } = await import("./collection-studio.mjs");
        return await startStudio(file, id, locked);
      } catch {
        throw new Error("Check the private sandbox route, organizer login, build and loopback port.");
      }
    }
    if (command === "collection-listen") {
      const { listen } = await import("./hosting-callbacks.mjs");
      try {
        return await listen(file, id, locked);
      } catch {
        throw new Error("Check the hosting sandbox, callback secret and loopback listener port.");
      }
    }
    const release = acquire(file + ".billing.lock");
    try {
      if (collection) {
        try {
          const { collector, sandboxProvider } = await import("./hosting-stripe.mjs");
          const client = collector(file, id, locked, checks.hostingProvider ?? sandboxProvider(), checks.now);
          if (command === "collection-on") {
            await client.enable();
            return "Sandbox collection enabled for the approved plan. Review account before billing-run.";
          }
          const invoiceId = args[2];
          if (args.length === 3 && !invoiceId) throw new Error();
          const statuses = await client.sync(command.slice("collection-".length), invoiceId);
          return JSON.stringify({ company: id, statuses });
        } catch {
          throw new Error(
            "Sandbox collection incomplete. Check the isolated test account, invoice and authorization. Run collection-sync before retrying."
          );
        }
      }
      return await runBilling(file, ids, scheduled, locked, checks.now, checks.hostingProvider);
    } finally {
      release();
    }
  }
  // Serialize all writes, including the verification window. Never apply a
  // successful check to a changed or suspended route.
  const release = acquire(lock);
  try {
    if (command === "recover-registry") {
      const { recoverRegistry } = await import("./operator-recovery.mjs");
      return recoverRegistry(file, id);
    }
    if (command === "init") {
      const initial = openSync(file, "wx", 0o600);
      try {
        writeFileSync(initial, '{"version":1,"companies":[]}\n');
      } finally {
        closeSync(initial);
      }
      return "Initialized an empty registry.";
    }
    const registry = readRegistry(file);
    if (Object.hasOwn(billingCommands, command))
      return administerBilling(file, registry.companies, args, checks.now?.() ?? Date.now());
    if (command === "renew") return await renew(file, registry, checks);
    if (["register", "provision", "onboard"].includes(command) && existsSync(file + ".provision.lock"))
      throw new Error("A company batch is running. Retry registration after it finishes.");
    if (command === "provision" || command === "onboard") {
      const entry = { id, host, api: loopbackOrigin(api), status: "pending", challenge: nonce() };
      registry.companies.push(entry);
      parseManagedRegistry(JSON.stringify(registry));
      checkCloudReservations(file, [entry]);
      if (command === "onboard") {
        const { onboard } = await import("./managed-hosting.mjs");
        await onboard(file, entry, checks.ready);
      } else await manageStack(file, entry, command, undefined, checks.ready);
      saveRegistry(file, registry);
      if (command === "onboard")
        return [
          "Private stack ready. The domain is pending.",
          "Publish this DNS record and configure HTTPS at the shared web service.",
          instructions(entry),
          "Run npm run company -- verify " + id + " then npm run company -- status " + id + "."
        ].join("\n");
      return instructions(entry);
    }
    if (command === "register") {
      const entry = { id, host, api, status: "pending", challenge: nonce() };
      registry.companies.push(entry);
      parseManagedRegistry(JSON.stringify(registry));
      checkCloudReservations(file, [entry]);
      saveRegistry(file, registry);
      return instructions(entry);
    }
    const current = find(registry, id);
    if (command === "status" || command === "usage") {
      const { inspectCompany } = await import("./managed-hosting.mjs");
      return await inspectCompany(file, current, command, checks.ready, api);
    }
    // A candidate may be healthy during private verification. Keep the route
    // closed even for a CLI process without access to the private stack.
    const barrier = file + "." + id + ".move";
    if (["verify", "issue", "resume"].includes(command) && existsSync(barrier))
      throw new Error("Finish or roll back the migration before enabling this route.");
    if (command === "checkpoint" || command === "recover-host") {
      const { recoverCompany } = await import("./operator-recovery.mjs");
      return await recoverCompany(file, current, command, host);
    }
    if (moveCommands.includes(command)) {
      const { moveCompany } = await import("./server-migration.mjs");
      return await moveCompany(file, current, command, host, checks.ready, barrier);
    }
    if (command === "stage-managed" || command === "stage-self-host") {
      const { stageMove } = await import("./hosting-migration.mjs");
      return await stageMove(file, current, command);
    }
    let next;
    if (["enable-hosting", "start", "stop", "backup", "restore", "switch", "databases"].includes(command))
      return await manageStack(file, current, command, host, checks.ready);
    if (command === "issue") {
      if (current.status !== "pending")
        throw new Error("Only pending registrations can request initial issuance.");
      next = await issueCertificate(current, checks);
    } else if (command === "suspend") {
      if (current.status === "suspended") throw new Error("Already suspended.");
      next = { id, host: current.host, api: current.api, status: "suspended", challenge: nonce() };
    } else {
      if ((command === "resume") !== (current.status === "suspended"))
        throw new Error("Use resume for suspended sites and verify for other sites.");
      next = await activate(current, checks);
    }
    registry.companies[registry.companies.indexOf(current)] = next;
    saveRegistry(file, registry);
    return summary(next);
  } finally {
    release();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.env.COMPANY_ROUTES_JSON?.trim()) throw new Error("Choose only one company registry source.");
    console.log(await administer(process.env.COMPANY_ROUTES_FILE, process.argv.slice(2)));
  } catch (error) {
    // Filesystem errors may contain local paths. Upstream errors can expose URLs.
    console.error(
      error.code === "EEXIST"
        ? "Registry already exists."
        : error.code
          ? "Unable to update the registry."
          : error.message
    );
    process.exitCode = 1;
  }
}
