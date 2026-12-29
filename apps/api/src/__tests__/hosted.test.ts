import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHostedProvider, createPaymentAdapter } from "../adapters/configured-payment.js";
import { randomUUID } from "node:crypto";
import { OPENAPI_SPEC } from "../openapi.js";
import { StripeHostedProvider } from "../adapters/hosted.js";
import { PaymentUnconfirmed } from "../adapters/payment.js";

// No SDK transport or provider credentials are used.
const sdk = vi.hoisted(() => ({
  sessions: { create: vi.fn(), retrieve: vi.fn(), expire: vi.fn() },
  intent: vi.fn(),
  refund: vi.fn()
}));
vi.mock("stripe", () => ({
  default: class {
    checkout = { sessions: sdk.sessions };
    paymentIntents = { retrieve: sdk.intent };
    refunds = { create: sdk.refund };
  }
}));

const origin = "https://tickets.example.invalid";
const synthetic = ["sk", "test", "fixture"].join("_");
const provider = new StripeHostedProvider(synthetic, origin + "/");
const input = { id: "checkout_fixture", amountCents: 1500, currency: "HKD", expiresAt: new Date("2030-05-01T12:00:00Z") };
const metadata = { checkoutId: input.id };
const session = {
  id: "cs_test_fixture", mode: "payment", ui_mode: "hosted_page", livemode: false,
  amount_total: 1500, currency: "hkd", expires_at: input.expiresAt.getTime() / 1000,
  metadata, status: "open", payment_status: "unpaid", payment_intent: null,
  success_url: origin + "/?checkout=return", cancel_url: origin + "/?checkout=cancel",
  url: "https://checkout.stripe.com/c/pay/cs_test_fixture"
};
const charge = {
  id: "ch_fixture", status: "succeeded", livemode: false, paid: true, captured: true,
  amount: 1500, currency: "hkd", amount_captured: 1500, payment_intent: "pi_fixture",
  disputed: false, refunded: false, amount_refunded: 0, refunds: { has_more: false, data: [] }
};
const intent = {
  id: "pi_fixture", status: "succeeded", metadata, livemode: false,
  currency: "hkd", amount: 1500, amount_received: 1500, latest_charge: charge
};
const paid = { ...session, status: "complete", payment_status: "paid", url: null, payment_intent: intent };
const refund = {
  id: "re_fixture", status: "succeeded", charge: charge.id, metadata,
  payment_intent: intent.id, amount: 1500, currency: "hkd"
};
const retrieve = () => provider.retrieve(input, session.id);
const refundKey = "refund:" + input.id;
const refundOrder = () => provider.refund(input, intent.id, refundKey);
const withRefund = (status: string, amount = 1500) => ({
  ...intent, latest_charge: {
    ...charge, amount_refunded: status === "failed" ? 0 : amount, refunded: status !== "failed" && amount === 1500,
    refunds: { has_more: false, data: [{ ...refund, amount, status }] }
  }
});

beforeEach(() => {
  vi.resetAllMocks();
  sdk.sessions.create.mockResolvedValue(session);
  sdk.sessions.retrieve.mockResolvedValue(session);
  sdk.intent.mockResolvedValue(intent);
  sdk.refund.mockResolvedValue(refund);
});

describe("Hosted test Checkout", () => {
  it("requires a fixed HTTPS origin and a server-side sandbox credential", () => {
    for (const unsafe of ["", "http://example.invalid", origin + "/path", origin + "?q=1", origin + "#x",
      "https://user:demo" + "@" + "example.invalid"]) {
      expect(() => new StripeHostedProvider(synthetic, unsafe)).toThrow(PaymentUnconfirmed);
    }
    for (const bad of ["", "invalid", ["sk", "live", "fixture"].join("_"), ["pk", "test", "fixture"].join("_")]) {
      expect(() => new StripeHostedProvider(bad, origin)).toThrow(PaymentUnconfirmed);
    }
  });

  it("creates a stable card-only session, with no buyer data or session references in return links", async () => {
    const expected = { id: session.id, status: "OPEN", url: session.url };
    expect(await provider.create(input)).toEqual(expected);
    expect(await provider.create(input)).toEqual(expected);
    expect(sdk.sessions.create.mock.calls[0]).toEqual(sdk.sessions.create.mock.calls[1]);
    expect(sdk.sessions.create).toHaveBeenCalledWith({
      mode: "payment", ui_mode: "hosted_page", allowed_payment_method_types: ["card"],
      adaptive_pricing: { enabled: false }, expires_at: session.expires_at,
      success_url: session.success_url, cancel_url: session.cancel_url,
      metadata, payment_intent_data: { metadata },
      line_items: [{ quantity: 1, price_data: {
        currency: "hkd", unit_amount: 1500, product_data: { name: "Event ticket" }
      } }],
      expand: ["payment_intent.latest_charge.refunds"]
    }, { idempotencyKey: "checkout:" + input.id });
  });

  it("rejects invalid inputs before sending a request", async () => {
    for (const change of [{ amountCents: 0 }, { amountCents: 1.5 }, { currency: "HK" }, { id: " " },
      { expiresAt: new Date(NaN) }]) {
      await expect(provider.create({ ...input, ...change })).rejects.toThrow(PaymentUnconfirmed);
    }
    await expect(provider.retrieve(input, "cs_live_fixture")).rejects.toThrow(PaymentUnconfirmed);
    await expect(provider.refund(input, intent.id, "")).rejects.toThrow(PaymentUnconfirmed);
    expect(sdk.intent).not.toHaveBeenCalled();
    expect(sdk.sessions.create).not.toHaveBeenCalled();
    expect(sdk.sessions.retrieve).not.toHaveBeenCalled();
  });

  it("rejects unrelated, ambiguous or unsafe hosted destinations", async () => {
    for (const change of [{ url: "bad" }, { url: "http://checkout.stripe.com/c/pay/" + session.id },
      { url: "https://checkout.stripe.com.example.invalid/c/pay/" + session.id },
      { url: session.url + "_other" }, { success_url: origin }, { cancel_url: origin }, { payment_status: "paid" }]) {
      sdk.sessions.create.mockResolvedValueOnce({ ...session, ...change });
      await expect(provider.create(input)).rejects.toThrow(PaymentUnconfirmed);
    }
  });

  it("does not convert unpaid completion or processing into an admission or a release", async () => {
    sdk.sessions.retrieve.mockResolvedValueOnce({ ...session, status: "complete" });
    expect(await retrieve()).toEqual({ id: session.id, status: "PENDING" });
    sdk.sessions.retrieve.mockResolvedValueOnce({ ...session, payment_intent: {
      ...intent, latest_charge: null, status: "processing", amount_received: 0
    } });
    expect(await provider.expire(input, session.id)).toEqual({ id: session.id, status: "PENDING" });
    expect(sdk.sessions.expire).not.toHaveBeenCalled();
  });

  it("releases only an expired and unpaid session with no unresolved intent", async () => {
    sdk.sessions.expire.mockResolvedValueOnce({ ...session, status: "expired", url: null });
    expect(await provider.expire(input, session.id)).toEqual({ id: session.id, status: "EXPIRED" });
    expect(sdk.sessions.expire).toHaveBeenCalledWith(session.id, expect.anything(), { idempotencyKey: "expire:" + input.id });
    const canceled = { ...intent, amount_received: 0, status: "canceled" };
    sdk.sessions.retrieve.mockResolvedValueOnce({ ...session, status: "expired", payment_intent: { ...canceled, latest_charge: null } });
    expect(await retrieve()).toEqual({ id: session.id, status: "EXPIRED" });
    sdk.sessions.retrieve.mockResolvedValueOnce({ ...session, status: "expired", payment_intent: canceled });
    await expect(retrieve()).rejects.toThrow(PaymentUnconfirmed);
    sdk.sessions.retrieve.mockResolvedValueOnce({ ...session, status: "expired", payment_intent: intent });
    await expect(retrieve()).rejects.toThrow(PaymentUnconfirmed);
    sdk.sessions.retrieve.mockResolvedValueOnce({ ...session, status: "expired",
      payment_intent: { ...intent, amount_received: 0, status: "processing", latest_charge: null } });
    await expect(retrieve()).rejects.toThrow(PaymentUnconfirmed);
  });

  it("recovers a cancellation racing payment by reading the current session", async () => {
    sdk.sessions.expire.mockRejectedValueOnce(new Error("already completed"));
    sdk.sessions.retrieve.mockResolvedValueOnce(session).mockResolvedValueOnce(paid);
    expect(await provider.expire(input, session.id)).toEqual({
      id: session.id, status: "PAID", paymentIntentId: intent.id, refundedCents: 0, disputed: false
    });
    expect(sdk.sessions.retrieve).toHaveBeenCalledTimes(2);
    expect(sdk.sessions.retrieve).toHaveBeenCalledWith(session.id, { expand: ["payment_intent.latest_charge.refunds"] });
  });

  it("requires the exact test session, amount, mode, currency, checkout and expiry", async () => {
    for (const change of [{ id: "cs_test_other" }, { mode: "setup" }, { ui_mode: "elements" }, { livemode: true },
      { amount_total: 100 }, { currency: "eur" }, { metadata: {} }, { expires_at: 0 },
      { status: "open" }, { payment_intent: intent.id }, { payment_intent: null }]) {
      sdk.sessions.retrieve.mockResolvedValueOnce({ ...paid, ...change });
      await expect(retrieve()).rejects.toThrow(PaymentUnconfirmed);
    }
  });

  it("requires expanded, successful and captured payment evidence even for a paid session", async () => {
    for (const change of [{ id: "" }, { metadata: {} }, { livemode: true }, { currency: "gbp" }, { amount: 1 },
      { amount_received: 1499 }, { status: "requires_capture" }, { latest_charge: null }, { latest_charge: charge.id }]) {
      sdk.sessions.retrieve.mockResolvedValueOnce({ ...paid, payment_intent: { ...intent, ...change } });
      await expect(retrieve()).rejects.toThrow(PaymentUnconfirmed);
    }
    for (const change of [{ payment_intent: "pi_other" }, { status: "failed" }, { livemode: true }, { paid: false },
      { amount: 1 }, { currency: "eur" }, { captured: false }, { amount_captured: 1499 },
      { disputed: undefined }, { amount_refunded: 1 }, { refunds: { has_more: true, data: [] } }]) {
      sdk.sessions.retrieve.mockResolvedValueOnce({ ...paid, payment_intent: { ...intent, latest_charge: { ...charge, ...change } } });
      await expect(retrieve()).rejects.toThrow(PaymentUnconfirmed);
    }
  });

  it("sanitizes ambiguous SDK failures", async () => {
    sdk.sessions.create.mockRejectedValueOnce(new Error("private provider detail"));
    sdk.sessions.retrieve.mockRejectedValueOnce(new Error("private provider detail"));
    sdk.refund.mockRejectedValueOnce(new Error("private provider detail"));
    for (const operation of [() => provider.create(input), retrieve, refundOrder]) {
      await expect(operation()).rejects.toEqual(new PaymentUnconfirmed());
    }
  });
});

describe("Hosted refunds and disputes", () => {
  it("reports a disputed charge and never starts a conflicting refund", async () => {
    const disputed = { ...intent, latest_charge: { ...charge, disputed: true } };
    sdk.sessions.retrieve.mockResolvedValueOnce({ ...paid, payment_intent: disputed });
    expect(await retrieve()).toMatchObject({ disputed: true, refundedCents: 0 });
    sdk.intent.mockResolvedValueOnce(disputed);
    await expect(refundOrder()).rejects.toThrow(PaymentUnconfirmed);
    expect(sdk.refund).not.toHaveBeenCalled();
  });

  it("replays a full refund with one stable provider key and validates both references", async () => {
    expect(await refundOrder()).toBe("SUCCEEDED");
    expect(await refundOrder()).toBe("SUCCEEDED");
    expect(sdk.refund.mock.calls[0]).toEqual(sdk.refund.mock.calls[1]);
    expect(sdk.refund).toHaveBeenCalledWith({
      payment_intent: intent.id, amount: input.amountCents, metadata
    }, { idempotencyKey: refundKey });
    for (const change of [{ id: "" }, { payment_intent: "pi_other" }, { charge: "ch_other" }, { amount: 1 },
      { currency: "eur" }, { metadata: {} }, { status: "unknown" }]) {
      sdk.refund.mockResolvedValueOnce({ ...refund, ...change });
      await expect(refundOrder()).rejects.toThrow(PaymentUnconfirmed);
    }
  });

  it("blocks partial or unrelated refunds before sending money", async () => {
    for (const change of [{ id: "other" }, { currency: "EUR" }, { amountCents: 1 }]) {
      await expect(provider.refund({ ...input, ...change }, intent.id, refundKey)).rejects.toThrow(PaymentUnconfirmed);
    }
    const partial = withRefund("succeeded", 250);
    sdk.sessions.retrieve.mockResolvedValueOnce({ ...paid, payment_intent: partial });
    expect(await retrieve()).toMatchObject({ refundedCents: 250 });
    sdk.intent.mockResolvedValueOnce(partial);
    await expect(refundOrder()).rejects.toThrow(PaymentUnconfirmed);
    expect(sdk.refund).not.toHaveBeenCalled();
  });

  it.each([
    ["succeeded", "SUCCEEDED", { refundedCents: 1500 }],
    ["pending", "PENDING", { refundedCents: 0, refundPending: true }],
    ["failed", "FAILED", { refundedCents: 0, refundFailed: true }]
  ] as const)("recovers a %s refund from the charge without creating another", async (status, expected, summary) => {
    const existing = withRefund(status);
    sdk.sessions.retrieve.mockResolvedValueOnce({ ...paid, payment_intent: existing });
    expect(await retrieve()).toMatchObject(summary);
    sdk.intent.mockResolvedValueOnce(existing);
    expect(await refundOrder()).toBe(expected);
    expect(sdk.refund).not.toHaveBeenCalled();
  });
});

it("documents authenticated checkout projections, signed notifications and the optional event price", () => {
  const { paths, components: { schemas } } = OPENAPI_SPEC;
  const draft = paths["/api/organizer/events"].post.requestBody.content["application/json"].schema;
  expect(draft.properties.priceCents).toMatchObject({ minimum: 100, maximum: 9_999_999 });
  expect(draft.required).not.toContain("priceCents");
  expect(schemas.Event.properties.paidAdmission.type).toBe("boolean");
  expect(paths["/health"].get.responses["200"].content["application/json"].schema.required).toContain("hostedCheckout");

  const start = paths["/api/checkouts"].post;
  expect(start.requestBody.content["application/json"].schema).toMatchObject({
    additionalProperties: false, required: ["requestId", "eventId", "tierId"]
  });
  expect(start.security).toEqual([{ bearerAuth: [] }, { cookieAuth: [] }]);
  expect(start.responses["200"].content["application/json"].schema.properties).toHaveProperty("url");
  expect(paths["/api/organizer/payments/{id}/sync"].post.responses["200"].content["application/json"].schema.properties)
    .not.toHaveProperty("url");
  expect(Object.keys(schemas.Checkout.properties)).toEqual([
    "id", "eventId", "tierId", "orderId", "amountCents", "currency", "status", "createdAt", "expiresAt", "refundedCents"
  ]);
  expect(schemas.OrganizerPayment.properties.canRefund.type).toBe("boolean");
  expect(paths["/webhooks/stripe"].post.security).toEqual([{ stripeSignature: [] }]);
  expect(Object.keys(paths["/webhooks/stripe"].post.responses)).toEqual(["200", "400", "413", "503"]);
});

it("defaults to disabled and binds the private installation to its HTTPS mail origin", () => {
  const env = {
    PAYMENT_PROVIDER: "stripe", STRIPE_SECRET_KEY: synthetic, STRIPE_CHECKOUT_ORIGIN: origin,
    PUBLIC_WEB_URL: origin, STRIPE_WEBHOOK_SECRET: randomUUID(), IDENTITY_PEPPER: randomUUID(),
    PGLITE_DATA_DIR: "isolated-test"
  };
  const adapter = createPaymentAdapter(env, false);
  expect(createHostedProvider({}, adapter, false)).toBeUndefined();
  expect(createHostedProvider(env, adapter, true)).toBeInstanceOf(StripeHostedProvider);
  expect(() => createHostedProvider(env, adapter, false)).toThrow();
  expect(() => createHostedProvider(env, createPaymentAdapter({}, true), true)).toThrow();
  for (const invalid of [
    { PUBLIC_WEB_URL: "https://other.example.invalid" }, { STRIPE_WEBHOOK_SECRET: "" },
    { IDENTITY_PEPPER: "" }, { PGLITE_DATA_DIR: "" }, { DEMO_SANDBOX_MODE: "true" }, { SEED_DEMO_DATA: "true" }
  ]) expect(() => createHostedProvider({ ...env, ...invalid }, adapter, true)).toThrow();
});
