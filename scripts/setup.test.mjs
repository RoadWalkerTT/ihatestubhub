import assert from "node:assert/strict";
import { hash, randomUUID } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkRelayCA, installation, privateDirectory, setup } from "./setup.mjs";
import { configuration, diagnose } from "./setup-diagnostics.mjs";
import { openState, readPrivate } from "./company-stack.mjs";

const env = {
  SELF_HOST_ORIGIN: "https://tickets.example.invalid",
  ORGANIZER_EMAIL: randomUUID() + "@example.invalid",
  OTP_DELIVERY_URL: "https://mail.example.invalid/send",
  OTP_DELIVERY_TOKEN: randomUUID()
};

function temporary(t) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "guided-site-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("only the three private mail settings configure the initial free-event stack", () => {
  const entry = installation({
    ...env,
    SEED_DEMO_DATA: "true",
    DEMO_SANDBOX_MODE: "true",
    PROVIDER_PILOT: "true",
    PAYMENT_PROVIDER: "stripe",
    STRIPE_SECRET_KEY: randomUUID(),
    DATABASE_URL: "postgres://other/db"
  });
  assert.equal(entry.host, "tickets.example.invalid");
  assert.equal(entry.api, "http://api:4000");
  assert.equal(entry.selfHost.port, "3000");
  assert.deepEqual(Object.keys(entry.selfHost.mail).sort(), [
    "ORGANIZER_EMAIL",
    "OTP_DELIVERY_TOKEN",
    "OTP_DELIVERY_URL"
  ]);
});

test("invalid inputs and command-line credentials fail without disclosing their values", async () => {
  for (const override of [
    { SELF_HOST_ORIGIN: "http://venue.invalid" },
    { SELF_HOST_ORIGIN: env.SELF_HOST_ORIGIN + "/path" },
    { SELF_HOST_ORIGIN: env.SELF_HOST_ORIGIN + ":8443" },
    { SELF_HOST_ORIGIN: "https://user@tickets.example.invalid" },
    { SELF_HOST_ORIGIN: env.SELF_HOST_ORIGIN + "?q=" + env.OTP_DELIVERY_TOKEN },
    { SELF_HOST_PORT: "80" },
    { SELF_HOST_PORT: "65536" },
    { SELF_HOST_PORT: "0.0.0.0:3000" },
    { ORGANIZER_EMAIL: "invalid" },
    { OTP_DELIVERY_TOKEN: undefined },
    { OTP_DELIVERY_TOKEN: "invalid\nvalue" },
    { OTP_DELIVERY_URL: "http://relay.invalid" },
    { OTP_DELIVERY_URL: env.OTP_DELIVERY_URL + "?auth=" + env.OTP_DELIVERY_TOKEN }
  ]) {
    assert.throws(
      () => installation({ ...env, ...override }),
      (error) =>
        ![env.ORGANIZER_EMAIL, env.OTP_DELIVERY_TOKEN, env.OTP_DELIVERY_URL].some((value) =>
          error.message.includes(value)
        )
    );
  }
  await assert.rejects(
    setup(["start", env.OTP_DELIVERY_TOKEN]),
    (error) => !error.message.includes(env.OTP_DELIVERY_TOKEN)
  );
});

test("rejects checkout paths, symlinks, shared folders and unsafe trust files", (t) => {
  const base = temporary(t);
  const dir = join(base, "private");
  assert.throws(() => privateDirectory(".", true), /absolute/);
  assert.throws(() => privateDirectory(process.cwd(), true), /outside/);
  assert.throws(() => privateDirectory(dir, false), /No installation/);
  assert.equal(privateDirectory(dir, true), dir);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  const link = join(base, "link");
  symlinkSync(dir, link);
  assert.throws(() => privateDirectory(link, false), /private/);
  chmodSync(dir, 0o755);
  assert.throws(() => privateDirectory(dir, false), /private/);
  mkdirSync(join(base, "empty"));
  const ca = join(base, "relay-ca.pem");
  symlinkSync(join(base, "empty"), ca);
  assert.throws(() => checkRelayCA(base), /certificate/);
  writeFileSync(join(dir, "relay-ca.pem"), randomUUID());
  assert.throws(() => checkRelayCA(dir), /certificate/);
});

test("a retry preserves generated keys and refuses wrong bindings or exposed state", (t) => {
  const dir = temporary(t);
  const entry = installation(env);
  const original = openState(dir, entry, true);
  const file = join(dir, "instance.private.json");
  const contents = readFileSync(file);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const secrets = Object.values(original.credentials);
  assert.equal(new Set(secrets).size, 5);
  assert.ok(secrets.every((value) => /^[0-9a-f]{64}$/.test(value)));
  assert.ok(openState(dir, entry, true).project === original.project);
  assert.throws(() => openState(dir, { ...entry, host: "other.example.invalid" }, true), /match/);
  assert.throws(() => openState(dir, { ...entry, selfHost: undefined }, false), /match/);
  assert.ok(readFileSync(file).equals(contents));
  chmodSync(file, 0o644);
  assert.throws(() => readPrivate(file), /private/);
});

const state = { ...installation(env), current: "tickets" };
const health = {
  service: "ihatestubhub-api",
  status: "ok",
  dbDriver: "postgres",
  coordinator: "redis",
  demoSandboxMode: false,
  paymentProvider: "mock-psp"
};

async function report({
  services = "postgres\nredis\napi\nweb",
  sql = "venue|t|f",
  pong = "PONG",
  apiSettings = hash("sha256", JSON.stringify([env.OTP_DELIVERY_TOKEN])),
  api = health,
  ready = { status: "ready" }
} = {}) {
  const messages = [];
  const commands = [];
  function compose(args, { input, timeout }) {
    commands.push({ args, input, timeout });
    if (!services) throw new Error(env.OTP_DELIVERY_TOKEN);
    if (args[0] === "ps") return services;
    if (args[2] === "postgres") return sql;
    if (args[2] === "redis") return pong;
    if (args[2] === "api") return apiSettings;
  }
  const passed = await diagnose(
    state,
    compose,
    { OTP_DELIVERY_TOKEN: env.OTP_DELIVERY_TOKEN },
    (line) => messages.push(line),
    async (_, path) => {
      if (path === "health") return api;
      if (!ready) throw new Error(env.ORGANIZER_EMAIL);
      return ready;
    }
  );
  const output = messages.join("\n");
  for (const value of [env.OTP_DELIVERY_TOKEN, env.ORGANIZER_EMAIL]) {
    assert.ok(!output.includes(value));
    assert.ok(!JSON.stringify(commands).includes(value));
  }
  assert.ok(
    commands.every(({ args, timeout }) => ["ps", "exec"].includes(args[0]) && timeout > 0 && timeout <= 10000)
  );
  return { passed, output };
}

test("status separates organizer account readiness from the optional active session", async () => {
  const first = await report();
  assert.equal(first.passed, true);
  assert.match(first.output, /\[PASS\] Organizer account/);
  assert.match(first.output, /\[NEXT\] No active organizer session.*Request a code/);
  const missing = await report({ sql: "venue|f|f" });
  assert.equal(missing.passed, false);
  assert.match(missing.output, /\[FIX\] Organizer account/);
  assert.match(missing.output, /\[SKIP\] Organizer session/);
  assert.doesNotMatch(missing.output, /Request a code/);
});

test("independent checks survive a wrong database binding without suggesting a restart", async () => {
  const { passed, output } = await report({
    sql: env.ORGANIZER_EMAIL + "|t|t",
    pong: env.OTP_DELIVERY_TOKEN,
    services: "postgres redis api"
  });
  assert.equal(passed, false);
  assert.match(output, /\[FIX\] Database binding.*matching volume/);
  assert.match(output, /\[FIX\] Redis/);
  assert.match(output, /\[PASS\] API settings/);
  assert.match(output, /\[FIX\] Website/);
  assert.match(output, /\[SKIP\] Website and API connection/);
  assert.doesNotMatch(output, /session is active|npm run setup/);
});

test("a successful proxy response cannot hide a wrong API mode or failed dependency probe", async () => {
  const demo = await report({ api: { ...health, demoSandboxMode: true } });
  assert.equal(demo.passed, false);
  assert.match(demo.output, /\[FIX\] Website and API.*loopback port/);
  assert.doesNotMatch(demo.output, /\[PASS\] API dependencies/);
  for (const ready of [null, { status: "unavailable" }, {}]) {
    const failed = await report({ ready, sql: "venue|t|t" });
    assert.equal(failed.passed, false);
    assert.match(failed.output, /\[PASS\] Website and API/);
    assert.match(failed.output, /\[FIX\] API dependencies/);
    assert.match(failed.output, /\[PASS\] An organizer session is active/);
  }
});

test("failed Docker commands and an unsafe port plan yield specific redacted fixes", async () => {
  const inventory = await report({ services: "" });
  assert.equal(inventory.passed, false);
  assert.match(inventory.output, /\[FIX\] Service inventory.*docker info/);
  const unavailable = await report({ apiSettings: env.OTP_DELIVERY_TOKEN });
  assert.equal(unavailable.passed, false);
  assert.match(unavailable.output, /\[FIX\] API settings.*Docker access/);
  assert.doesNotMatch(unavailable.output, /settings differ/);
  const messages = [];
  const log = (line) => messages.push(line);
  const plan = {
    services: {
      api: { environment: env, ports: [{ target: 4000 }] },
      postgres: {},
      redis: {},
      web: { ports: [{ target: 3000, published: "3000", host_ip: "127.0.0.1" }] }
    }
  };
  assert.equal(
    configuration(state, () => JSON.stringify(plan), log),
    undefined
  );
  assert.equal(
    configuration(
      state,
      () => {
        throw new Error(env.OTP_DELIVERY_TOKEN);
      },
      log
    ),
    undefined
  );
  assert.match(messages[0], /\[FIX\] Port configuration.*loopback/);
  assert.match(messages[1], /\[FIX\] Compose configuration.*!reset/);
  assert.ok(!messages.join("").includes(env.OTP_DELIVERY_TOKEN));
});
