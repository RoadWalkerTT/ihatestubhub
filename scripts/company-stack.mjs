import { setTimeout as sleep } from "node:timers/promises";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, X509Certificate } from "node:crypto";
import {
  closeSync,
  createReadStream,
  existsSync,
  fchmodSync,
  chmodSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { companyId, parseSiteConfig } from "@ihatestubhub/core";

const root = fileURLToPath(new URL("../", import.meta.url));
const composeFile = join(root, "deploy", "compose.company.yml");
const random = () => randomBytes(32).toString("hex");
const handle = () => randomBytes(12).toString("hex");
const buildName = /^recovery_[a-f0-9]{24}$/;
const databaseName = /^(tickets|recovery_[a-f0-9]{24})$/;
const privateFile = "instance.private.json";
export const pilotId = "ticket-pilot";
const secretFields = [
  "POSTGRES_PASSWORD",
  "APP_PASSWORD",
  "IDENTITY_PEPPER",
  "STRIPE_WEBHOOK_SECRET",
  "EXTERNAL_ISSUER_WEBHOOK_SECRET"
];

export function loopbackOrigin(port) {
  if (!/^[1-9]\d{3,4}$/.test(port) || Number(port) < 1024 || Number(port) > 65535)
    throw new Error("Choose a loopback port between 1024 and 65535.");
  return "http://127.0.0.1:" + port;
}

function inside(parent, child) {
  const path = relative(parent, child);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep);
}

export function stateRoot(registry) {
  const raw = process.env.COMPANY_STATE_DIR;
  if (!raw || !isAbsolute(raw)) throw new Error("Set COMPANY_STATE_DIR to a private absolute directory.");
  const dir = realpathSync(raw);
  if (
    inside(realpathSync(root), dir) ||
    inside(realpathSync(dirname(registry)), dir) ||
    !statSync(dir).isDirectory() ||
    statSync(dir).mode & 0o077
  )
    throw new Error("Use a private 0700 state directory outside the checkout and registry mount.");
  return dir;
}

export function directoryFor(registry, id, create = true) {
  if (!companyId(id)) throw new Error("Invalid company ID.");
  const location = join(stateRoot(registry), id);
  if (create) mkdirSync(location, { mode: 0o700, recursive: true });
  if (
    realpathSync(location) !== location ||
    !statSync(location).isDirectory() ||
    statSync(location).mode & 0o077
  )
    throw new Error("Company storage must be a private local directory.");
  return location;
}

export function writePrivate(path, value, mode = 0o600) {
  const temp = path + "." + handle();
  const fd = openSync(temp, "wx", 0o600);
  try {
    writeFileSync(fd, JSON.stringify(value, null, 2) + "\n");
    fchmodSync(fd, mode);
    fsyncSync(fd);
    renameSync(temp, path);
  } finally {
    closeSync(fd);
    if (existsSync(temp)) unlinkSync(temp);
  }
}

// Only this subdirectory is visible to the company's unprivileged API process.
// Its parent stays 0700. Never put settings or payment details in this mount.
export function hostingDirectory(dir, initial) {
  const folder = join(dir, "hosting");
  if (!existsSync(folder) && initial) {
    mkdirSync(folder, { mode: 0o755 });
    chmodSync(folder, 0o755);
    // A lost account must stay unavailable on restart. Only initialize a fresh stack or explicit upgrade.
    if (!initial.hostingVersion)
      writeHosting(folder, { version: 1, company: initial.id, project: initial.project, changes: [], invoices: [] });
  }
  const stat = lstatSync(folder);
  if (!stat.isDirectory() || (stat.mode & 0o022)) throw new Error("Invalid hosting directory.");
  return folder;
}

export function writeHosting(folder, account) {
  writePrivate(join(folder, "account.json"), account, 0o644);
}

export function readPrivate(path) {
  try {
    if (!lstatSync(path).isFile() || realpathSync(path) !== path || statSync(path).mode & 0o077) throw new Error();
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error(
      "Missing, invalid or non-private company file. Check the state directory and permissions."
    );
  }
}

export function openState(dir, entry, create) {
  const path = join(dir, privateFile);
  const { id, host, api } = entry;
  if (!existsSync(path) && create) {
    const credentials = Object.fromEntries(secretFields.map((key) => [key, random()]));
    writePrivate(path, {
      id,
      host,
      api,
      ...(entry.selfHost && { selfHost: entry.selfHost }),
      project: "fairfirst-" + handle(),
      credentials,
      current: "tickets",
      databases: ["tickets"],
      initialized: false
    });
  }
  const state = readPrivate(path);
  if (
    state?.id !== id ||
    Boolean(state.selfHost) !== Boolean(entry.selfHost) ||
    state.host !== host ||
    state.api !== api ||
    !/^fairfirst-[a-f0-9]{24}$/.test(state.project) ||
    !Array.isArray(state.databases) ||
    !state.databases.every((db) => typeof db === "string" && databaseName.test(db)) ||
    (state.builds !== undefined &&
      (!state.selfHost ||
        !state.builds ||
        typeof state.builds !== "object" ||
        Array.isArray(state.builds) ||
        Object.entries(state.builds).some(
          ([db, tag]) => !state.databases.includes(db) || typeof tag !== "string" || !buildName.test(tag)
        ))) ||
    (state.identityPeppers !== undefined &&
      (!state.identityPeppers ||
        typeof state.identityPeppers !== "object" ||
        Array.isArray(state.identityPeppers) ||
        Object.entries(state.identityPeppers).some(
          ([db, pepper]) =>
            !state.databases.includes(db) || typeof pepper !== "string" || !/^[a-f0-9]{64}$/.test(pepper)
        ))) ||
    !state.databases.includes(state.current) ||
    (state.hostingVersion !== undefined && state.hostingVersion !== 1) ||
    typeof state.initialized !== "boolean" ||
    Object.keys(state.credentials ?? {}).length !== secretFields.length ||
    !secretFields.every((key) => /^[a-f0-9]{64}$/.test(state.credentials?.[key]))
  )
    throw new Error("Company state does not match this registration.");
  return state;
}

export function settings(dir, selfHost) {
  const path = join(dir, "settings.private.json");
  let config = selfHost ? selfHost.mail : existsSync(path) ? readPrivate(path) : {};
  if (selfHost?.pilot) {
    config = {
      ...config,
      PROVIDER_PILOT: "true",
      PAYMENT_PROVIDER: "stripe",
      STRIPE_SECRET_KEY: selfHost.pilot.STRIPE_SECRET_KEY,
      STRIPE_WEBHOOK_SECRET: selfHost.pilot.STRIPE_WEBHOOK_SECRET
    };
  }
  const allowed = [
    "ORGANIZER_EMAIL",
    "OTP_DELIVERY_URL",
    "OTP_DELIVERY_TOKEN",
    "IDENTITY_SMS_URL",
    "IDENTITY_SMS_TOKEN",
    "IDENTITY_KYC_URL",
    "IDENTITY_KYC_TOKEN",
    "PROVIDER_PILOT",
    "PAYMENT_PROVIDER",
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET"
  ];
  if (
    !config ||
    typeof config !== "object" ||
    Array.isArray(config) ||
    Object.keys(config).some((key) => !allowed.includes(key))
  )
    throw new Error("Unknown company settings. Check settings.private.json.");
  const publicFile = join(dir, "site.local.json");
  const env = {
    SITE_CONFIG_JSON: JSON.stringify(
      parseSiteConfig(existsSync(publicFile) ? readFileSync(publicFile, "utf8") : undefined)
    )
  };
  for (const key of allowed) {
    if (Object.hasOwn(config, key) && (typeof config[key] !== "string" || !config[key].trim()))
      throw new Error("Invalid private company settings.");
    env[key] = config[key] ?? "";
  }
  if (!!env.OTP_DELIVERY_URL !== !!env.OTP_DELIVERY_TOKEN)
    throw new Error("Supply both email relay settings.");
  for (const prefix of ["IDENTITY_SMS", "IDENTITY_KYC"]) {
    const endpoint = env[prefix + "_URL"];
    const url = URL.parse(endpoint);
    if (
      !!endpoint !== !!env[prefix + "_TOKEN"] ||
      (endpoint &&
        (!url || url.protocol !== "https:" || url.username || url.password || url.search || url.hash))
    )
      throw new Error("Supply a private HTTPS endpoint and token for each enabled verification method.");
  }
  if (env.PROVIDER_PILOT && !["true", "false"].includes(env.PROVIDER_PILOT))
    throw new Error("Set PROVIDER_PILOT to true or false.");
  const stripe = env.PAYMENT_PROVIDER === "stripe";
  if (env.PAYMENT_PROVIDER && !stripe && env.PAYMENT_PROVIDER !== "mock")
    throw new Error("Choose mock or stripe for this company.");
  if (stripe !== Boolean(env.STRIPE_SECRET_KEY) || stripe !== Boolean(env.STRIPE_WEBHOOK_SECRET))
    throw new Error("Stripe requires an explicit provider, API key and webhook signing secret together.");
  if (!stripe) delete env.STRIPE_WEBHOOK_SECRET;
  return env;
}

export function localDocker() {
  const dockerEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    DOCKER_CONFIG: process.env.DOCKER_CONFIG,
    DOCKER_CONTEXT: process.env.DOCKER_CONTEXT,
    DOCKER_HOST: process.env.DOCKER_HOST
  };
  const endpoint =
    dockerEnv.DOCKER_HOST ||
    execFileSync("docker", ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"], {
      env: dockerEnv,
      timeout: 12000,
      encoding: "utf8",
      stdio: "pipe"
    }).trim();
  if (!endpoint.startsWith("unix://") || (dockerEnv.DOCKER_CONTEXT && dockerEnv.DOCKER_HOST))
    throw new Error("Select a local Docker socket.");
  return dockerEnv;
}

export function relayCertificate(dir) {
  const path = join(dir, "relay-ca.pem");
  if (!existsSync(path)) return;
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > 65536) throw new Error("Invalid CA file.");
  const pem = readFileSync(path, "utf8").trim();
  if (!pem.startsWith("-----BEGIN CERTIFICATE-----") || pem.includes("PRIVATE KEY"))
    throw new Error("Invalid public CA certificate.");
  return new X509Certificate(pem);
}

export function dockerFor(state, dir) {
  const overlays = ["-f", composeFile];
  const web = {};
  if (state.selfHost) {
    overlays.push("-f", join(root, "deploy", "compose.self-host.yml"));
    const build = state.builds?.[state.current];
    if (build) {
      overlays.push("-f", join(root, "deploy", "compose.upgrade.yml"));
      web.SELF_HOST_BUILD = build;
    }
    web.SELF_HOST_PORT = state.selfHost.port;
    web.SELF_HOST_ROUTES = JSON.stringify([{ id: state.id, host: state.host, api: state.api }]);
  } else if (state.hostingVersion === 1) {
    overlays.push("-f", join(root, "deploy", "compose.hosting.yml"));
    web.HOSTING_PROJECT = state.project;
    web.HOSTING_DIRECTORY = hostingDirectory(dir, state);
  }
  const ca = join(dir, "relay-ca.pem");
  if (existsSync(ca)) {
    if (realpathSync(ca) !== ca || !statSync(ca).isFile()) throw new Error("Invalid private CA file.");
    overlays.push("-f", join(root, "deploy", "compose.relay-ca.yml"));
    web.RELAY_CA_FILE = ca;
  }
  const env = {
    ...localDocker(),
    ...web,
    ...state.credentials,
    IDENTITY_PEPPER: identityPepper(state),
    ...settings(dir, state.selfHost),
    WEB_ORIGIN: "https://" + state.host,
    COMPANY_ID: state.id,
    COMPANY_PORT: new URL(state.api).port,
    DATABASE_URL: `postgres://ticket_app:${state.credentials.APP_PASSWORD}@postgres:5432/${state.current}`
  };
  // Do not inherit arbitrary Compose overrides or a developer's .env file.
  return (args, options = {}) => {
    try {
      return execFileSync(
        "docker",
        ["compose", "--env-file", "/dev/null", "-p", state.project, ...overlays, ...args],
        { env, encoding: "utf8", stdio: "pipe", ...options }
      )?.trim();
    } catch {
      // Never surface raw Docker errors, command lines or SQL.
      const phase = args[0] === "exec" ? args[3] : args[0] + " " + args.at(-1);
      throw new StackError("Docker step failed (" + phase + ").");
    }
  };
}

class StackError extends Error {}

const pg = ["exec", "-T", "postgres"];
export function sql(compose, database, query) {
  return compose([...pg, "psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", database], {
    input: query
  });
}
export function checkScope(compose, database, id) {
  if (sql(compose, database, "SELECT company_id FROM installation_scope WHERE id=1;") !== id)
    throw new StackError("Storage binding mismatch.");
}

export async function startStack(state, dir, ready, options = {}) {
  const { build = false, compose = dockerFor(state, dir), verifyCutover } = options;
  // Recheck managed starts as well as first-time onboarding before mounting a relay CA.
  const cert = relayCertificate(dir);
  if (cert && (Date.parse(cert.validFrom) > Date.now() || Date.parse(cert.validTo) <= Date.now()))
    throw new StackError("Check the local clock and relay CA certificate dates.");
  // Application upgrades must reuse the existing storage services.
  if (verifyCutover) compose(["start", "--wait", "postgres", "redis"]);
  else compose(["up", "--wait", "-d", "postgres", "redis"]);
  if (!state.initialized) {
    // All SQL identifiers are fixed. The generated password is validated hex and sent on stdin.
    if (!sql(compose, "postgres", "SELECT 1 FROM pg_roles WHERE rolname='ticket_app';"))
      sql(compose, "postgres", `CREATE ROLE ticket_app LOGIN PASSWORD '${state.credentials.APP_PASSWORD}';`);
    if (!sql(compose, "postgres", "SELECT 1 FROM pg_database WHERE datname='tickets';"))
      compose([...pg, "createdb", "-U", "postgres", "-O", "ticket_app", "tickets"]);
  } else {
    // A lost volume must not silently initialize a replacement company.
    checkScope(compose, state.current, state.id);
  }
  compose([
    "up",
    "--wait",
    build ? "--build" : "--no-build",
    ...(verifyCutover ? ["--no-deps"] : []),
    ...(state.selfHost && !build ? ["--pull", "never"] : []),
    "-d",
    "api",
    ...(state.selfHost ? ["web"] : [])
  ]);
  for (let attempt = 0; ; attempt++) {
    if (await ready(state).catch(() => false)) break;
    if (attempt === 4) throw new StackError("Scoped readiness failed.");
    await sleep(500);
  }
  checkScope(compose, state.current, state.id);
  // A guided upgrade must validate the new stack before committing its selection.
  if (verifyCutover) await verifyCutover();
  state.initialized = true;
  writePrivate(join(dir, privateFile), state);
}

// Each selected copy must continue using the identity secret that produced its existing hashes.
// Keep secrets exclusively in the private instance file, never in the archive manifest.
export function identityPepper(state) {
  return state.identityPeppers?.[state.current] ?? state.credentials.IDENTITY_PEPPER;
}

async function checksum(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

export async function backup(compose, state, dir) {
  checkScope(compose, state.current, state.id);
  const key = handle();
  const file = join(dir, key + ".dump");
  const fd = openSync(file, "wx", 0o600);
  try {
    compose(
      [
        ...pg,
        "pg_dump",
        "-U",
        "ticket_app",
        "-Fc",
        "--no-owner",
        "--no-acl",
        "--exclude-table-data=public.auth_sessions",
        "--exclude-table-data=public.auth_challenges",
        state.current
      ],
      { stdio: ["ignore", fd, "pipe"] }
    );
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  writePrivate(file + ".json", {
    company: state.id,
    // All guided sites use the same company ID. Bind each dump to its own project.
    ...(state.selfHost && { project: state.project, build: state.builds?.[state.current] }),
    ...(state.identityPeppers?.[state.current] && {
      identitySource: state.current,
      identityProject: state.project
    }),
    createdAt: new Date().toISOString(),
    digest: await checksum(file)
  });
  return key;
}

async function loadArchive(compose, state, dir, key, prepare) {
  if (!/^[a-f0-9]{24}$/.test(key)) throw new Error("Invalid backup ID.");
  const file = join(dir, key + ".dump");
  const manifest = readPrivate(file + ".json");
  if (
    manifest.company !== state.id ||
    (manifest.identitySource !== undefined &&
      (manifest.identityProject !== state.project ||
        typeof manifest.identitySource !== "string" ||
        !state.databases.includes(manifest.identitySource) ||
        !state.identityPeppers?.[manifest.identitySource])) ||
    (state.selfHost ? manifest.project !== state.project : manifest.project !== undefined) ||
    (manifest.build !== undefined &&
      (typeof manifest.build !== "string" || !buildName.test(manifest.build))) ||
    realpathSync(file) !== file ||
    !statSync(file).isFile() ||
    statSync(file).mode & 0o077 ||
    (await checksum(file)) !== manifest.digest
  )
    throw new StackError("Backup does not match this company or checksum.");
  // Only initialize replacement storage after validating the archive.
  if (prepare) prepare(manifest);
  return { database: restoreDump(compose, state.id, file), manifest };
}

// Call only with an authenticated package or a checked local backup.
export function restoreDump(compose, sourceId, file) {
  const database = "recovery_" + handle();
  compose([...pg, "createdb", "-U", "postgres", "-O", "ticket_app", database]);
  const fd = openSync(file, "r");
  try {
    compose(
      [
        ...pg,
        "pg_restore",
        "-U",
        "ticket_app",
        "--no-owner",
        "--no-acl",
        "--single-transaction",
        "-d",
        database
      ],
      { stdio: [fd, "ignore", "pipe"] }
    );
  } finally {
    closeSync(fd);
  }
  checkScope(compose, database, sourceId);
  if (
    sql(
      compose,
      database,
      "SELECT (SELECT count(*) FROM auth_sessions)+(SELECT count(*) FROM auth_challenges);"
    ) !== "0"
  )
    throw new StackError("Restored sign-in state is not empty.");
  return database;
}

function rememberDatabase(state, database, pepper) {
  state.databases.push(database);
  if (pepper && pepper !== state.credentials.IDENTITY_PEPPER)
    state.identityPeppers = { ...state.identityPeppers, [database]: pepper };
}

export async function restore(compose, state, dir, key, { upgrade = false, verify, prepare } = {}) {
  const { database, manifest } = await loadArchive(compose, state, dir, key, prepare);
  if (verify) verify(database);
  rememberDatabase(state, database, state.identityPeppers?.[manifest.identitySource]);
  if (state.selfHost && (upgrade || manifest.build))
    state.builds = { ...state.builds, [database]: upgrade ? database : manifest.build };
  // Upgrades and host recovery persist only the verified final selection.
  if (!upgrade && !prepare) writePrivate(join(dir, privateFile), state);
  return database;
}

// Only a fresh snapshot of the paired, stopped installation may change scope.
// Ordinary restore still requires the original binding and never rewrites it.
export async function copyInstallation(source, target, verify) {
  const { state, compose, dir } = target;
  const from = source.state;
  if (
    !companyId(from.id) ||
    !companyId(state.id) ||
    from.host !== state.host ||
    Boolean(from.selfHost) === Boolean(state.selfHost) ||
    from.project === state.project
  )
    throw new StackError("Invalid installation pair.");
  const key = await backup(source.compose, from, source.dir);
  const { database } = await loadArchive(compose, from, source.dir, key);
  verify(database);
  adoptCopy(target, from.id, identityPepper(from), database);
  saveInstance(dir, state);
  return { key, database };
}

export function saveInstance(dir, state) {
  writePrivate(join(dir, privateFile), state);
}

export function adoptCopy({ state, compose }, sourceId, pepper, database) {
  if (
    !companyId(sourceId) ||
    !companyId(state.id) ||
    !/^[a-f0-9]{64}$/.test(pepper) ||
    !buildName.test(database) ||
    state.databases.includes(database)
  )
    throw new StackError("Invalid migration copy.");
  clearSignIn(compose, database);
  // companyId accepted only lowercase ASCII ID characters. Never rewrite the source or selected database.
  const changed = sql(
    compose,
    database,
    `UPDATE installation_scope SET company_id='${state.id}' WHERE id=1 AND company_id='${sourceId}' RETURNING company_id;`
  );
  if (changed !== state.id) throw new StackError("Unexpected restored binding.");
  checkScope(compose, database, state.id);
  rememberDatabase(state, database, pepper);
  if (state.selfHost && state.builds?.[state.current])
    state.builds = { ...state.builds, [database]: state.builds[state.current] };
}

export function clearSignIn(compose, database) {
  // Neither a restore nor a rollback may bring earlier sign-in sessions back.
  sql(
    compose,
    database,
    "BEGIN; DELETE FROM auth_sessions; DELETE FROM auth_challenges; UPDATE identities SET passkey_registered=false,passkey_public_key_hex=NULL; COMMIT;"
  );
}

export function databaseList(state) {
  const rows = state.databases.map((db) => db + (db === state.current ? " (selected)" : ""));
  const move = state.move;
  if (move) {
    if (!/^[a-f0-9]{24}$/.test(move.id) || !["prepared", "sent", "staged", "active"].includes(move.phase))
      throw new Error("Check the private migration state.");
    rows.push("Migration " + move.id + " · " + move.phase + ". See docs/MIGRATION.md.");
  }
  return rows;
}

export async function manageStack(registry, entry, command, argument, ready) {
  if ((command === "switch" || command === "stop") && entry.status === "active")
    throw new Error("Suspend this site before stopping or switching its database.");
  const dir = directoryFor(registry, entry.id);
  const state = openState(dir, entry, command === "provision");
  if (state.move && !["stop", "databases", "backup"].includes(command))
    throw new Error("Migration in progress. Follow docs/MIGRATION.md before restarting or switching.");
  if (command === "databases") return databaseList(state).join("\n");
  try {
    if (
      command === "enable-hosting" &&
      (entry.status === "active" || !state.initialized || state.hostingVersion)
    )
      throw new StackError("Upgrade only an existing pending or suspended stack without hosting support.");
    if (command === "provision" || command === "enable-hosting" || command === "start") {
      const build = command !== "start";
      if (build && !state.hostingVersion) {
        hostingDirectory(dir, state);
        state.hostingVersion = 1;
      }
      await startStack(state, dir, ready, { build });
      return "Company API ready.";
    }
    const compose = dockerFor(state, dir);
    if (command === "stop") {
      compose(["stop"]);
      return "Company stopped. Storage retained.";
    }
    if (command === "backup") return await backup(compose, state, dir);
    if (command === "restore") return await restore(compose, state, dir, argument);
    if (command === "switch") {
      if (!state.databases.includes(argument) || argument === state.current)
        throw new StackError("Unknown or current database.");
      checkScope(compose, argument, state.id);
      compose(["stop", "api"]);
      clearSignIn(compose, argument);
      try {
        await startStack({ ...state, current: argument }, dir, ready);
      } catch (error) {
        // Keep the site closed on failure. A subsequent start uses the last confirmed selection.
        compose(["stop", "api"]);
        throw error;
      }
      return "Selected " + argument + ". Review access before reopening.";
    }
    throw new Error("Unknown stack operation.");
  } catch (error) {
    if (error instanceof StackError) throw new Error("Company " + command + " failed. " + error.message);
    // Docker and database errors can include private environment values.
    throw new Error(
      "Company " +
        command +
        " failed. Check local Docker, storage, backup integrity and settings. The registry was not changed."
    );
  }
}
