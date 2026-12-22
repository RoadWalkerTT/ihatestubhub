import assert from "node:assert/strict";
import { hash, randomBytes } from "node:crypto";
import { test } from "node:test";
import { configuration, diagnose, pilotWalletEnabled } from "./setup-diagnostics.mjs";
import { verifyInstallation } from "./setup-verify.mjs";

const value = () => randomBytes(24).toString("hex");
const site = { id: "ticket-pilot", host: "pilot.example.invalid", api: "http://api:4000" };
const origin = "https://" + site.host;
const mail = {
  ORGANIZER_EMAIL: value() + "@example.invalid",
  OTP_DELIVERY_URL: "https://relay.example.invalid/send",
  OTP_DELIVERY_TOKEN: value() + "$relay"
};
const pilot = { STRIPE_SECRET_KEY: "sk_test_" + value(), STRIPE_WEBHOOK_SECRET: "whsec_" + value() };
const state = { ...site, current: "tickets", selfHost: { port: "4001", mail, pilot } };
const api = {
  ...mail,
  ...pilot,
  NODE_ENV: "production",
  PROVIDER_PILOT: "true",
  PAYMENT_PROVIDER: "stripe",
  WEB_ORIGIN: origin,
  COMPANY_ID: site.id,
  DATABASE_URL: "postgres://postgres/tickets",
  REDIS_URL: "redis://redis",
  IDENTITY_PEPPER: value(),
  EXTERNAL_ISSUER_WEBHOOK_SECRET: value(),
  SITE_CONFIG_JSON: JSON.stringify({ site: { title: "Pilot $5" } })
};
const web = { COMPANY_ROUTES_JSON: JSON.stringify([site]), SITE_CONFIG_JSON: api.SITE_CONFIG_JSON };
const health = {
  service: "ihatestubhub-api", status: "ok", dbDriver: "postgres", coordinator: "redis",
  demoSandboxMode: false, paymentProvider: "stripe"
};
const capabilities = { origin, email: true, stripe: true };

function messages() {
  const lines = [];
  return {
    log(line) {
      for (const secret of [...Object.values(mail), ...Object.values(pilot), api.IDENTITY_PEPPER])
        assert.ok(!line.includes(secret), "Diagnostics must omit private settings");
      lines.push(line);
    },
    output: () => lines.join("\n")
  };
}

function plan(env = api, website = web, saved = state) {
  const { log, output } = messages();
  const services = {
    api: { environment: env },
    postgres: {},
    redis: {},
    web: {
      environment: website,
      ports: [{ target: 3000, published: "4001", host_ip: "127.0.0.1" }]
    }
  };
  const compose = () => JSON.stringify({ services }).replaceAll("$", () => "$$");
  const result = configuration(saved, compose, log);
  return { passed: !!result, keyMatches: result?.OTP_DELIVERY_TOKEN === mail.OTP_DELIVERY_TOKEN, output: output() };
}

test("pilot diagnostics require the saved private settings, production access and Stripe test mode", () => {
  const good = plan();
  assert.ok(good.passed && good.keyMatches);
  assert.match(good.output, /Stripe test mode/);
  for (const change of [
    { COMPANY_ID: "venue" }, { WEB_ORIGIN: "https://other.example.invalid" },
    { NODE_ENV: "development" }, { DEMO_SANDBOX_MODE: "true" }, { SEED_DEMO_DATA: "true" },
    { PROVIDER_PILOT: "false" }, { PAYMENT_PROVIDER: "mock" }, { HOSTING_PROJECT: value() },
    { STRIPE_SECRET_KEY: "rk_test_" + value() }, { STRIPE_WEBHOOK_SECRET: "whsec_" + value() },
    { ORGANIZER_EMAIL: "" }, { OTP_DELIVERY_TOKEN: "" }, { OTP_DELIVERY_URL: "" }
  ]) {
    const bad = plan({ ...api, ...change });
    assert.equal(bad.passed, false, Object.keys(change)[0]);
    assert.match(bad.output, /\[FIX\]/);
  }
  const live = { ...pilot, STRIPE_SECRET_KEY: "sk_live_" + value() };
  const bad = plan({ ...api, ...live }, web, { ...state, selfHost: { ...state.selfHost, pilot: live } });
  assert.ok(!bad.passed && !bad.output.includes(live.STRIPE_SECRET_KEY));
  assert.match(bad.output, /Stripe key mode/);
});

test("the web service may receive only the pilot route and public site configuration", () => {
  for (const change of [
    { COMPANY_ROUTES_JSON: "[]" }, { SITE_CONFIG_JSON: "{}" },
    { STRIPE_SECRET_KEY: pilot.STRIPE_SECRET_KEY }, { HOSTING_PROJECT: value() }
  ]) assert.equal(plan(api, { ...web, ...change }).passed, false);
  const leaked = { SITE_CONFIG_JSON: JSON.stringify({ site: { title: mail.OTP_DELIVERY_TOKEN } }) };
  assert.equal(plan({ ...api, ...leaked }, { ...web, ...leaked }).passed, false);
});

function compose(args, { input }) {
  if (args[0] === "ps") return "postgres redis api web";
  if (args[2] === "api") return hash("sha256", JSON.stringify(JSON.parse(input).map(k => api[k])));
  if (args[2] === "redis") return "PONG";
  if (input.includes("installation_scope")) return "ticket-pilot|t|f";
  return input.includes("clock_timestamp") ? "1800000000" : "t";
}

test("pilot readiness checks the published wallet setting before falling back to site defaults", () => {
  const defaults = { features: { wallet: true } };
  assert.equal(pilotWalletEnabled({ defaults, published: null }), true);
  assert.equal(pilotWalletEnabled({ defaults, published: { features: { wallet: false } } }), false);
  assert.equal(pilotWalletEnabled(null), false);
});

test("the local and HTTPS checks require the same active ticket pilot before organizer login", async () => {
  for (const [status, metadata, valid] of [
    [health, capabilities, true],
    [{ ...health, paymentProvider: "mock-psp" }, capabilities, false],
    [health, { ...capabilities, origin: "https://other.example.invalid" }, false],
    [health, { ...capabilities, stripe: false }, false],
    [health, { ...capabilities, email: false }, false],
    [health, null, false]
  ]) {
    const { log, output } = messages();
    const request = async (_, path) => {
      if (path === "health") return status;
      if (path === "ready") return { status: "ready" };
      if (path === "api/pilot" && metadata) return metadata;
      if (path === "api/site") return { defaults: { features: { wallet: true } } };
      throw new Error(pilot.STRIPE_WEBHOOK_SECRET);
    };
    assert.equal(await diagnose(state, compose, api, log, request), valid);
    if (!valid) assert.match(output(), /npm run setup -- pilot start/);
    let prompted = false;
    const verification = verifyInstallation(state, compose, log, {
      probe: async ({ pathname }) => pathname === "/organizer" || request(state, pathname.slice("/api-proxy/".length)),
      confirm: async () => { prompted = true; return true; }
    });
    if (valid) await verification;
    else await assert.rejects(verification, error => !error.message.includes(pilot.STRIPE_WEBHOOK_SECRET));
    assert.equal(prompted, valid);
  }
});
