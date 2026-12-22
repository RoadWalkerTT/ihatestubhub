import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { rootCertificates } from "node:tls";
import { checkRelayCA, guidedEntry, installation, privateDirectory, setup } from "./setup.mjs";
import { configuration, diagnose } from "./setup-diagnostics.mjs";
import { publicSiteAgent } from "./setup-public.mjs";
import { confirmLogin, verifyInstallation } from "./setup-verify.mjs";
import { maintenance } from "./setup-recovery.mjs";
import { managedMail, nextStep, usageReport } from "./managed-hosting.mjs";
import {
  checkRequest,
  createRequest,
  digest,
  readTransfer,
  seal,
  unseal,
  writeTransfer
} from "./move-package.mjs";
import { stageMove } from "./hosting-migration.mjs";
import { backup, copyInstallation, openState, readPrivate, restore, startStack } from "./company-stack.mjs";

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

test("the install trial catches misplaced npm flags before Docker and omits argument values", () => {
  const value = randomUUID();
  for (const [args, config] of [
    [["0a10961"], {}],
    [["--from", value], {}],
    [[], { npm_config_from: value }]
  ]) {
    const result = spawnSync(process.execPath, ["scripts/trial-install.mjs", ...args], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, ...config }
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /npm run trial:install -- --from COMMIT/);
    assert.doesNotMatch(result.stdout, /Checking local Docker/);
    assert.ok(!(result.stdout + result.stderr).includes(value));
  }
});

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

const publicHost = "tickets.example.org";
const dnsAnswers = (v4, v6) => ({ resolve4: async () => v4, resolve6: async () => v6 });

test("public installation checks reject private, missing or mixed DNS before login", async () => {
  for (const host of ["localhost", "192.168.1.1", state.host, "hall.test", "server.local"])
    await assert.rejects(publicSiteAgent(host, dnsAnswers(["1.1.1.1"], [])), /real DNS hostname/);
  for (const resolver of [
    dnsAnswers([], []),
    dnsAnswers(["127.0.0.1"], []),
    dnsAnswers(["1.1.1.1", "169.254.169.254"], []),
    dnsAnswers(["192.168.1.1"], ["2606:4700:4700::1111"]),
    dnsAnswers(["1.1.1.1"], ["::1"]),
    dnsAnswers([], ["::ffff:127.0.0.1"]),
    dnsAnswers([], ["2001:db8::1"]),
    dnsAnswers([], ["fd00::123"]),
    {
      ...dnsAnswers([], []),
      resolve4: async () => {
        throw new Error(env.OTP_DELIVERY_TOKEN);
      }
    }
  ]) {
    let requests = 0;
    await assert.rejects(
      verifyInstallation({ ...state, host: publicHost }, null, () => {}, {
        publicSite: true,
        resolver,
        probe: async () => requests++
      }),
      (error) => /A and AAAA/.test(error.message) && !error.message.includes(env.OTP_DELIVERY_TOKEN)
    );
    assert.equal(requests, 0);
  }
});

test("public verification pins DNS, uses bundled roots and requires both login and confirmation", async () => {
  for (const outcome of ["cancel", "stale", "success"]) {
    const lines = [];
    const compose = (_, { input }) =>
      input.includes("clock_timestamp") ? "1800000000" : outcome === "success" ? "t" : "f";
    const result = verifyInstallation({ ...state, host: publicHost }, compose, (line) => lines.push(line), {
      publicSite: true,
      resolver: {
        resolve4: async () => ["1.1.1.1"],
        resolve6: async () => {
          throw Object.assign(new Error(), { code: "ENODATA" });
        }
      },
      probe: async (url, agent) => {
        assert.equal(url.hostname, publicHost);
        assert.deepEqual(agent.options.ca, rootCertificates);
        agent.options.lookup(publicHost, { all: true }, (error, addresses) => {
          assert.ifError(error);
          assert.deepEqual(addresses, [{ address: "1.1.1.1", family: 4 }]);
        });
        agent.options.lookup("other.example.org", {}, (error) => assert.ok(error));
        if (url.pathname === "/organizer") return true;
        return url.pathname.endsWith("health") ? health : { status: "ready" };
      },
      confirm: async () => outcome !== "cancel"
    });
    if (outcome === "success") await result;
    else await assert.rejects(result, /unconfirmed|No new organizer/);
    assert.ok(lines.some((line) => line.includes("mobile data")));
    assert.equal(
      lines.some((line) => line.includes("Operator confirmed")),
      outcome === "success"
    );
    assert.ok(!lines.join("").includes(env.ORGANIZER_EMAIL));
  }
});

test("the sign-in prompt only accepts yes, hides input and cancels on interrupt or EOF", async () => {
  for (const answer of ["yes\n", "\n", "private-input\n", "\x03", "\x04", ""]) {
    const input = new PassThrough();
    const output = new PassThrough();
    input.isTTY = output.isTTY = true;
    const result = confirmLogin(input, output);
    input.end(answer);
    assert.equal(await result, answer === "yes\n");
    assert.doesNotMatch(output.read().toString(), /private-input/);
  }
  await assert.rejects(confirmLogin(new PassThrough(), new PassThrough()), /interactive terminal/);
});

test("HTTPS verification checks the configured origin and requires a fresh organizer code sign-in", async () => {
  const probes = [];
  const log = [];
  const scripts = [];
  const compose = (_args, { input }) => {
    scripts.push(input);
    return scripts.length === 1 ? "1800000000.123456" : "t";
  };
  await verifyInstallation(state, compose, (line) => log.push(line), {
    probe: async (url) => {
      assert.equal(url.origin, env.SELF_HOST_ORIGIN);
      probes.push(url.pathname);
      return [true, health, { status: "ready" }][probes.length - 1];
    },
    confirm: async () => scripts.length === 1
  });
  assert.deepEqual(probes, ["/organizer", "/api-proxy/health", "/api-proxy/ready"]);
  assert.match(scripts[1], /created_at > to_timestamp\(1800000000\.123456\)/);
  assert.match(scripts[1], /s.revoked_at IS NULL/);
  assert.match(scripts[1], /c.consumed_at IS NOT NULL/);
  assert.match(log.at(-1), /New organizer code sign-in confirmed/);
  for (const value of [env.ORGANIZER_EMAIL, env.OTP_DELIVERY_URL, env.OTP_DELIVERY_TOKEN])
    assert.ok(![...scripts, ...log].join("").includes(value));
});

test("verification fails closed on bad HTTPS, wrong API, cancellation or an old session", async () => {
  for (const failure of ["hostname", "API", "demo", "dependencies", "cancel", "old session", "storage"]) {
    let prompted = false;
    const messages = [];
    const compose = (_args, { input }) => {
      if (failure === "storage") throw new Error(env.ORGANIZER_EMAIL);
      return input.includes("clock_timestamp") ? "1800000000" : "f";
    };
    await assert.rejects(
      verifyInstallation(state, compose, (line) => messages.push(line), {
        probe: async ({ pathname }) => {
          if (failure === "hostname") throw new Error(env.OTP_DELIVERY_TOKEN);
          if (pathname === "/organizer") return true;
          if (pathname.endsWith("/ready"))
            return { status: failure === "dependencies" ? "offline" : "ready" };
          return {
            ...health,
            demoSandboxMode: failure === "demo",
            dbDriver: failure === "API" ? "pglite" : "postgres"
          };
        },
        confirm: async () => {
          prompted = true;
          return failure !== "cancel";
        }
      }),
      (error) => {
        messages.push(error.message);
        return true;
      }
    );
    assert.equal(prompted, ["cancel", "old session"].includes(failure));
    assert.doesNotMatch(messages.join(" "), /New organizer code sign-in confirmed/);
    assert.ok(
      !messages.join(" ").includes(env.OTP_DELIVERY_TOKEN) &&
        !messages.join(" ").includes(env.ORGANIZER_EMAIL)
    );
  }
});

async function report({
  initialized = true,
  schemaMissing = false,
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
    if (args[2] === "postgres") {
      if (input.includes("to_regclass")) return schemaMissing ? "t" : "f";
      if (sql === null) throw new Error("storage query failed");
      return sql;
    }
    if (args[2] === "redis") return pong;
    if (args[2] === "api") return apiSettings;
  }
  const passed = await diagnose(
    { ...state, initialized },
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

test("first start distinguishes an uninitialized schema from unavailable storage", async () => {
  const fresh = await report({ initialized: false, sql: null, schemaMissing: true });
  assert.equal(fresh.passed, false);
  assert.match(fresh.output, /\[FIX\] API initialization/);
  assert.doesNotMatch(fresh.output, /\[FIX\] PostgreSQL/);
  for (const settings of [{ initialized: true, schemaMissing: true }, { initialized: false, schemaMissing: false }]) {
    const failed = await report({ ...settings, sql: null });
    assert.equal(failed.passed, false);
    assert.match(failed.output, /\[FIX\] PostgreSQL/);
  }
});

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

test("maintenance validates IDs and argument counts without reflecting private input", async () => {
  for (const args of [
    ["restore"],
    ["restore", "../" + env.OTP_DELIVERY_TOKEN],
    ["switch", env.ORGANIZER_EMAIL],
    ["upgrade", "now"],
    ["backup", env.OTP_DELIVERY_TOKEN],
    ["restore", "a".repeat(24), "tickets"],
    ["databases", "--verbose"]
  ]) {
    await assert.rejects(
      setup(args),
      (error) =>
        error.message.includes("BACKUP_ID") &&
        !error.message.includes(env.OTP_DELIVERY_TOKEN) &&
        !error.message.includes(env.ORGANIZER_EMAIL)
    );
  }
});

test("maintenance requires an initialized site and stopped applications before any cutover", async () => {
  const selected = { ...state, initialized: true, databases: ["tickets", "recovery_" + "a".repeat(24)] };
  const calls = [];
  const compose = (args) => {
    calls.push(args[0]);
    return "exited\nrunning";
  };
  await assert.rejects(maintenance("backup", undefined, state, "", compose), /initial installation/);
  await assert.rejects(maintenance("switch", "tickets", selected, "", compose), /different database/);
  await assert.rejects(
    maintenance("switch", "recovery_" + "b".repeat(24), selected, "", compose),
    /different database/
  );
  assert.deepEqual(calls, []);
  for (const action of ["switch", "upgrade"]) {
    await assert.rejects(maintenance(action, selected.databases[1], selected, "", compose), /setup -- stop/);
  }
  assert.deepEqual(calls, ["ps", "ps"]);
});

test("a backup for another guided site with the same company ID is rejected before creating storage", async (t) => {
  const dir = temporary(t);
  const first = openState(dir, installation(env), true);
  const second = openState(temporary(t), installation(env), true);
  const key = await backup(
    (args, { stdio }) => {
      if (args.includes("pg_dump")) writeFileSync(stdio[1], "fixture");
      else return first.id;
    },
    first,
    dir
  );
  const file = join(dir, key + ".dump");
  const noDocker = () => assert.fail("Unexpected database access");
  assert.notEqual(first.project, second.project);
  assert.equal(first.id, second.id);
  await assert.rejects(restore(noDocker, second, dir, key), /does not match/);
  chmodSync(file, 0o644);
  await assert.rejects(restore(noDocker, first, dir, key), /does not match/);
  chmodSync(file, 0o600);
  const linked = "b".repeat(24);
  symlinkSync(file, join(dir, linked + ".dump"));
  writeFileSync(join(dir, linked + ".dump.json"), readFileSync(file + ".json"), { mode: 0o600 });
  await assert.rejects(restore(noDocker, first, dir, linked), /does not match/);
});

test("verification failure leaves the last confirmed selection and local image references intact", async (t) => {
  const dir = temporary(t);
  const saved = openState(dir, installation(env), true);
  const file = join(dir, "instance.private.json");
  const original = readFileSync(file);
  const database = "recovery_" + "e".repeat(24);
  const next = {
    ...saved,
    initialized: true,
    databases: ["tickets", database],
    current: database,
    builds: { [database]: database }
  };
  const compose = () => saved.id;
  await assert.rejects(
    startStack(next, dir, async () => true, {
      compose,
      verifyCutover() {
        throw new Error("verification failed");
      }
    }),
    /verification failed/
  );
  assert.ok(readFileSync(file).equals(original));
  writeFileSync(file, JSON.stringify({ ...next, builds: { [database]: "external/image:other" } }));
  assert.throws(() => openState(dir, installation(env), false), /does not match/);
});

function storageFixture(args, { input, stdio } = {}) {
  if (args[0] === "ps") return "exited\nexited";
  if (args.includes("pg_dump")) writeFileSync(stdio[1], "fixture");
  if (input?.includes("installation_scope")) return "venue";
  if (input?.includes("auth_sessions")) return "0";
}

test("an upgrade refuses changed records even when row counts match", async (t) => {
  const dir = temporary(t);
  const saved = openState(dir, installation(env), true);
  const file = join(dir, "instance.private.json");
  saved.initialized = true;
  writeFileSync(file, JSON.stringify(saved));
  const original = readFileSync(file);
  const logs = [];
  let reads = 0;
  const compose = (args, options) => {
    if (options?.input?.includes("count(published)")) {
      reads += 1;
      return reads === 1 ? "1|2|1|10|20|30" : "1|2|1|10|20|31";
    }
    return storageFixture(args, options);
  };
  await assert.rejects(
    maintenance("upgrade", undefined, saved, dir, compose, (line) => logs.push(line)),
    /records differ/
  );
  assert.equal(reads, 2);
  assert.ok(readFileSync(file).equals(original));
  assert.doesNotMatch(logs.join(" "), /Building the API/);
});

test("restoring a backup from an upgraded site remembers its image tag without selecting it", async (t) => {
  const dir = temporary(t);
  const saved = openState(dir, installation(env), true);
  const tag = "recovery_" + "c".repeat(24);
  saved.databases.push(tag);
  saved.builds = { [tag]: tag };
  saved.current = tag;
  const key = await backup(storageFixture, saved, dir);
  saved.current = "tickets";
  const copy = await restore(storageFixture, saved, dir, key);
  const result = openState(dir, installation(env), false);
  assert.equal(result.current, "tickets");
  assert.equal(result.builds[copy], tag);
  assert.notEqual(copy, tag);
});

test("guided managed onboarding reuses private mail validation and ignores ambient deployment settings", async (t) => {
  const dir = temporary(t);
  const mail = await guidedEntry({ ...env, DEMO_SANDBOX_MODE: "true", PAYMENT_PROVIDER: "stripe" }, true);
  assert.deepEqual(Object.keys(mail).sort(), ["ORGANIZER_EMAIL", "OTP_DELIVERY_TOKEN", "OTP_DELIVERY_URL"]);
  const path = join(dir, "settings.private.json");
  writeFileSync(path, JSON.stringify(mail), { mode: 0o600 });
  assert.deepEqual(managedMail(dir), mail);
  writeFileSync(path, JSON.stringify({ ...mail, IDENTITY_SMS_TOKEN: randomUUID() }));
  assert.throws(() => managedMail(dir), /mail-only/);
  writeFileSync(path, JSON.stringify({ ...mail, OTP_DELIVERY_URL: "http://private.invalid" }));
  assert.throws(
    () => managedMail(dir),
    (error) => !error.message.includes("private.invalid") && !error.message.includes(mail.OTP_DELIVERY_TOKEN)
  );
  chmodSync(path, 0o644);
  assert.throws(() => managedMail(dir), /private/);
});

test("only active, unexpired sites offer the organizer link", () => {
  const entry = {
    id: "harbor",
    host: "tickets.example.invalid",
    status: "active",
    expiresAt: Date.now() + 60000
  };
  assert.match(nextStep(entry), /https:\/\/tickets\.example\.invalid\/organizer/);
  for (const [change, action] of [
    [{ status: "pending" }, /Pending.*verify harbor/],
    [{ expiresAt: 1 }, /Expired.*verify harbor/],
    [{ status: "suspended" }, /Suspended.*resume harbor/]
  ]) {
    const message = nextStep({ ...entry, ...change });
    assert.match(message, action);
    assert.doesNotMatch(message, /\/organizer/);
  }
});

test("managed estimates normalize Docker units, include shared costs and reject missing or invalid samples", () => {
  const samples = [
    { CPUPerc: "150.00%", MemUsage: "1GiB / 16GiB" },
    { CPUPerc: "49.5%", MemUsage: "512MiB / 16GiB" },
    { CPUPerc: "0.5%", MemUsage: "524288KiB / 16GiB" }
  ];
  const disk = String(3 * 2 ** 30);
  const rates = { currency: "USD", core: 10, ramGiB: 5, diskGiB: 2, shared: 3 };
  assert.match(usageReport(samples, disk), /CPU cores 2.0000 .*RAM GiB 2.0000 .*PostgreSQL GiB 3.0000/);
  assert.match(usageReport(samples, disk, JSON.stringify(rates)), /estimated USD 39.00/);
  assert.throws(() => usageReport(samples.slice(1), disk));
  assert.throws(() => usageReport(samples, "not a number"));
  for (const change of [{ core: -1 }, { shared: "0" }, { currency: "unknown" }, { extra: randomUUID() }])
    assert.throws(
      () => usageReport(samples, disk, JSON.stringify({ ...rates, ...change })),
      /HOSTING_RATES_JSON/
    );
});

test("a migrated database retains its own identity secret after backup and restore", async (t) => {
  const dir = temporary(t);
  const state = openState(dir, installation(env), true);
  const imported = "recovery_" + "f".repeat(24);
  const secret = "a".repeat(64);
  state.databases.push(imported);
  state.current = imported;
  state.identityPeppers = { [imported]: secret };
  const key = await backup(storageFixture, state, dir);
  const manifest = join(dir, key + ".dump.json");
  assert.ok(!readFileSync(manifest, "utf8").includes(secret));
  state.current = "tickets";
  const restored = await restore(storageFixture, state, dir, key);
  assert.ok(state.identityPeppers[restored] === secret);
  assert.equal(state.identityPeppers.tickets, undefined);
  const wrong = { ...readPrivate(manifest), identityProject: "other" };
  writeFileSync(manifest, JSON.stringify(wrong));
  await assert.rejects(restore(storageFixture, state, dir, key), /does not match/);
  writeFileSync(
    join(dir, "instance.private.json"),
    JSON.stringify({ ...state, identityPeppers: { unknown: secret } })
  );
  assert.throws(() => openState(dir, installation(env), false), /does not match/);
});

test("an offline move cannot take over an installer lock or write under the web registry", async (t) => {
  const dir = temporary(t);
  const routes = temporary(t);
  const entry = { id: "harbor", status: "pending" };
  const previous = process.env.SELF_HOST_DIR;
  t.after(() => {
    if (previous === undefined) delete process.env.SELF_HOST_DIR;
    else process.env.SELF_HOST_DIR = previous;
  });
  process.env.SELF_HOST_DIR = dir;
  const lock = join(dir, "setup.lock");
  writeFileSync(lock, "other installer");
  await assert.rejects(stageMove(join(routes, "registry"), entry, "stage-managed"), /locked/);
  assert.equal(readFileSync(lock, "utf8"), "other installer");
  await assert.rejects(
    stageMove(join(dir, "registry"), entry, "stage-self-host"),
    /outside the web registry/
  );
});

test("a failed copy comparison leaves both selections unchanged without rebinding the database", async (t) => {
  const dir = temporary(t);
  const other = temporary(t);
  const state = openState(dir, installation(env), true);
  const destination = openState(
    other,
    { id: "harbor", host: state.host, api: "http://127.0.0.1:4500" },
    true
  );
  const source = { dir, state, compose: storageFixture };
  let rebound = false;
  const target = {
    dir: other,
    state: destination,
    compose(args, options) {
      if (options?.input?.includes("UPDATE installation_scope")) rebound = true;
      return storageFixture(args, options);
    }
  };
  const file = join(other, "instance.private.json");
  const before = readFileSync(file);
  await assert.rejects(
    copyInstallation(source, target, () => {
      throw new Error("inventory mismatch");
    }),
    /inventory mismatch/
  );
  assert.equal(rebound, false);
  assert.ok(readFileSync(file).equals(before));
  assert.equal(state.current, "tickets");
  assert.deepEqual(destination.databases, ["tickets"]);
});

test("one-time transfer packages bind the exact request, reject tampering and keep secrets private", (t) => {
  const dir = temporary(t);
  const { project } = openState(dir, installation(env), true);
  const binding = digest(randomUUID());
  const { request, release } = createRequest(project, true, binding);
  assert.equal(request.releaseHash, digest(release));
  assert.ok(!JSON.stringify(request).includes(release));
  checkRequest(request, request.id, binding);
  for (const change of [
    { expires: Date.now() - 1 },
    { version: 2 },
    { id: "wrong" },
    { site: "wrong" },
    { key: randomUUID() }
  ]) {
    assert.throws(() => checkRequest({ ...request, ...change }, request.id, binding), /expired/);
  }
  const path = join(dir, "test.dump");
  const file = join(dir, "test.move");
  const content = Buffer.from("PGDMP" + randomUUID());
  const metadata = { pepper: digest(randomUUID()) };
  writeTransfer(path, content);
  assert.throws(() => seal(request, metadata, path, digest("other")), /checksum/);
  const packed = seal(request, metadata, path, digest(content));
  for (const value of [metadata.pepper, request.key, content]) assert.ok(!packed.includes(value));
  writeTransfer(file, packed);
  assert.throws(() => writeTransfer(file, packed), /EEXIST/);
  assert.deepEqual(unseal(request, file), { metadata, dump: content });
  for (const change of [
    { key: digest(randomUUID()) },
    { project: "other" },
    { id: "other" },
    { expires: request.expires + 1 }
  ])
    assert.throws(() => unseal({ ...request, ...change }, file), /authentication failed/);
  for (const index of [0, 15, packed.length - 17, packed.length - 1]) {
    const corrupted = Buffer.from(packed);
    corrupted[index] ^= 1;
    writeFileSync(file, corrupted);
    assert.throws(() => unseal(request, file), /authentication failed/);
  }
  writeFileSync(file, packed.subarray(0, 8));
  assert.throws(() => unseal(request, file), /authentication failed/);
  assert.throws(() => readTransfer(file, 7), /size/);
  chmodSync(file, 0o644);
  assert.throws(() => readTransfer(file), /private regular/);
  symlinkSync(path, join(dir, "alias.move"));
  assert.throws(() => readTransfer(join(dir, "alias.move")), /private regular/);
});
