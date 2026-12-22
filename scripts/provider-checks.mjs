import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { stripeMode } from "../apps/api/dist/readiness.js";
import { sessionCookieName } from "@ihatestubhub/core";
import { StripePaymentAdapter } from "../apps/api/dist/adapters/payment.js";

// Only local, fixed messages may reach the terminal. Provider errors can contain
// authorization headers, raw request bodies or evidence of personal identity.
class CheckFailure extends Error {}

function check(ok, message) {
  if (!ok) throw new CheckFailure(message);
}

export function failureMessage(error) {
  return error instanceof CheckFailure
    ? error.message
    : "Provider check failed. Review the private sandbox logs.";
}

export function settings(args, env) {
  if (args.length === 0) return { mode: "local" };
  if (args.length === 1 && args[0] === "--stripe-forwarded") return { mode: "forwarded" };
  check(
    args.length === 1 && ["--stripe-sandbox", "--email-sandbox"].includes(args[0]),
    "Use one of --stripe-forwarded, --stripe-sandbox or --email-sandbox, or omit flags for local tests."
  );
  const origin = env.PILOT_WEB_ORIGIN;
  check(
    origin?.startsWith("https://") && URL.parse(origin)?.origin === origin,
    "Set PILOT_WEB_ORIGIN to the exact HTTPS origin of the isolated pilot."
  );
  if (args[0] === "--stripe-sandbox") {
    check(
      stripeMode(env.PILOT_STRIPE_TEST_KEY) === "test",
      "Supply a Stripe test credential in PILOT_STRIPE_TEST_KEY."
    );
    return { mode: "stripe", origin, key: env.PILOT_STRIPE_TEST_KEY };
  }
  const address = env.PILOT_INBOX?.trim().toLowerCase();
  check(
    address && /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(address),
    "Set PILOT_INBOX to one dedicated test inbox."
  );
  const expected = env.PILOT_EXPECTED_LEVEL ?? "EMAIL_ONLY";
  check(
    ["EMAIL_ONLY", "SMS_CARRIER_VERIFIED", "GOV_ID_KYC"].includes(expected),
    "Invalid PILOT_EXPECTED_LEVEL."
  );
  return { mode: "email", origin, address, expected };
}

async function pilotRequest(origin, path, request, body) {
  const response = await request(origin + "/api-proxy" + path, {
    method: body ? "POST" : "GET",
    ...(body && { headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) }),
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(10000)
  });
  check(
    response.status === 200,
    "Pilot unavailable. Check the HTTPS origin, provider pilot setting and readiness."
  );
  return response.json();
}

export async function verifyPilotTarget({ origin, mode }, request = fetch) {
  const [site, ready, pilot] = await Promise.all(
    ["/health", "/ready", "/api/pilot"].map((path) => pilotRequest(origin, path, request))
  );
  check(
    site.service === "ihatestubhub-api" &&
      site.status === "ok" &&
      site.demoSandboxMode === false &&
      site.dbDriver === "postgres" &&
      site.coordinator === "redis" &&
      ready.status === "ready" &&
      pilot.origin === origin,
    "Expected the configured private pilot with healthy PostgreSQL and Redis."
  );
  check(
    mode === "stripe"
      ? pilot.stripe === true && site.paymentProvider === "stripe"
      : mode === "email" && pilot.email === true,
    "This provider is not enabled on the pilot."
  );
}

export async function verifyDelivery(origin, proof, request = fetch, pause = sleep) {
  let missing;
  for (let attempt = 0; attempt < 40; attempt++) {
    if (attempt) await pause(3000);
    const receipts = await pilotRequest(origin, "/api/pilot/receipts", request, proof);
    missing = ["expiry", "refund", "dispute"].filter((kind) => receipts[kind] !== true);
    if (missing.length === 0) return;
  }
  throw new CheckFailure(
    "Missing signed Stripe callbacks for " + missing.join(", ") + ". Check sandbox delivery before retrying."
  );
}

export const events = [
  "checkout.session.completed",
  "checkout.session.expired",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "refund.created",
  "refund.updated",
  "refund.failed",
  "charge.dispute.created"
];

async function destinationReady(stripe, origin) {
  for await (const endpoint of stripe.webhookEndpoints.list({ limit: 100 })) {
    if (
      endpoint.livemode === false &&
      endpoint.status === "enabled" &&
      endpoint.url === origin + "/api-proxy/webhooks/stripe" &&
      (endpoint.enabled_events.includes("*") ||
        events.every((type) => endpoint.enabled_events.includes(type)))
    )
      return true;
  }
  return false;
}

export async function verifyStripe(stripe, origin) {
  check((await stripe.balance.retrieve()).livemode === false, "Stripe test mode could not be confirmed.");
  check(
    await destinationReady(stripe, origin),
    "Check the test webhook URL, status and event subscriptions."
  );
  return exerciseStripe(stripe, origin);
}

// This preflight is separate from the deployed pilot. A temporary CLI sandbox
// cannot necessarily list registered endpoints or read a balance.
export async function verifyForwardingAccount(stripe, account) {
  check(/^acct_[A-Za-z0-9]+$/.test(account) && (await stripe.accounts.retrieve()).id === account,
    "Expected a dedicated ticket sandbox account.");
  const method = await stripe.paymentMethods.retrieve("pm_card_visa");
  check(method.object === "payment_method" && method.livemode === false &&
    method.type === "card" && method.card?.brand === "visa" && method.customer === null,
    "Stripe test card access required.");
}

export async function verifyForwardedStripe(stripe, account) {
  await verifyForwardingAccount(stripe, account);
  return exerciseStripe(stripe, "https://ticket-pilot.example.invalid");
}

async function exerciseStripe(stripe, origin) {
  const adapter = new StripePaymentAdapter(stripe, origin);
  const checkout = adapter.hostedCheckout;
  const runId = randomUUID();
  const price = { id: "pilot_" + runId, amountCents: 100, currency: "USD" };
  const session = await checkout.create(price);
  try {
    check((await checkout.create(price)) === session, "Checkout retry created a second session.");
    const open = await checkout.read(price, session, false);
    check(open.status === "PENDING" && open.checkoutUrl, "Expected an open hosted checkout.");
  } finally {
    await checkout.expire(session);
  }
  check(
    (await checkout.read(price, session, false)).status === "EXPIRED",
    "Checkout expiry did not reconcile."
  );

  let refundId;
  const customer = await stripe.customers.create({ metadata: { pilot: price.id } });
  check(customer.livemode === false, "Unexpected customer mode.");
  try {
    const consentId = randomUUID();
    const setup = await stripe.setupIntents.create({
      customer: customer.id,
      payment_method: "pm_card_visa",
      automatic_payment_methods: { enabled: true, allow_redirects: "never" },
      usage: "off_session",
      confirm: true,
      metadata: { checkoutId: consentId, maxAmount: String(price.amountCents), currency: price.currency }
    });
    check(setup.livemode === false && setup.status === "succeeded", "Test card setup failed.");
    const auto = { ...price, consentId, limit: price.amountCents, setupIntentId: setup.id };
    const intent = await checkout.createAuto(auto);
    const result = await checkout.readAuto(auto, intent, "confirm");
    check(
      result.status === "PAID" && result.charge.paymentIntentId === intent,
      "Test charge did not reconcile. Inspect the sandbox before retrying."
    );
    const request = {
      originalPaymentIntentId: intent,
      amountCents: price.amountCents,
      currency: price.currency,
      idempotencyKey: "exchange-refund:" + auto.id
    };
    const refund = await adapter.refundOriginalCharge(request);
    refundId = refund.refundId;
    const receipt = await adapter.refundOriginalCharge({ ...request, existingRefundId: refund.refundId });
    check(receipt.status === "SUCCEEDED", "Refund unresolved. Inspect the test refund before retrying.");
  } finally {
    check((await stripe.customers.del(customer.id)).deleted === true, "Verify test customer cleanup.");
  }

  // A separate Stripe test payment produces the dispute callback. No customer
  // order or ticket is created, and this intent is deliberately left disputed.
  const disputed = await stripe.paymentIntents.create(
    {
      amount: price.amountCents,
      currency: price.currency.toLowerCase(),
      confirm: true,
      payment_method: "pm_card_createDispute",
      automatic_payment_methods: { enabled: true, allow_redirects: "never" },
      metadata: { pilotRun: price.id }
    },
    { idempotencyKey: "pilot-dispute:" + runId }
  );
  check(
    disputed.livemode === false &&
      disputed.status === "succeeded" &&
      disputed.amount_received === price.amountCents &&
      disputed.currency === "usd" &&
      disputed.metadata?.pilotRun === price.id,
    "Dispute test payment did not reconcile. Inspect the sandbox before retrying."
  );
  return { runId, sessionId: session, refundId, intentId: disputed.id };
}

export async function verifyInbox({ base, address, expected, readCode, request = fetch }) {
  function send(path, body, cookie) {
    return request(base + path, {
      method: body ? "POST" : "GET",
      headers: {
        ...(cookie && { cookie }),
        ...(body && { origin: new URL(base).origin, "content-type": "application/json" })
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(15000)
    });
  }
  const health = await send("/health");
  const site = await health.json();
  check(
    health.ok &&
      site.status === "ok" &&
      site.service === "ihatestubhub-api" &&
      site.demoSandboxMode === false,
    "Expected a healthy private ticketing API with demo access disabled."
  );
  const response = await send("/api/auth/fan/request", { email: address });
  check(
    response.status === 201 && response.headers.get("cache-control") === "no-store",
    "Email request failed or could be cached."
  );
  const challenge = await response.json();
  check(
    Object.keys(challenge).sort().join() === "challengeId,expiresAt" &&
      challenge.challengeId &&
      Date.parse(challenge.expiresAt) > Date.now(),
    "Expected an unexpired challenge without an exposed code."
  );
  const code = await readCode();
  check(/^\d{6}$/.test(code), "Expected six digits.");
  const verify = () => send("/api/auth/otp/verify", { challengeId: challenge.challengeId, code });
  const login = await verify();
  check(login.status === 200, "Code verification failed.");
  const name = sessionCookieName();
  const header = login.headers
    .getSetCookie()
    .find((value) => value.startsWith(name + "=") || value.startsWith(name + "_"));
  const [cookie, ...flags] = (header ?? "").split(";").map((value) => value.trim());
  const attributes = new Set(flags.map((flag) => flag.toLowerCase()));
  const session = async () => {
    const response = await send("/api/auth/session", undefined, cookie);
    check(response.ok, "Session check failed.");
    return (await response.json()).identity;
  };
  const matches = (identity) =>
    identity?.role === "FAN" && identity.email === address && identity.verificationLevel === expected;
  try {
    check(
      cookie && attributes.has("httponly") && attributes.has("secure") && attributes.has("samesite=lax"),
      "Expected a secure session cookie."
    );
    const { identity } = await login.json();
    const active = await session();
    check(
      matches(identity) && matches(active) && identity.id && identity.id === active.id,
      "Unexpected account, role or stored verification level."
    );
    check((await verify()).status === 400, "The code replay was not rejected as expected.");
  } finally {
    if (cookie) {
      const logout = await send("/api/auth/logout", {}, cookie);
      check(logout.ok && (await session()) === null, "Session revocation failed.");
    }
  }
}
