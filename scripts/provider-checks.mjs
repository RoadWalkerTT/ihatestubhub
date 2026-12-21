import { randomUUID } from "node:crypto";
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
  check(
    args.length === 1 && ["--stripe-sandbox", "--email-sandbox"].includes(args[0]),
    "Use either --stripe-sandbox or --email-sandbox, or omit flags for local tests."
  );
  const origin = env.PILOT_WEB_ORIGIN;
  check(
    origin?.startsWith("https://") && URL.parse(origin)?.origin === origin,
    "Set PILOT_WEB_ORIGIN to the exact HTTPS origin of the isolated pilot."
  );
  if (args[0] === "--stripe-sandbox") {
    check(
      /^[sr]k_test_[a-zA-Z0-9]{16,}$/.test(env.PILOT_STRIPE_TEST_KEY),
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

const events = [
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
  const adapter = new StripePaymentAdapter(stripe, origin);
  const checkout = adapter.hostedCheckout;
  const price = { id: randomUUID(), amountCents: 100, currency: "USD" };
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

  const customer = await stripe.customers.create({ metadata: { pilot: price.id } });
  check(customer.livemode === false, "Unexpected customer mode.");
  try {
    const consentId = randomUUID();
    const setup = await stripe.setupIntents.create({
      customer: customer.id,
      payment_method: "pm_card_visa",
      payment_method_types: ["card"],
      usage: "off_session",
      confirm: true,
      metadata: { checkoutId: consentId, maxAmount: String(price.amountCents), currency: price.currency }
    });
    check(setup.livemode === false && setup.status === "succeeded", "Test card setup failed.");
    const auto = { ...price, id: randomUUID(), consentId, limit: price.amountCents, setupIntentId: setup.id };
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
    const receipt = await adapter.refundOriginalCharge({ ...request, existingRefundId: refund.refundId });
    check(receipt.status === "SUCCEEDED", "Refund unresolved. Inspect the test refund before retrying.");
  } finally {
    await stripe.customers.del(customer.id);
  }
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
