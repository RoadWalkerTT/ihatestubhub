import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import Stripe from "stripe";
import { failureMessage, settings, verifyInbox, verifyStripe } from "./provider-checks.mjs";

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
  let session, setup, intent, refund;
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
      case "POST /v1/payment_intents":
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
  assert.equal(calls.at(-1), "DELETE /v1/customers/cus_pilot");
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
