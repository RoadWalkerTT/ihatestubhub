import { execFileSync } from "node:child_process";
import { createServer } from "node:net";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  realpathSync,
  unlinkSync
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { moveCommands, moveHelp } from "./move-package.mjs";
import { maintenance, maintenanceArgs, SetupError } from "./setup-recovery.mjs";
import { configuration, diagnose, proxyReady } from "./setup-diagnostics.mjs";
import { verifyInstallation } from "./setup-verify.mjs";
import {
  checkPilotIsolation, defaultFreeDirectory, paymentSettings, pilotCommands,
  pilotLocation, pilotNext, pilotUsage
} from "./setup-pilot.mjs";
import { parseCompanyRoutes } from "@ihatestubhub/core";
import { deliveryFromEnvironment } from "../apps/api/dist/adapters/code-delivery.js";
import { staffEmail } from "../apps/api/dist/services/staff.service.js";
import {
  dockerFor,
  localDocker,
  loopbackOrigin,
  openState,
  pilotId,
  readPrivate,
  relayCertificate,
  startStack
} from "./company-stack.mjs";

const root = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const api = "http://api:4000";
const id = "venue";
const stateName = "instance.private.json";
const usage = [
  "Run npm run setup to install or resume. Use npm run setup -- status or npm run setup -- stop.",
  pilotUsage,
  "After connecting your HTTPS hostname, use npm run setup -- verify for a fresh inbox sign-in.",
  "For the public operator trial, use npm run setup -- verify-public and a second network.",
  "Use npm run setup -- backup, restore BACKUP_ID or databases. Restore creates an inactive copy.",
  "After stopping, run npm run setup -- upgrade or npm run setup -- switch DATABASE.",
  moveHelp,
  "See docs/SELF_HOSTING.md before maintenance. Switching clears sign-in sessions and passkeys.",
  "Requires Node.js 22+, local Docker Compose, an HTTPS hostname and an HTTPS code delivery relay.",
  "The first run prompts for the website origin, web port, organizer inbox, relay URL and token.",
  "Keep credentials out of arguments. See docs/SELF_HOSTING.md for private environment variables."
].join("\n");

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

export function installation(env, payment) {
  const company = payment ? pilotId : id;
  const origin = env.SELF_HOST_ORIGIN;
  const url = origin && URL.parse(origin);
  requireSetting(
    url && url.protocol === "https:" && !url.port && url.origin === origin,
    "Use a complete HTTPS site origin with no path, port or trailing slash."
  );
  const host = url.hostname;
  try {
    parseCompanyRoutes(JSON.stringify([{ id: company, host, api }]));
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
  const mail = mailSettings(env);
  const selfHost = { port, mail };
  if (payment) selfHost.pilot = paymentSettings(payment, mail);
  return { id: company, host, api, selfHost };
}

export function mailSettings(env) {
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
  return mail;
}

export function existing(dir, pilot = false) {
  const file = join(dir, stateName);
  requireSetting(lstatSync(file).isFile(), "The saved instance must be a regular private file.");
  let saved;
  try {
    saved = readPrivate(file);
  } catch {
    throw new SetupError(
      "Check instance.private.json permissions (0600) and JSON syntax. Restore the original file if damaged."
    );
  }
  requireSetting(
    saved?.selfHost?.mail && typeof saved.selfHost.port === "string",
    "This is not a guided installation. Use the original data directory."
  );
  requireSetting(
    pilot ? saved.id === pilotId && !!saved.selfHost.pilot : saved.id === id && !saved.selfHost.pilot,
    "Wrong installation mode. Keep the free site and ticket pilot in separate private directories."
  );
  const start = pilot ? "npm run setup -- pilot start" : "npm run setup";
  let entry;
  try {
    entry = installation({
      ...saved.selfHost.mail,
      SELF_HOST_ORIGIN: "https://" + saved.host,
      SELF_HOST_PORT: saved.selfHost.port
    }, pilot ? saved.selfHost.pilot : undefined);
  } catch (error) {
    if (!(error instanceof SetupError)) throw error;
    throw new SetupError(
      "Review instance.private.json. " + error.message + " Run " + start + " after correcting saved settings."
    );
  }
  let state;
  try {
    state = openState(dir, entry, false);
  } catch {
    throw new SetupError(
      "Restore the matching instance.private.json and database volume. Do not generate replacement credentials."
    );
  }
  // Only validated fields may reach Compose, even after a manual edit.
  state.selfHost = entry.selfHost;
  return state;
}

const mailFields = [
  ["ORGANIZER_EMAIL", "Organizer inbox (hidden)"],
  ["OTP_DELIVERY_URL", "HTTPS mail relay endpoint (hidden)"],
  ["OTP_DELIVERY_TOKEN", "Relay bearer token (hidden)"]
];

async function promptInputs(env, fields) {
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
  if (terminal) {
    terminal.once("SIGINT", () => abort.abort());
    terminal.once("close", () => abort.abort());
  }
  try {
    for (const [key, label, fallback] of fields) {
      let value = env[key];
      if (value === undefined && terminal) {
        hidden = label.includes("(hidden)");
        const prompt = label + " > ";
        if (hidden) process.stderr.write(prompt);
        value = (await terminal.question(hidden ? "" : prompt, { signal: abort.signal })).trim();
        if (hidden) process.stderr.write("\n");
      }
      if (fallback && !value) value = fallback;
      requireSetting(value, "Set " + key + " privately or retry in an interactive terminal.");
      inputs[key] = value;
    }
    return inputs;
  } finally {
    if (terminal) terminal.close();
  }
}

export async function guidedEntry(env, mailOnly = false) {
  const inputs = await promptInputs(env, mailOnly ? mailFields : [
    ["SELF_HOST_ORIGIN", "Public HTTPS origin"],
    ["SELF_HOST_PORT", "Loopback web port [3000]", "3000"],
    ...mailFields
  ]);
  return mailOnly ? mailSettings(inputs) : installation(inputs);
}

export async function guidedPilot(env) {
  const inputs = await promptInputs(env, [
    ["PILOT_WEB_ORIGIN", "Separate pilot HTTPS origin"],
    ["PILOT_PORT", "Pilot loopback web port [3100]", "3100"],
    ...mailFields.map(([key, label]) => ["PILOT_" + key, label]),
    ["PILOT_STRIPE_SECRET_KEY", "Stripe ticketing test API key (hidden)"],
    ["PILOT_STRIPE_WEBHOOK_SECRET", "Test endpoint signing secret (hidden)"]
  ]);
  return installation({
    SELF_HOST_ORIGIN: inputs.PILOT_WEB_ORIGIN,
    SELF_HOST_PORT: inputs.PILOT_PORT,
    ORGANIZER_EMAIL: inputs.PILOT_ORGANIZER_EMAIL,
    OTP_DELIVERY_URL: inputs.PILOT_OTP_DELIVERY_URL,
    OTP_DELIVERY_TOKEN: inputs.PILOT_OTP_DELIVERY_TOKEN
  }, {
    STRIPE_SECRET_KEY: inputs.PILOT_STRIPE_SECRET_KEY,
    STRIPE_WEBHOOK_SECRET: inputs.PILOT_STRIPE_WEBHOOK_SECRET
  });
}

function prerequisites(log) {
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
    log("[PASS] Local Docker engine");
  } catch {
    throw new SetupError("Start local Docker and check access to its Unix socket.");
  }
  try {
    run(["compose", "version", "--short"]);
    log("[PASS] Docker Compose command");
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
  try {
    const cert = relayCertificate(dir);
    if (!cert) return;
    if (Date.parse(cert.validFrom) > Date.now() || Date.parse(cert.validTo) <= Date.now())
      throw new SetupError(
        "Check the server clock and replace the expired or not-yet-valid relay-ca.pem certificate."
      );
  } catch (error) {
    if (error instanceof SetupError) throw error;
    throw new SetupError("Use only a public PEM certificate in relay-ca.pem. Keep private keys separate.");
  }
}

function freshDirectory(names) {
  requireSetting(
    names.every((name) => ["setup.lock", "relay-ca.pem"].includes(name)),
    "Use a fresh data directory. Setup will not overwrite existing files."
  );
}

// Offline preview. Avoid a lock, generated credentials or any filesystem
// writes. Start repeats every check while holding the installation lock.
async function planPilot({ path, free }, env, log) {
  const dir = existsSync(path) ? privateDirectory(path, false) : undefined;
  const names = dir ? readdirSync(dir) : [];
  requireSetting(!names.includes("setup.lock"), "Wait for the running setup command before planning.");
  if (dir) checkRelayCA(dir);
  let entry;
  if (names.includes(stateName)) {
    entry = existing(dir, true);
    log("[PASS] Using saved pilot settings. Environment changes are ignored.");
  } else {
    freshDirectory(names);
    entry = await guidedPilot(env);
  }
  checkPilotIsolation(entry, free, env);
  log("[PASS] Separate ticket pilot with an HTTPS origin, mail relay and Stripe test settings.");
  log("Offline plan only. No changes made. Docker, port availability and providers have not been checked.");
  log("[NEXT] Run npm run setup -- pilot start. Supply the same inputs again on first start.");
}

export async function setup(args, env = process.env, log = console.log) {
  const pilot = args[0] === "pilot";
  const command = pilot ? args[1] : args[0] ?? "start";
  if (pilot && command === "--help" && args.length === 2) {
    log(pilotUsage);
    return;
  }
  if (pilot) requireSetting(args.length === 2 && pilotCommands.includes(command), pilotUsage);
  const recovery = maintenanceArgs(command, args);
  const moving = moveCommands.includes(command) && args.length === (command === "move-prepare" ? 1 : 2);
  requireSetting(
    pilot || moving ||
      recovery ||
      (args.length <= 1 &&
        ["start", "status", "verify", "verify-public", "stop", "--help"].includes(command)),
    usage
  );
  if (command === "--help") {
    log(usage);
    return;
  }
  const location = pilot ? pilotLocation(env, root) : undefined;
  if (pilot) {
    log("Isolated ticket pilot. Stripe test mode only. No hosting subscription or free-site data transfer.");
    if (!env.PILOT_DIR) log("Private pilot directory — ~/.local/share/fairfirst/ticket-pilot");
    if (command === "plan") return planPilot(location, env, log);
  } else {
    log("Single-team installation for free events. Demo access is disabled. No payment account is needed.");
    if (!env.SELF_HOST_DIR) log("Private data directory — ~/.local/share/fairfirst/self-host");
  }
  prerequisites(log);
  const path = location?.path ?? env.SELF_HOST_DIR ?? defaultFreeDirectory;
  if (pilot && command !== "start")
    requireSetting(existsSync(path), "Check PILOT_DIR or run npm run setup -- pilot start.");
  const dir = privateDirectory(path, command === "start");
  log("[PASS] Private data directory");
  const lock = join(dir, "setup.lock");
  let fd;
  try {
    fd = openSync(lock, "wx", 0o600);
  } catch {
    throw new SetupError("Setup is locked or the directory is unwritable. Check for another setup process.");
  }
  try {
    const names = readdirSync(dir);
    if (["start", "status", "verify", "verify-public", "upgrade", "switch"].includes(command))
      checkRelayCA(dir);
    let state;
    if (names.includes(stateName)) {
      state = existing(dir, pilot);
      if (pilot) checkPilotIsolation(state, location.free, env);
      log("[PASS] Private instance file — Using saved settings.");
    } else {
      requireSetting(command === "start", pilot
        ? "Check PILOT_DIR or run npm run setup -- pilot start."
        : "No installation here. Check SELF_HOST_DIR or run npm run setup.");
      freshDirectory(names);
      log("Supply the HTTPS site, a dedicated organizer inbox and the HTTPS code delivery relay.");
      const entry = pilot ? await guidedPilot(env) : await guidedEntry(env);
      if (pilot) checkPilotIsolation(entry, location.free, env);
      await checkPort(entry.selfHost.port);
      state = openState(dir, entry, true);
      log(
        "Saved private settings and generated credentials. Retain the instance file and database volume together."
      );
    }
    let compose;
    try {
      compose = dockerFor(state, dir);
    } catch {
      throw new SetupError(
        "Check site.local.json, relay-ca.pem and the local Docker socket. Keep the saved instance file."
      );
    }
    if (moving) {
      const { move } = await import("./server-migration.mjs");
      log(await move({ dir, state, compose, ready: proxyReady }, command, args[1]));
      return;
    }
    if (state.move && !["status", "stop", "backup", "databases"].includes(command))
      throw new SetupError("Migration in progress. Follow docs/MIGRATION.md before restarting or switching.");
    if (recovery) return await maintenance(command, args[1], state, dir, compose, log);
    if (command === "stop") {
      compose(["stop"]);
      log(pilot ? "Pilot stopped. Storage retained. Run npm run setup -- pilot start to resume."
        : "Stopped. Storage retained. Run npm run setup to resume.");
      return;
    }
    const envPlan = configuration(state, compose, log);
    requireSetting(envPlan, "Correct the settings above before starting this installation.");
    if (command === "start") {
      log("Starting private storage, API and website. The first build can take several minutes.");
      try {
        await startStack(state, dir, proxyReady, { build: !state.initialized, compose });
      } catch {
        await diagnose(state, compose, envPlan, log);
        throw new SetupError(
          "Startup failed. Check the service results, Docker builds, disk space and existing volume. Preserve the private directory."
        );
      }
    }
    const healthy = await diagnose(state, compose, envPlan, log);
    requireSetting(healthy, "Local checks failed. Resolve the items marked FIX.");
    if (command === "verify" || command === "verify-public") {
      await verifyInstallation(state, compose, log, { publicSite: command === "verify-public" });
      log(pilot ? "Pilot organizer sign-in verified. Continue with P0.4 in docs/PAID_SELF_HOSTING.md."
        : "HTTPS and organizer sign-in verified. See docs/SELF_HOSTING.md to rehearse backup and restore.");
      return;
    }
    log("Local checks passed. Public HTTPS and inbox delivery need separate verification.");
    if (pilot) return pilotNext(log);
    log("After connecting your hostname, run npm run setup -- verify.");
    log("Recheck with npm run setup -- status.");
  } finally {
    closeSync(fd);
    unlinkSync(lock);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  setup(process.argv.slice(2)).catch((error) => {
    const detail =
      error instanceof SetupError
        ? error.message
        : "Check the private installation directory, file permissions and local services. See docs/SELF_HOSTING.md.";
    console.error("[FIX] " + detail);
    const action = process.argv[2];
    if (action === "pilot") {
      if (detail !== pilotUsage) {
        const retry = pilotCommands.includes(process.argv[3]) ? process.argv[3] : "plan";
        console.error("After correcting the issue, retry with npm run setup -- pilot " + retry + ".");
      }
    } else if (detail === usage) {
      console.error("Check the command and arguments with npm run setup -- --help.");
    } else if (moveCommands.includes(action) || detail.startsWith("Migration in progress")) {
      console.error("Keep traffic paused. Check the current migration step in docs/MIGRATION.md.");
    } else if (maintenanceArgs(action, process.argv.slice(2))) {
      if (action === "upgrade" || action === "switch")
        console.error(
          "Keep traffic paused. Check npm run setup -- databases. Use npm run setup to resume the last confirmed selection."
        );
      const suffix = action === "restore" ? " BACKUP_ID" : action === "switch" ? " DATABASE" : "";
      console.error("After correcting the issue, retry with npm run setup -- " + action + suffix + ".");
    } else {
      const retry = ["status", "verify", "verify-public", "stop"].includes(action) ? " -- " + action : "";
      console.error("After correcting the issue, retry with npm run setup" + retry + ".");
    }
    process.exitCode = 1;
  });
}
