import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openState, pilotId, readPrivate, settings, writePrivate } from "./company-stack.mjs";
import { existing, guidedPilot, installation, setup } from "./setup.mjs";

const secret = () => randomBytes(20).toString("hex");
function fixture(t) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "pilot-plan-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  return {
    PILOT_DIR: join(dir, "paid"), SELF_HOST_DIR: join(dir, "free"),
    PILOT_WEB_ORIGIN: "https://pilot.example.invalid",
    PILOT_ORGANIZER_EMAIL: randomUUID() + "@example.invalid",
    PILOT_OTP_DELIVERY_TOKEN: secret(), PILOT_OTP_DELIVERY_URL: "https://mail.example.invalid/send",
    PILOT_STRIPE_SECRET_KEY: "rk_test_" + secret(), PILOT_STRIPE_WEBHOOK_SECRET: "whsec_" + secret()
  };
}

function freeSite(env) {
  mkdirSync(env.SELF_HOST_DIR, { mode: 0o700 });
  return openState(env.SELF_HOST_DIR, installation({
    SELF_HOST_ORIGIN: "https://free.example.invalid", SELF_HOST_PORT: "3000",
    ORGANIZER_EMAIL: randomUUID() + "@example.invalid",
    OTP_DELIVERY_TOKEN: secret(), OTP_DELIVERY_URL: env.PILOT_OTP_DELIVERY_URL
  }), true);
}

async function plan(env) {
  const messages = [];
  await setup(["pilot", "plan"], env, line => messages.push(line));
  return messages.join("\n");
}

test("pilot preview writes nothing and uses only explicit test inputs", async t => {
  const env = fixture(t);
  const free = freeSite(env);
  const inputs = { ...env, PAYMENT_PROVIDER: "mock", STRIPE_SECRET_KEY: "sk_live_" + secret() };
  const report = await plan(inputs);
  assert.match(report, /Offline plan only/);
  for (const value of Object.values(inputs)) assert.ok(!report.includes(value));
  assert.equal(existsSync(env.PILOT_DIR), false);
  assert.deepEqual(existing(env.SELF_HOST_DIR), free);
  const entry = await guidedPilot(inputs);
  assert.equal(entry.id, pilotId);
  assert.equal(entry.selfHost.port, "3100");
  const api = settings(env.PILOT_DIR, entry.selfHost);
  assert.equal(api.PAYMENT_PROVIDER, "stripe");
  assert.equal(api.PROVIDER_PILOT, "true");
  assert.equal(api.STRIPE_SECRET_KEY, env.PILOT_STRIPE_SECRET_KEY);
  assert.equal(api.STRIPE_WEBHOOK_SECRET, env.PILOT_STRIPE_WEBHOOK_SECRET);
  assert.equal(settings(env.SELF_HOST_DIR, free.selfHost).STRIPE_SECRET_KEY, "");
});

test("pilot commands reject unexpected arguments and invalid credentials without disclosing values", async t => {
  const env = fixture(t);
  for (const extra of [
    { PILOT_WEB_ORIGIN: "http://pilot.example.invalid" },
    { PILOT_OTP_DELIVERY_URL: "http://mail.example.invalid" },
    { PILOT_STRIPE_SECRET_KEY: "sk_live_" + secret() },
    { PILOT_STRIPE_SECRET_KEY: "rk_live_" + secret() },
    { PILOT_STRIPE_SECRET_KEY: "", STRIPE_SECRET_KEY: env.PILOT_STRIPE_SECRET_KEY },
    { PILOT_STRIPE_WEBHOOK_SECRET: secret() },
    { PILOT_OTP_DELIVERY_TOKEN: env.PILOT_STRIPE_WEBHOOK_SECRET }
  ]) {
    await assert.rejects(plan({ ...env, ...extra }), e =>
      !Object.values({ ...env, ...extra }).filter(Boolean).some(s => e.message.includes(s))
    );
  }
  for (const args of [[], ["start", secret()], ["move-prepare"], ["upgrade"], ["backup"], ["switch", "tickets"]])
    await assert.rejects(setup(["pilot", ...args], env), /Use npm run setup -- pilot/);
  assert.ok(!existsSync(env.PILOT_DIR));
});

test("pilot and free installations cannot share files, routes, ports or Docker projects", async t => {
  const env = fixture(t);
  const free = freeSite(env);
  const alias = env.SELF_HOST_DIR + "-alias";
  symlinkSync(env.SELF_HOST_DIR, alias);
  for (const PILOT_DIR of [env.SELF_HOST_DIR, join(alias, "new"), join(env.SELF_HOST_DIR, ".."), process.cwd()])
    await assert.rejects(plan({ ...env, PILOT_DIR }), /separate PILOT_DIR/);
  assert.ok(!existsSync(join(env.SELF_HOST_DIR, "new")));
  await assert.rejects(plan({ ...env, PILOT_WEB_ORIGIN: "https://free.example.invalid" }), /separate/);
  await assert.rejects(plan({ ...env, PILOT_PORT: free.selfHost.port }), /separate/);
  assert.throws(() => existing(env.SELF_HOST_DIR, true), /Wrong installation mode/);
  mkdirSync(env.PILOT_DIR, { mode: 0o700 });
  const entry = await guidedPilot(env);
  const state = openState(env.PILOT_DIR, entry, true);
  assert.throws(() => existing(env.PILOT_DIR), /Wrong installation mode/);
  const file = join(env.PILOT_DIR, "instance.private.json");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal((await plan({ ...env, PILOT_STRIPE_SECRET_KEY: "" })).includes("saved pilot"), true);
  assert.deepEqual(readPrivate(file), state);
  writePrivate(file, { ...state, project: free.project });
  await assert.rejects(plan(env), /Docker project/);
  writePrivate(file, { ...state, hostingVersion: 1 });
  await assert.rejects(plan(env), /Hosting moves/);
  state.selfHost.pilot.STRIPE_SECRET_KEY = "sk_live_" + secret();
  writePrivate(file, state);
  await assert.rejects(plan(env), /Live credentials are disabled/);
});
