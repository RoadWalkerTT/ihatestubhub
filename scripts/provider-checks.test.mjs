import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import Stripe from "stripe";
import { DefaultIdentityAdapter } from "../apps/api/dist/adapters/identity.js";
import { StripePaymentAdapter } from "../apps/api/dist/adapters/payment.js";
import { createApp } from "../apps/api/dist/app.js";
import { createDatabase } from "../apps/api/dist/db/client.js";
import { orders, pendingStripeDisputes, tickets } from "../apps/api/dist/db/schema.js";
import { readinessProblems } from "../apps/api/dist/readiness.js";
import { ProviderPilot } from "../apps/api/dist/services/provider-pilot.js";
import { signStripeWebhookPayload } from "../apps/api/dist/services/webhook.service.js";
import {
  failureMessage,
  settings,
  verifyDelivery,
  verifyInbox,
  verifyPilotTarget,
  verifyStripe
} from "./provider-checks.mjs";

const origin = "https://pilot.example.invalid";
const address = randomUUID() + "@example.invalid";
const key = ["sk", "test", randomUUID().replaceAll("-", "")].join("_");
const env = { PILOT_WEB_ORIGIN: origin, PILOT_STRIPE_TEST_KEY: key, PILOT_INBOX: address };

test("sandbox runs require a single explicit opt-in, even with both configurations set", () => {
  assert.deepEqual(settings([], env), { mode: "local" });
  assert.deepEqual(settings(["--stripe-sandbox"], env), { mode: "stripe", origin, key });
  assert.deepEqual(settings(["--email-sandbox"], env), {
    mode: "email",
    origin,
    address,
    expected: "EMAIL_ONLY"
  });
  for (const flags of [["--stripe-sandbox", "--email-sandbox"], ["--sandbox"], ["--email-sandbox", address]])
    assert.throws(() => settings(flags, env));
  for (const value of [
    "",
    "http://pilot.example.invalid",
    origin + "/",
    origin + "?token",
    origin + "/path",
    origin.replace("pilot", "user@pilot")
  ])
    assert.throws(() => settings(["--email-sandbox"], { ...env, PILOT_WEB_ORIGIN: value }));
});

test("rejects live, missing and malformed settings without leaking input or provider errors", () => {
  for (const value of [undefined, key.replace("_test_", "_live_"), key + " ", randomUUID()]) {
    assert.throws(
      () =>
        settings(["--stripe-sandbox"], {
          ...env,
          STRIPE_SECRET_KEY: key,
          PILOT_STRIPE_TEST_KEY: value
        }),
      /PILOT_STRIPE_TEST_KEY/
    );
  }
  assert.throws(() => settings(["--email-sandbox"], { ...env, PILOT_INBOX: undefined }));
  assert.throws(() => settings(["--email-sandbox"], { ...env, PILOT_EXPECTED_LEVEL: "unknown" }));
  assert.equal(
    failureMessage(new Error([key, address, randomUUID()].join(" "))),
    "Provider check failed. Review the private sandbox logs."
  );
});

// Stripe's real SDK serializes every adapter request. This transport serves
// only in-memory fixtures and has no network fallback.
function sandbox({ live = false, endpoint = {}, refundAmount = 100 } = {}) {
  const calls = [];
  let session, setup, intent, refund, disputed;
  const httpClient = Stripe.createFetchHttpClient(async (url, init) => {
    const route = init.method + " " + new URL(url).pathname;
    calls.push(route);
    const form = Object.fromEntries(new URLSearchParams(init.body));
    const metadata = Object.fromEntries(
      Object.entries(form)
        .filter(([k]) => k.startsWith("metadata["))
        .map(([k, v]) => [k.slice(9, -1), v])
    );
    const json = (data) => Response.json({ livemode: false, ...data });
    switch (route) {
      case "GET /v1/balance":
        return json({ livemode: live });
      case "GET /v1/webhook_endpoints":
        return json({
          object: "list",
          has_more: false,
          data: [
            {
              url: origin + "/api-proxy/webhooks/stripe",
              status: "enabled",
              livemode: false,
              enabled_events: ["*"],
              ...endpoint
            }
          ]
        });
      case "POST /v1/checkout/sessions":
        assert.equal(new Headers(init.headers).get("idempotency-key"), "checkout:" + metadata.checkoutId);
        assert.equal(form.success_url, origin + "/?checkout=" + metadata.checkoutId);
        assert.equal(form["payment_intent_data[metadata][checkoutId]"], metadata.checkoutId);
        session ??= {
          id: "cs_pilot",
          status: "open",
          payment_status: "unpaid",
          url: origin,
          metadata,
          mode: form.mode,
          client_reference_id: form.client_reference_id,
          amount_total: Number(form["line_items[0][price_data][unit_amount]"]),
          currency: form["line_items[0][price_data][currency]"]
        };
        return json(session);
      case "POST /v1/checkout/sessions/cs_pilot/expire":
        session.status = "expired";
        return json(session);
      case "GET /v1/checkout/sessions/cs_pilot":
        return json(session);
      case "POST /v1/customers":
        return json({ id: "cus_pilot" });
      case "POST /v1/setup_intents":
        assert.equal(form.payment_method, "pm_card_visa");
        assert.equal(form["automatic_payment_methods[allow_redirects]"], "never");
        assert.equal(form["automatic_payment_methods[enabled]"], "true");
        assert.equal(form.confirm, "true");
        setup = {
          id: "seti_pilot",
          status: "succeeded",
          customer: form.customer,
          usage: form.usage,
          payment_method: "pm_pilot",
          metadata
        };
        return json(setup);
      case "GET /v1/setup_intents/seti_pilot":
        return json(setup);
      case "GET /v1/payment_intents/pi_disputed":
        return json(disputed);
      case "POST /v1/payment_intents":
        if (form.payment_method === "pm_card_createDispute") {
          assert.equal(form["automatic_payment_methods[allow_redirects]"], "never");
          assert.equal(form["automatic_payment_methods[enabled]"], "true");
          assert.equal(form.confirm, "true");
          assert.equal(form.amount, "100");
          assert.equal(metadata.pilotRun, session.client_reference_id);
          assert.equal(refund.metadata.settlement, "exchange-refund:" + metadata.pilotRun);
          disputed = {
            id: "pi_disputed",
            status: "succeeded",
            amount_received: Number(form.amount),
            currency: form.currency,
            metadata
          };
          return json(disputed);
        }
        assert.equal(form.customer, "cus_pilot");
        assert.equal(form.payment_method, setup.payment_method);
        intent = {
          id: "pi_pilot",
          status: "requires_confirmation",
          amount: Number(form.amount),
          currency: form.currency,
          metadata
        };
        return json(intent);
      case "POST /v1/payment_intents/pi_pilot/confirm":
        assert.equal(form.off_session, "true");
        intent.status = "succeeded";
        intent.amount_received = intent.amount;
        return json(intent);
      case "GET /v1/payment_intents/pi_pilot":
        return json(intent);
      case "POST /v1/refunds":
        assert.equal(new Headers(init.headers).get("idempotency-key"), metadata.settlement);
        refund = {
          id: "re_pilot",
          metadata,
          status: "succeeded",
          amount: Number(form.amount),
          currency: intent.currency,
          payment_intent: form.payment_intent
        };
        return json(refund);
      case "GET /v1/refunds/re_pilot":
        return json({ ...refund, amount: refundAmount });
      case "DELETE /v1/customers/cus_pilot":
        return json({ deleted: true });
      default:
        assert.fail("Unexpected Stripe request");
    }
  });
  return { stripe: new Stripe(randomUUID(), { httpClient, maxNetworkRetries: 0 }), calls };
}

test("the SDK and application reconcile expiry, one off-session payment and one refund by ID", async () => {
  const { stripe, calls } = sandbox();
  await verifyStripe(stripe, origin);
  assert.equal(calls.filter((path) => path.endsWith("/confirm")).length, 1);
  assert.equal(calls.filter((path) => path === "POST /v1/refunds").length, 1);
  assert.equal(calls.at(-2), "DELETE /v1/customers/cus_pilot");
  assert.equal(calls.at(-1), "POST /v1/payment_intents");
});

test("live mode or missing webhook coverage stops before the first write", async () => {
  for (const options of [
    { live: true },
    { endpoint: { status: "disabled" } },
    { endpoint: { livemode: true } },
    { endpoint: { url: origin } },
    { endpoint: { enabled_events: ["checkout.session.completed"] } }
  ]) {
    const { stripe, calls } = sandbox(options);
    await assert.rejects(verifyStripe(stripe, origin), /test mode|webhook URL/);
    assert.ok(calls.every((path) => path.startsWith("GET ")));
  }
});

test("receipt mismatch fails closed and cleans up the test customer", async () => {
  const { stripe, calls } = sandbox({ refundAmount: 99 });
  await assert.rejects(verifyStripe(stripe, origin), /refund did not match/);
  assert.equal(calls.at(-1), "DELETE /v1/customers/cus_pilot");
});

test("refuses demo access and exposed codes before asking for inbox input", async () => {
  for (const demoSandboxMode of [true, false]) {
    const request = async (url, init) => {
      assert.equal(init.redirect, "error");
      if (url.endsWith("/health"))
        return Response.json({ service: "ihatestubhub-api", status: "ok", demoSandboxMode });
      assert.equal(demoSandboxMode, false);
      return Response.json(
        { challengeId: randomUUID(), expiresAt: new Date(Date.now() + 60000), code: randomUUID() },
        { status: 201, headers: { "cache-control": "no-store" } }
      );
    };
    await assert.rejects(
      verifyInbox({ base: origin, address, request, readCode: () => assert.fail() }),
      /private ticketing API|exposed code/
    );
  }
});

test("wrong identity levels and insecure cookies fail the inbox check and still revoke the pilot session", async () => {
  for (const secure of [true, false]) {
    const identity = { id: randomUUID(), email: address, role: "FAN", verificationLevel: "EMAIL_ONLY" };
    const cookie = "fth_session_secure=" + randomUUID();
    let loggedOut = false;
    const request = async (url, { headers }) => {
      switch (new URL(url).pathname) {
        case "/api-proxy/health":
          return Response.json({ service: "ihatestubhub-api", status: "ok", demoSandboxMode: false });
        case "/api-proxy/api/auth/fan/request":
          return Response.json(
            { challengeId: randomUUID(), expiresAt: new Date(Date.now() + 60000) },
            { status: 201, headers: { "cache-control": "no-store" } }
          );
        case "/api-proxy/api/auth/otp/verify": {
          const response = Response.json({ identity });
          response.headers.append("set-cookie", "other=discard; Secure");
          response.headers.append(
            "set-cookie",
            cookie + "; HttpOnly; SameSite=Lax" + (secure ? "; Secure" : "")
          );
          return response;
        }
        case "/api-proxy/api/auth/session":
          assert.equal(headers.cookie, cookie);
          return Response.json({ identity: loggedOut ? null : identity });
        case "/api-proxy/api/auth/logout":
          assert.equal(headers.cookie, cookie);
          loggedOut = true;
          return Response.json({ loggedOut });
        default:
          assert.fail("Unexpected inbox request");
      }
    };
    await assert.rejects(
      verifyInbox({
        base: origin + "/api-proxy",
        address,
        expected: "GOV_ID_KYC",
        readCode: () => "0".repeat(6),
        request
      }),
      secure ? /stored verification level/ : /secure session cookie/
    );
    assert.ok(loggedOut);
  }
});

test("offline readiness separates pilot, free-event and live checkout configuration without printing values", () => {
  const free = {
    NODE_ENV: "production",
    COMPANY_ID: "pilot",
    SITE_CONFIG_JSON: "{}",
    DATABASE_URL: "postgresql://postgres/tickets",
    REDIS_URL: "redis://redis",
    PAYMENT_PROVIDER: "mock",
    STRIPE_WEBHOOK_SECRET: randomUUID(),
    IDENTITY_PEPPER: randomUUID(),
    EXTERNAL_ISSUER_WEBHOOK_SECRET: randomUUID(),
    OTP_DELIVERY_URL: origin + "/send",
    OTP_DELIVERY_TOKEN: randomUUID()
  };
  const pilot = {
    ...free,
    WEB_ORIGIN: origin,
    PROVIDER_PILOT: "true",
    PAYMENT_PROVIDER: "stripe",
    STRIPE_SECRET_KEY: key,
    STRIPE_WEBHOOK_SECRET: "whsec_" + randomUUID().replaceAll("-", "")
  };
  const paid = { ...pilot, PROVIDER_PILOT: "false", STRIPE_SECRET_KEY: key.replace("_test_", "_live_") };
  assert.deepEqual(readinessProblems(free, "launch"), []);
  assert.deepEqual(readinessProblems({ ...free, PROVIDER_PILOT: "true", WEB_ORIGIN: origin }, "pilot"), []);
  assert.deepEqual(readinessProblems(paid, "launch"), []);
  assert.deepEqual(
    readinessProblems({ ...pilot, OTP_DELIVERY_URL: "", OTP_DELIVERY_TOKEN: "" }, "pilot"),
    []
  );
  assert.ok(readinessProblems({ ...pilot, PROVIDER_PILOT: "false" }, "launch").length);
  assert.ok(readinessProblems({ ...paid, PROVIDER_PILOT: "true" }, "pilot").length);
  for (const override of [
    { DEMO_SANDBOX_MODE: "true" },
    { SEED_DEMO_DATA: "true" },
    { NODE_ENV: "development" },
    { PROVIDER_PILOT: "true" },
    { REDIS_URL: "" },
    { DATABASE_URL: "file:///tmp" },
    { PGLITE_DATA_DIR: "store" },
    { COMPANY_ID: "INVALID" },
    { ORGANIZER_EMAIL: "invalid" },
    { SITE_CONFIG_JSON: "{" },
    { STRIPE_WEBHOOK_SECRET: randomUUID() },
    { WEB_ORIGIN: origin + "/" },
    { OTP_DELIVERY_URL: "http://relay.invalid" },
    { OTP_DELIVERY_TOKEN: "" },
    { IDENTITY_PEPPER: free.EXTERNAL_ISSUER_WEBHOOK_SECRET },
    { IDENTITY_SMS_TOKEN: randomUUID() },
    { IDENTITY_KYC_URL: origin + "?private", IDENTITY_KYC_TOKEN: randomUUID() },
    { PAYMENT_PROVIDER: "mock" }
  ])
    assert.ok(readinessProblems({ ...paid, ...override }, "launch").length, Object.keys(override).join(","));
  const run = (env, ...args) =>
    spawnSync(process.execPath, ["scripts/check-readiness.mjs", ...args], { env, encoding: "utf8" });
  assert.equal(run(pilot, "--pilot").status, 0);
  const local = run(free);
  assert.equal(local.status, 0);
  assert.match(local.stdout, /\[PASS\] Email relay settings/);
  assert.match(local.stdout, /\[OPTIONAL\] Paid checkout/);
  assert.match(local.stdout, /\[OPTIONAL\] Government ID verification/);
  assert.doesNotMatch(local.stdout, /\[FIX\]/);
  const partial = run(
    {
      ...pilot,
      IDENTITY_SMS_URL: origin,
      IDENTITY_SMS_TOKEN: randomUUID(),
      IDENTITY_KYC_URL: origin,
      OTP_DELIVERY_URL: "http://invalid",
      REDIS_URL: ""
    },
    "--pilot"
  );
  assert.equal(partial.status, 1);
  assert.match(partial.stdout, /\[FIX\] Redis settings/);
  assert.match(partial.stdout, /\[FIX\] Email relay settings/);
  assert.match(partial.stdout, /\[PASS\] SMS verification/);
  assert.match(partial.stdout, /\[FIX\] Government ID verification.*IDENTITY_KYC_TOKEN/);
  assert.match(partial.stderr, /npm run check:readiness -- --pilot/);
  assert.ok(!(partial.stdout + partial.stderr).includes(origin));
  const rejected = run({ ...pilot, SITE_CONFIG_JSON: address, COMPANY_ID: address });
  assert.match(rejected.stdout, /\[FIX\] Company ID.*COMPANY_ID/);
  assert.match(rejected.stdout, /\[FIX\] Site configuration.*SITE_CONFIG_JSON/);
  assert.match(rejected.stderr, /retry with npm run check:readiness\./);
  assert.doesNotMatch(rejected.stderr, /--pilot/);
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /Configuration blocked/);
  for (const privateValue of [
    key,
    address,
    origin,
    pilot.IDENTITY_PEPPER,
    pilot.OTP_DELIVERY_TOKEN,
    pilot.STRIPE_WEBHOOK_SECRET
  ])
    assert.ok(!(rejected.stdout + rejected.stderr).includes(privateValue));
});

test("the remote preflight is read-only and refuses wrong, disabled, demo or unhealthy targets", async () => {
  const site = {
    service: "ihatestubhub-api",
    status: "ok",
    demoSandboxMode: false,
    dbDriver: "postgres",
    coordinator: "redis"
  };
  const target = { origin, mode: "email" };
  const check = (override) =>
    verifyPilotTarget(target, async (url, init) => {
      assert.equal(init.method, "GET");
      assert.equal(init.redirect, "error");
      assert.equal(init.body, undefined);
      const path = new URL(url).pathname;
      const body = {
        "/api-proxy/health": site,
        "/api-proxy/ready": { status: "ready" },
        "/api-proxy/api/pilot": { origin, email: true },
        ...override
      }[path];
      return body ? Response.json(body) : new Response(null, { status: 404 });
    });
  await check({});
  for (const override of [
    { "/api-proxy/health": { ...site, demoSandboxMode: true } },
    { "/api-proxy/health": { ...site, coordinator: "memory" } },
    { "/api-proxy/ready": { status: "unavailable" } },
    { "/api-proxy/api/pilot": null },
    { "/api-proxy/api/pilot": { origin: "https://wrong.example.invalid", email: true } },
    { "/api-proxy/api/pilot": { origin, email: false } }
  ])
    await assert.rejects(check(override), /Pilot unavailable|private pilot|not enabled/);
});

test("signed pilot callbacks are scoped to this run and leave real disputes and sales separate", async (t) => {
  const { stripe } = sandbox();
  const proof = await verifyStripe(stripe, origin);
  const store = await createDatabase({ companyId: "pilot" });
  t.after(() => store.close());
  const webhookSecret = randomUUID();
  const cache = new Set();
  const paymentAdapter = Object.assign(new StripePaymentAdapter(stripe, origin), { stripeLiveMode: false });
  const pilot = new ProviderPilot(
    origin,
    {
      remember: async (key) => cache.add(key),
      received: async (keys) => keys.map((key) => cache.has(key))
    },
    paymentAdapter.pilotDisputeRun.bind(paymentAdapter)
  );
  const deps = {
    db: store.db,
    dbDriver: "postgres",
    coordinatorDriver: "redis",
    webhookSecret,
    identityAdapter: new DefaultIdentityAdapter(randomUUID()),
    paymentAdapter
  };
  const { app } = createApp({ ...deps, pilot });
  const base = origin + "/companies/pilot";
  const request = (url, init) => app.request(url.replace(origin + "/api-proxy", base), init);
  await verifyPilotTarget({ origin, mode: "stripe" }, request);
  await assert.rejects(verifyPilotTarget({ origin, mode: "email" }, request), /not enabled/);
  assert.equal((await app.request("/companies/other/api/pilot")).status, 404);
  assert.equal((await createApp(deps).app.request(base + "/api/pilot")).status, 404);

  // A production-key adapter must refuse a signed test event even outside pilot mode.
  // This event type requires no provider requests.
  const liveAdapter = new StripePaymentAdapter(key.replace("_test_", "_live_"), origin);
  assert.throws(() => createApp({ ...deps, paymentAdapter: liveAdapter, pilot }), /Invalid provider pilot/);
  const production = createApp({ ...deps, paymentAdapter: liveAdapter }).app;
  for (const livemode of [undefined, false, true]) {
    const body = JSON.stringify({ id: "evt_" + randomUUID(), type: "ping", livemode, data: { object: {} } });
    const received = await production.request(base + "/webhooks/stripe", {
      method: "POST",
      headers: { "stripe-signature": signStripeWebhookPayload(body, webhookSecret) },
      body
    });
    assert.equal(received.status, livemode === true ? 200 : 400);
  }

  const deliver = async (type, object, { live = false, secret = webhookSecret, time } = {}) => {
    const body = JSON.stringify({ id: "evt_" + randomUUID(), type, livemode: live, data: { object } });
    return app.request(base + "/webhooks/stripe", {
      method: "POST",
      headers: { "stripe-signature": signStripeWebhookPayload(body, secret, time) },
      body
    });
  };
  const query = (body) =>
    app.request(base + "/api/pilot/receipts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    });
  const reference = "pilot_" + proof.runId;
  const expired = { id: proof.sessionId, status: "expired", client_reference_id: reference };
  const expiry = "checkout.session.expired";
  for (const options of [{ live: true }, { secret: randomUUID() }, { time: 1 }])
    assert.equal((await deliver(expiry, expired, options)).status, 400);
  assert.equal(cache.size, 0);
  assert.equal((await query({ ...proof, extra: true })).status, 400);
  for (let i = 0; i < 2; i++) {
    const delivered = await deliver("charge.dispute.created", {
      id: "dp_pilot",
      payment_intent: proof.intentId
    });
    assert.equal((await delivered.json()).action, "PILOT_RECEIVED");
  }
  assert.equal(cache.size, 1);
  await deliver("refund.created", {
    id: proof.refundId,
    metadata: { settlement: "exchange-refund:" + reference }
  });
  assert.deepEqual(await (await query({ ...proof, runId: randomUUID() })).json(), {
    expiry: false,
    refund: false,
    dispute: false
  });
  assert.deepEqual(await (await query({ ...proof, refundId: "re_other" })).json(), {
    expiry: false,
    refund: false,
    dispute: true
  });
  let waits = 0;
  await verifyDelivery(origin, proof, request, async () => {
    assert.equal(++waits, 1);
    await deliver(expiry, expired);
  });
  assert.equal(waits, 1);
  assert.equal(cache.size, 3);
  for (const key of cache) assert.match(key, /^[a-f0-9]{64}$/);
  for (const table of [orders, tickets, pendingStripeDisputes])
    assert.deepEqual(await store.db.select().from(table), []);
  const ordinary = await deliver("charge.dispute.created", { id: "dp_other", payment_intent: "pi_pilot" });
  assert.equal((await ordinary.json()).action, "DISPUTE_QUEUED");
  assert.equal((await store.db.select().from(pendingStripeDisputes)).length, 1);
});

test("missing signed callbacks cannot pass on a partial receipt", async () => {
  let polls = 0;
  await assert.rejects(
    verifyDelivery(
      origin,
      {},
      async (url, init) => {
        assert.equal(init.method, "POST");
        assert.equal(init.redirect, "error");
        polls++;
        return Response.json({ expiry: true, refund: key, dispute: true });
      },
      async () => {}
    ),
    (error) =>
      failureMessage(error) ===
      "Missing signed Stripe callbacks for refund. Check sandbox delivery before retrying."
  );
  assert.equal(polls, 40);
});
