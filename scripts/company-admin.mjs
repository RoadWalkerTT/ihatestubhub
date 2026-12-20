// Administrative access is local write access to the registry. The web service
// only needs a read-only mount of its parent directory.
import { randomBytes, randomUUID } from "node:crypto";
import { Resolver } from "node:dns/promises";
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { connect } from "node:tls";
import { pathToFileURL } from "node:url";
import { companyPath, parseManagedRegistry, verificationPrefix } from "@ihatestubhub/core";

const usage =
  "Usage: npm run company -- init | list | register ID HOST API | challenge ID | verify ID | suspend ID | resume ID";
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
  ready: companyReady
};

async function activate(entry, checks) {
  const records = await checks.txt(txtName(entry)).catch(() => []);
  if (!records.some((parts) => parts.join("") === txtValue(entry)))
    throw new Error("DNS verification failed. Check the current TXT challenge.");
  const expiresAt = await checks.expiry(entry.host).catch(() => NaN);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now())
    throw new Error("TLS verification failed. Check the certificate, hostname and expiry.");
  if (!(await checks.ready(entry).catch(() => false))) throw new Error("Scoped company API is unavailable.");
  return { ...entry, status: "active", verifiedAt: Date.now(), expiresAt };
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

export async function administer(file, args, checks = liveChecks) {
  const [command, id, host, api] = args;
  const counts = { init: 1, list: 1, register: 4, challenge: 2, verify: 2, suspend: 2, resume: 2 };
  if (!Object.hasOwn(counts, command) || args.length !== counts[command]) throw new Error(usage);
  if (!file || !isAbsolute(file))
    throw new Error("Set COMPANY_ROUTES_FILE to an absolute path in a private directory.");
  if (command === "list")
    return readRegistry(file).companies.map(summary).join("\n") || "No companies registered.";
  if (command === "challenge") return instructions(find(readRegistry(file), id));

  // Serialize all writes, including the verification window. Never apply a
  // successful check to a changed or suspended route.
  const lock = file + ".lock";
  let fd;
  try {
    fd = openSync(lock, "wx", 0o600);
  } catch {
    throw new Error("Registry is locked or unwritable. Check the directory and retry.");
  }
  try {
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
    if (command === "register") {
      const entry = { id, host, api, status: "pending", challenge: nonce() };
      registry.companies.push(entry);
      saveRegistry(file, registry);
      return instructions(entry);
    }
    const current = find(registry, id);
    let next;
    if (command === "suspend") {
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
    closeSync(fd);
    unlinkSync(lock);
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
