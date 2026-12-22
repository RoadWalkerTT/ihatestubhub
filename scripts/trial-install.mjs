// Run from a trusted Git checkout. Only built-in modules may be imported
// before npm ci. The installed source comes from commits, never ignored files.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
import { certificate, portNumber, removeBuilds, startRelay } from "./install-fixture.mjs";
import { signIn, trialProxy } from "./install-https.mjs";

const tmp = mkdtempSync(join(realpathSync(tmpdir()), "fresh-site-"));
const home = join(tmp, "home");
const dir = join(home, ".local/share/fairfirst/self-host");
const file = join(dir, "instance.private.json");
const host = "install.example.invalid";
const email = randomUUID() + "@example.invalid";
const token = randomUUID();
const name = "install-mail-" + randomUUID();
const start = Date.now();
let stage, env, source, relay, proxy;
const run = (cmd, args, options = {}) =>
  execFileSync(cmd, args, { encoding: "utf8", stdio: "pipe", timeout: 30000, ...options }).trim();
function progress(label) {
  stage = label;
  console.log("[install] " + label);
}

function environment() {
  // Reuse only the host tools and local engine. Never copy Docker logins,
  // npm credentials, developer settings or a previous installation.
  const endpoint =
    process.env.DOCKER_HOST ||
    run("docker", ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"]);
  assert.ok(endpoint.startsWith("unix://") && !(process.env.DOCKER_CONTEXT && process.env.DOCKER_HOST));
  const plugins = join(home, ".docker/cli-plugins");
  mkdirSync(plugins, { recursive: true, mode: 0o700 });
  const info = run("docker", ["info", "--format", "{{json .ClientInfo.Plugins}}"]);
  for (const plugin of JSON.parse(info)) {
    if (["compose", "buildx"].includes(plugin.Name) && plugin.Path)
      symlinkSync(realpathSync(plugin.Path), join(plugins, "docker-" + plugin.Name));
  }
  const clean = {
    PATH: process.env.PATH.split(delimiter)
      .filter((p) => p.startsWith("/") && !p.includes("/node_modules/"))
      .join(delimiter),
    HOME: home,
    DOCKER_HOST: endpoint,
    GIT_CEILING_DIRECTORIES: tmp,
    NEXT_TELEMETRY_DISABLED: "1",
    npm_config_audit: "false",
    npm_config_fund: "false"
  };
  run("docker", ["compose", "version", "--short"], { env: clean });
  return clean;
}

function checkout(ref) {
  const cwd = join(tmp, ref);
  mkdirSync(cwd);
  const input = execFileSync("git", ["archive", "--format=tar", ref], {
    maxBuffer: 64 * 1024 * 1024,
    stdio: "pipe"
  });
  run("tar", ["-xf", "-", "-C", cwd], { input, env });
  // Reproduce a private operator checkout even on a runner with umask 022.
  for (const path of ["packages/core/package.json", "apps/api/package.json", "scripts/check-readiness.mjs"])
    chmodSync(join(cwd, path), 0o600);
  assert.ok(existsSync(join(cwd, "scripts/setup.mjs")));
  for (const path of [
    "node_modules",
    ".git",
    ".env",
    "apps/web/.next",
    "apps/api/dist",
    "packages/core/dist"
  ])
    assert.ok(!existsSync(join(cwd, path)));
  progress("Installing locked dependencies for " + ref.slice(0, 8));
  const cache = join(tmp, "cache-" + ref);
  assert.ok(!existsSync(cache));
  const install = spawnSync("npm", ["ci"], {
    cwd,
    env: { ...env, npm_config_cache: cache },
    encoding: "utf8",
    timeout: 360000
  });
  if (install.status !== 0) {
    const reason = install.stderr?.match(/npm error code (E[A-Z0-9_]+)/)?.[1];
    if (reason) console.error("npm ci failed (" + reason + ").");
    throw new Error();
  }
  return cwd;
}

const state = () => JSON.parse(readFileSync(file, "utf8"));
const script = (cwd, module) => import(pathToFileURL(join(cwd, "scripts", module)));
function setup(cwd, args = [], fields = {}, expectedStatus = 0) {
  const child = spawnSync("npm", ["run", "setup", "--", ...args], {
    cwd,
    env: { ...env, ...fields },
    encoding: "utf8",
    timeout: 600000,
    maxBuffer: 4 * 1024 * 1024
  });
  const output = child.stdout + child.stderr;
  for (const value of [
    email,
    token,
    "https://relay:8443",
    ...Object.values(existsSync(file) ? state().credentials : {})
  ])
    assert.ok(!output.includes(value));
  if (child.status !== expectedStatus) {
    const hint = output.split("\n").find((line) => line.startsWith("[FIX]"));
    if (hint) console.error(hint);
    throw new Error();
  }
  return output;
}

async function exercise() {
  progress("Checking install trial arguments");
  const args = process.argv.slice(2);
  // Without the separator, npm can consume --from and leave a bare revision
  // or pass the flag as configuration. Never silently run a fresh-only trial.
  if (
    process.env.npm_config_from !== undefined ||
    (args.length && !(args.length === 2 && args[0] === "--from" && /^[a-f0-9]{7,40}$/.test(args[1])))
  ) {
    console.error("Use npm run trial:install or npm run trial:install -- --from COMMIT. Keep the first --.");
    throw new Error();
  }
  progress("Checking Git history and trusted revisions");
  const target = run("git", ["rev-parse", "--verify", "HEAD"]);
  let from = target;
  if (args.length) {
    try {
      from = run("git", ["rev-parse", "--verify", args[1] + "^{commit}"]);
      assert.notEqual(from, target);
      run("git", ["merge-base", "--is-ancestor", from, target]);
    } catch {
      console.error("Choose an earlier commit on this branch. Check the hash and fetch missing Git history.");
      throw new Error();
    }
  }
  progress("Checking local Docker and Compose");
  env = environment();
  // The helpers imported from the fresh build must use the same local engine.
  delete process.env.DOCKER_CONTEXT;
  delete process.env.DOCKER_CONFIG;
  Object.assign(process.env, env);
  source = checkout(from);
  const port = await portNumber();
  const key = join(tmp, "relay.key"),
    cert = join(dir, "relay-ca.pem");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  certificate("relay", key, cert);
  assert.ok(!existsSync(file));
  progress("Bootstrapping private storage and services through npm run setup");
  const installed = setup(source, [], {
    SELF_HOST_ORIGIN: "https://" + host,
    SELF_HOST_PORT: String(port),
    ORGANIZER_EMAIL: email,
    OTP_DELIVERY_URL: "https://relay:8443/send",
    OTP_DELIVERY_TOKEN: token
  });
  assert.match(installed, /Local checks passed/);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const original = state();
  assert.ok(
    original.initialized &&
      original.current === "tickets" &&
      original.selfHost.mail.OTP_DELIVERY_TOKEN === token
  );
  const { dockerFor, sql } = await script(source, "company-stack.mjs");
  const compose = dockerFor(original, dir);
  const project = original.project;
  const services = JSON.parse(compose(["config", "--format", "json"])).services;
  for (const service of ["postgres", "redis", "api"]) assert.ok(!services[service].ports?.length);
  assert.equal(services.web.ports.length, 1);
  assert.equal(services.web.ports[0].host_ip, "127.0.0.1");
  progress("Connecting the private test relay");
  relay = startRelay({
    name,
    project,
    docker: env,
    email,
    token,
    key,
    cert,
    image: compose(["images", "-q", "api"])
  });
  assert.equal((await relay.lines.next()).value, "ready");
  progress("Checking certificate names and HTTP host routing separately");
  proxy = await trialProxy(tmp, host, port);
  const { site } = proxy;
  await assert.rejects(site("/api-proxy/ready", undefined, undefined, host, "other.example.invalid"), {
    code: "ERR_TLS_CERT_ALTNAME_INVALID"
  });
  assert.equal((await site("/api-proxy/ready", undefined, undefined, "other.example.invalid")).status, 421);
  progress("Signing in through the HTTPS proxy and test inbox");
  const first = await signIn(site, relay.lines, email);
  progress("Creating and checking the free event");
  const event = {
    slug: "first-free-event",
    name: "Community day",
    city: "Test City",
    venueName: "Hall",
    startsAt: new Date(Date.now() + 86400000).toISOString(),
    policyConfig: { identityVerificationLevel: "EMAIL_ONLY" },
    tiers: [{ name: "General", faceValueCents: 0, totalCapacity: 10 }]
  };
  const created = await site("/api-proxy/api/events", event, first);
  assert.equal(created.status, 201);
  const eventId = JSON.parse(created.body).event.id;
  assert.ok(eventId);
  const publicEvent = async () => {
    const events = JSON.parse((await site("/api-proxy/api/events")).body).events;
    assert.ok(events.length === 1 && events[0].id === eventId && events[0].slug === event.slug);
  };
  await publicEvent();
  progress("Restarting without any first-run settings");
  assert.match(setup(source, ["stop"]), /Storage retained/);
  assert.match(setup(source), /Local checks passed/);
  await publicEvent();
  assert.equal(state().project, project);
  assert.deepEqual(state().credentials, original.credentials);
  let current = source;
  if (from !== target) {
    current = checkout(target);
    progress("Upgrading a stopped copy from " + from.slice(0, 8) + " to " + target.slice(0, 8));
    setup(source, ["stop"]);
    setup(current, ["upgrade"]);
    assert.notEqual(state().current, original.current);
    await publicEvent();
  }
  progress("Rejecting the private test site as public operator evidence");
  const refused = setup(current, ["verify-public"], {}, 1);
  assert.match(refused, /\[FIX\] Use a real DNS hostname/);
  assert.match(refused, /retry with npm run setup -- verify-public/);
  assert.ok(!existsSync(join(dir, "setup.lock")));
  progress("Checking the installed version, a stale login and a fresh organizer sign-in");
  assert.match(setup(current, ["status"]), /Local checks passed/);
  const { verifyInstallation, siteProbe } = await script(current, "setup-verify.mjs");
  const verify = (confirm) =>
    verifyInstallation(state(), compose, () => {}, {
      probe: (url) => proxy.probe(siteProbe, url),
      confirm
    });
  await assert.rejects(
    verify(async () => true),
    /No new organizer code sign-in/
  );
  await verify(async () => {
    const cookie = await signIn(site, relay.lines, email);
    const check = await site("/api-proxy/api/auth/session", undefined, cookie);
    return JSON.parse(check.body).identity.role === "ORGANIZER_ADMIN";
  });
  progress("Backing up and restoring an inactive database");
  const selected = state().current;
  const backup = setup(current, ["backup"]).match(/Backup ([0-9a-f]{24})/)[1];
  const copy = setup(current, ["restore", backup]).match(/Restored (recovery_[a-f0-9]{24})/)[1];
  assert.notEqual(copy, selected);
  assert.equal(state().current, selected);
  assert.equal(sql(compose, copy, "SELECT id FROM events WHERE slug='first-free-event'"), eventId);
  await publicEvent();
  if (from !== target) {
    progress("Rolling back to the original database and images");
    setup(current, ["stop"]);
    setup(current, ["switch", original.current]);
    assert.equal(state().current, original.current);
    await publicEvent();
    await signIn(site, relay.lines, email);
  }
}

async function cleanup() {
  if (proxy) await proxy.close();
  if (relay) spawnSync("docker", ["rm", "-f", name], { env, stdio: "ignore" });
  if (existsSync(file)) {
    const saved = state();
    assert.ok(
      saved.selfHost.mail.OTP_DELIVERY_TOKEN === token && /^fairfirst-[a-f0-9]{24}$/.test(saved.project)
    );
    const { dockerFor } = await script(source, "company-stack.mjs");
    dockerFor({ ...saved, current: "tickets" }, dir)(["down", "-v", "--rmi", "local"]);
    removeBuilds(saved.project, env);
  }
  rmSync(tmp, { recursive: true, force: true });
}

try {
  try {
    await exercise();
  } finally {
    const last = stage;
    stage = "cleaning up the temporary Docker project";
    await cleanup();
    stage = last;
  }
  console.log(
    "Clean local installation passed in " +
      Math.round((Date.now() - start) / 1000) +
      "s. Temporary services removed. Public DNS, trusted public HTTPS and real inbox delivery remain separate checks."
  );
} catch {
  console.error("Clean installation incomplete at " + stage + ". See docs/FRESH_INSTALL.md.");
  process.exitCode = 1;
}
