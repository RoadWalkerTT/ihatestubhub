import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
