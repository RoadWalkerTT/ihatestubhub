import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { createServer } from "node:net";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  unlinkSync
} from "node:fs";
import { get } from "node:http";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseCompanyRoutes } from "@ihatestubhub/core";
import { deliveryFromEnvironment } from "../apps/api/dist/adapters/code-delivery.js";
import { staffEmail } from "../apps/api/dist/services/staff.service.js";
import {
  dockerFor,
  localDocker,
  loopbackOrigin,
  openState,
  readPrivate,
  startStack
} from "./company-stack.mjs";

const root = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const api = "http://api:4000";
const id = "venue";
const stateName = "instance.private.json";
const usage = [
  "Run npm run setup to install or resume. Use npm run setup -- status or npm run setup -- stop.",
  "Requires Node.js 22+, local Docker Compose, an HTTPS hostname and an HTTPS code delivery relay.",
  "The first run prompts for the website origin, web port, organizer inbox, relay URL and token.",
  "Keep credentials out of arguments. See docs/SELF_HOSTING.md for private environment variables."
].join("\n");
class SetupError extends Error {}

function requireSetting(ok, message) {
  if (!ok) throw new SetupError(message);
}

function outsideRepo(path) {
  const rel = relative(root, path);
  return rel === ".." || rel.startsWith(".." + sep);
}

export function privateDirectory(path, create) {
  requireSetting(isAbsolute(path), "Use an absolute SELF_HOST_DIR outside the checkout.");
  const location = resolve(path);
  requireSetting(outsideRepo(location), "Keep SELF_HOST_DIR outside the checkout.");
  if (create) mkdirSync(location, { mode: 0o700, recursive: true });
  else
    requireSetting(existsSync(location), "No installation here. Check SELF_HOST_DIR or run npm run setup.");
  const dir = realpathSync(location);
  const stat = lstatSync(location);
  requireSetting(
    outsideRepo(dir) && stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o077),
    "Use a private directory you own outside the checkout with permissions 0700. Do not use a symlink."
  );
  return dir;
}

export function installation(env) {
  const origin = env.SELF_HOST_ORIGIN;
  const url = origin && URL.parse(origin);
  requireSetting(
    url && url.protocol === "https:" && !url.port && url.origin === origin,
    "Use a complete HTTPS site origin with no path, port or trailing slash."
  );
  const host = url.hostname;
  try {
    parseCompanyRoutes(JSON.stringify([{ id, host, api }]));
  } catch {
    throw new SetupError("Use a DNS hostname for the website.");
  }
  const port = env.SELF_HOST_PORT ?? "3000";
  requireSetting(typeof port === "string", "Supply the web port as a string.");
  try {
    loopbackOrigin(port);
  } catch {
    throw new SetupError("Choose a web port between 1024 and 65535.");
  }
  const address = staffEmail.safeParse(env.ORGANIZER_EMAIL);
  requireSetting(address.success, "Enter a valid dedicated organizer email address.");
  requireSetting(
    typeof env.OTP_DELIVERY_URL === "string" && typeof env.OTP_DELIVERY_TOKEN === "string",
    "Set both the HTTPS mail relay endpoint and its private bearer token."
  );
  const mail = {
    ORGANIZER_EMAIL: address.data,
    OTP_DELIVERY_URL: env.OTP_DELIVERY_URL.trim(),
    OTP_DELIVERY_TOKEN: env.OTP_DELIVERY_TOKEN.trim()
  };
  try {
    if (!deliveryFromEnvironment(mail) || !/^[!-~]+$/.test(mail.OTP_DELIVERY_TOKEN)) throw new Error();
  } catch {
    throw new SetupError(
      "Supply an HTTPS mail relay URL without credentials or query parameters and a private bearer token."
    );
  }
  return { id, host, api, selfHost: { port, mail } };
}

function existing(dir) {
  const file = join(dir, stateName);
  requireSetting(lstatSync(file).isFile(), "The saved instance must be a regular private file.");
  const saved = readPrivate(file);
  requireSetting(
    saved?.selfHost?.mail && typeof saved.selfHost.port === "string",
    "This is not a guided installation. Use the original data directory."
  );
  const entry = installation({
    ...saved.selfHost.mail,
    SELF_HOST_ORIGIN: "https://" + saved.host,
    SELF_HOST_PORT: saved.selfHost.port
  });
  const state = openState(dir, entry, false);
  // Only the validated mail fields may reach Compose, even after a manual edit.
  state.selfHost = entry.selfHost;
  return state;
}

async function guidedEntry(env) {
  const fields = [
    ["SELF_HOST_ORIGIN", "Public HTTPS origin"],
    ["SELF_HOST_PORT", "Loopback web port [3000]"],
    ["ORGANIZER_EMAIL", "Organizer inbox (hidden)"],
    ["OTP_DELIVERY_URL", "HTTPS mail relay endpoint (hidden)"],
    ["OTP_DELIVERY_TOKEN", "Relay bearer token (hidden)"]
  ];
  const inputs = {};
  const interactive = process.stdin.isTTY && process.stderr.isTTY;
  let hidden = false;
  const terminal =
    interactive &&
    createInterface({
      input: process.stdin,
      terminal: true,
      historySize: 0,
      output: new Writable({
        write(chunk, encoding, done) {
          if (!hidden) process.stderr.write(chunk);
          done();
        }
      })
    });
  const abort = new AbortController();
  if (terminal) terminal.on("SIGINT", () => abort.abort());
  try {
    for (const [key, label] of fields) {
      let value = env[key];
      if (value === undefined && terminal) {
        hidden = label.includes("(hidden)");
        const prompt = label + " > ";
        if (hidden) process.stderr.write(prompt);
        value = (await terminal.question(hidden ? "" : prompt, { signal: abort.signal })).trim();
        if (hidden) process.stderr.write("\n");
      }
      if (key === "SELF_HOST_PORT" && !value) value = "3000";
      requireSetting(value, "Set " + key + " privately or run setup in an interactive terminal.");
      inputs[key] = value;
    }
    return installation(inputs);
  } finally {
    if (terminal) terminal.close();
  }
}

function prerequisites() {
  requireSetting(
    Number(process.versions.node.split(".")[0]) >= 22 && process.getuid,
    "Use Node.js 22 or newer on a Unix host with a local Docker socket."
  );
  const run = (args) =>
    execFileSync("docker", args, {
      env: localDocker(),
      stdio: "pipe",
      timeout: 12000,
      encoding: "utf8"
    }).trim();
  try {
    run(["info", "--format", "{{.ServerVersion}}"]);
  } catch {
    throw new SetupError("Start local Docker and check access to its Unix socket.");
  }
  try {
    run(["compose", "version", "--short"]);
  } catch {
    throw new SetupError("Install Docker Compose with support for --wait and !reset.");
  }
}

async function checkPort(port) {
  const listener = createServer();
  await new Promise((resolve, reject) => {
    listener.on("error", () =>
      reject(new SetupError("The web port is unavailable. Choose a free loopback port."))
    );
    listener.listen(Number(port), "127.0.0.1", () => listener.close(resolve));
  });
}

export function checkRelayCA(dir) {
  const path = join(dir, "relay-ca.pem");
  if (!existsSync(path)) return;
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 65536) throw new Error();
    const pem = readFileSync(path, "utf8").trim();
    if (!pem.startsWith("-----BEGIN CERTIFICATE-----") || pem.includes("PRIVATE KEY")) throw new Error();
    new X509Certificate(pem);
  } catch {
    throw new SetupError("Use only a public PEM certificate in relay-ca.pem. Keep private keys separate.");
  }
}

function proxyReady(state) {
  return new Promise((resolve) => {
    const request = get(
      loopbackOrigin(state.selfHost.port) + "/api-proxy/ready",
      { headers: { host: state.host }, signal: AbortSignal.timeout(5000) },
      (response) => {
        response.resume();
        resolve(response.statusCode === 200);
      }
    );
    request.on("error", () => resolve(false));
  });
}

function report(state, compose, log) {
  compose(["exec", "-T", "api", "node", "scripts/check-readiness.mjs"]);
  const active = compose(
    [
      "exec",
      "-T",
      "postgres",
      "psql",
      "-XqAt",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "postgres",
      "-d",
      state.current
    ],
    {
      input: `SELECT EXISTS(SELECT 1 FROM auth_sessions s JOIN identities i ON i.id=s.identity_id
      WHERE i.role='ORGANIZER_ADMIN' AND NOT i.is_banned AND s.revoked_at IS NULL
      AND s.access_revision=i.access_revision AND s.expires_at>now());`
    }
  );
  log("Local web proxy, PostgreSQL, Redis and free-event configuration passed.");
  log(
    "Forward HTTPS for " +
      state.host +
      " to " +
      loopbackOrigin(state.selfHost.port) +
      " and preserve the Host header."
  );
  log("Organizer sign-in — https://" + state.host + "/organizer");
  if (active === "t") log("An organizer session is active.");
  else
    log(
      "No active organizer session. Request a code at the organizer page, check your inbox, sign in and run npm run setup -- status."
    );
}

export async function setup(args, env = process.env, log = console.log) {
  const command = args[0] ?? "start";
  requireSetting(args.length <= 1 && ["start", "status", "stop", "--help"].includes(command), usage);
  if (command === "--help") {
    log(usage);
    return;
  }
  log("Single-team installation for free events. Demo access is disabled. No payment account is needed.");
  prerequisites();
  if (!env.SELF_HOST_DIR) log("Private data directory — ~/.local/share/fairfirst/self-host");
  const path = env.SELF_HOST_DIR ?? join(homedir(), ".local", "share", "fairfirst", "self-host");
  const dir = privateDirectory(path, command === "start");
  const lock = join(dir, "setup.lock");
  let fd;
  try {
    fd = openSync(lock, "wx", 0o600);
  } catch {
    throw new SetupError("Setup is locked or the directory is unwritable. Check for another setup process.");
  }
  try {
    const names = readdirSync(dir);
    if (command === "start") checkRelayCA(dir);
    let state;
    if (names.includes(stateName)) {
      state = existing(dir);
      log("Using saved private settings. Environment changes will not replace this installation.");
    } else {
      requireSetting(command === "start", "No installation here. Check SELF_HOST_DIR or run npm run setup.");
      requireSetting(
        names.every((name) => ["setup.lock", "relay-ca.pem"].includes(name)),
        "Use a fresh data directory. Setup will not overwrite existing files."
      );
      log("Supply the HTTPS site, a dedicated organizer inbox and the HTTPS code delivery relay.");
      const entry = await guidedEntry(env);
      await checkPort(entry.selfHost.port);
      state = openState(dir, entry, true);
      log(
        "Saved private settings and generated credentials. Retain the instance file and database volume together."
      );
    }
    const compose = dockerFor(state, dir);
    if (command === "stop") {
      compose(["stop"]);
      log("Stopped. Storage retained. Run npm run setup to resume.");
      return;
    }
    if (command === "start") {
      let services;
      try {
        services = JSON.parse(compose(["config", "--format", "json"])).services;
      } catch {
        throw new SetupError(
          "Check Docker Compose support for !reset and the private installation settings."
        );
      }
      requireSetting(
        ["postgres", "redis", "api"].every((key) => !services[key].ports?.length) &&
          services.web.ports?.length === 1 &&
          services.web.ports[0].host_ip === "127.0.0.1",
        "Refusing an unexpected port mapping. Only the loopback website can be published."
      );
      log("Starting private storage, API and website. The first build can take several minutes.");
      try {
        await startStack(state, dir, proxyReady, !state.initialized, compose);
      } catch {
        throw new SetupError(
          "Startup failed. Check the loopback port, Docker builds, disk space and existing volume. Keep the private directory and rerun npm run setup."
        );
      }
    }
    requireSetting(
      await proxyReady(state),
      "Site unavailable. Check the saved port and run npm run setup to resume."
    );
    report(state, compose, log);
  } finally {
    closeSync(fd);
    unlinkSync(lock);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  setup(process.argv.slice(2)).catch((error) => {
    console.error(
      error instanceof SetupError
        ? error.message
        : "Check the private installation directory, file permissions and local services. See docs/SELF_HOSTING.md."
    );
    process.exitCode = 1;
  });
}
