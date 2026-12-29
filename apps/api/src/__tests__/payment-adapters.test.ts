import { createPaymentAdapter } from "../adapters/configured-payment.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertConfirmedCharge,
  ChargeDeclined,
  MockPaymentAdapter,
  PaymentUnconfirmed,
  StripePaymentAdapter,
  type ChargeResult
} from "../adapters/payment.js";

// Replace the entire SDK transport. No credential or provider connection is needed.
const stripe = vi.hoisted(() => ({
  paymentIntents: { create: vi.fn() },
  setupIntents: { create: vi.fn(), retrieve: vi.fn() },
  refunds: { create: vi.fn() },
  CardError: class extends Error {
    code = "card_declined";
    payment_intent = { status: "requires_payment_method", amount_received: 0 };
  }
}));
vi.mock("stripe", () => ({
  default: class {
    static errors = { StripeCardError: stripe.CardError };
    paymentIntents = stripe.paymentIntents;
    setupIntents = stripe.setupIntents;
    refunds = stripe.refunds;
  }
}));

const owner = { identityId: "buyer", eventId: "show" };
const purchase = { ...owner, amountCents: 6500, currency: "EUR", idempotencyKey: "primary:entry" };
const autoBuy = { ...purchase, idempotencyKey: "exchange:offer", setupIntentId: "seti_fixture" };
const refund = { currency: "EUR", originalPaymentIntentId: "pi_fixture", amountCents: 6500, idempotencyKey: "refund:offer" };
const payout = { ...owner, idempotencyKey: "payout:offer", amountCents: 6500, currency: "EUR", reason: "fixture" };

describe("Payment confirmation boundary", () => {
  it.each([
    { status: undefined }, { status: "processing" }, { paymentIntentId: "" }, { paymentIntentId: " " },
    { amountCents: 6499 }, { currency: "USD" }, { identityId: "other" }, { eventId: "other" },
    { idempotencyKey: "primary:other" }, { paidAt: new Date(NaN) }, { gatewayFeeCents: -1 }
  ])("rejects invalid or unrelated evidence %#", async (change) => {
    const receipt = await new MockPaymentAdapter().createPrimaryCharge(purchase);
    const altered = { ...receipt, ...change } as ChargeResult;
    expect(() => assertConfirmedCharge(altered, purchase)).toThrow(PaymentUnconfirmed);
  });

  it("replays a stable receipt only for the same purchase and method", async () => {
    const adapter = new MockPaymentAdapter();
    const [first, retry] = await Promise.all([
      adapter.createPrimaryCharge(purchase), adapter.createPrimaryCharge(purchase)
    ]);
    assertConfirmedCharge(first, purchase);
    expect(retry).toEqual(first);
    first.paidAt.setTime(0);
    expect(await adapter.createPrimaryCharge(purchase)).toEqual(retry);
    for (const change of [{ identityId: "other" }, { eventId: "other" }, { amountCents: 1 }, { currency: "GBP" }]) {
      await expect(adapter.createPrimaryCharge({ ...purchase, ...change })).rejects.toThrow(PaymentUnconfirmed);
    }
    const setup = await adapter.createWaitlistSetupIntent(owner);
    await expect(adapter.chargeOffSession({ ...purchase, ...setup })).rejects.toThrow(PaymentUnconfirmed);
    expect(adapter.charges.size).toBe(1);
  });

  it("binds mock setup to the buyer and event and remembers a definitive decline", async () => {
    const adapter = new MockPaymentAdapter();
    const input = { ...autoBuy, ...await adapter.createWaitlistSetupIntent(owner) };
    await expect(adapter.chargeOffSession({ ...input, identityId: "other" })).rejects.toThrow(ChargeDeclined);
    await expect(adapter.chargeOffSession({ ...input, eventId: "other" })).rejects.toThrow(ChargeDeclined);
    adapter.failNextOffSessionCharge = true;
    await expect(adapter.chargeOffSession(input)).rejects.toThrow(ChargeDeclined);
    await expect(adapter.chargeOffSession(input)).rejects.toThrow(ChargeDeclined);
    expect(adapter.charges.size).toBe(0);
    const next = { ...input, idempotencyKey: "exchange:next" };
    const paid = await adapter.chargeOffSession(next);
    assertConfirmedCharge(paid, next);
    expect(await adapter.chargeOffSession(next)).toEqual(paid);
    expect(adapter.charges.size).toBe(1);
  });

  it("replays refunds only for the original settlement and never refunds more than was paid", async () => {
    const adapter = new MockPaymentAdapter();
    const paid = await adapter.createPrimaryCharge(purchase);
    const input = { ...refund, originalPaymentIntentId: paid.paymentIntentId };
    const [first, retry] = await Promise.all([adapter.refundOriginalCharge(input), adapter.refundOriginalCharge(input)]);
    expect(retry).toEqual(first);
    for (const change of [
      { originalPaymentIntentId: "other" }, { amountCents: 1 }, { currency: "USD" }, { idempotencyKey: "refund:other" }
    ]) {
      await expect(adapter.refundOriginalCharge({ ...input, ...change })).rejects.toThrow(PaymentUnconfirmed);
    }
    await expect(adapter.issueFallbackPayout({ ...payout, idempotencyKey: input.idempotencyKey }))
      .rejects.toThrow(PaymentUnconfirmed);
    expect(adapter.charges.get(paid.paymentIntentId)?.refundedCents).toBe(input.amountCents);
    expect(adapter.refunds).toHaveLength(1);
  });

  it("replays payouts only to the same seller for the same settlement", async () => {
    const adapter = new MockPaymentAdapter();
    const first = await adapter.issueFallbackPayout(payout);
    expect(await adapter.issueFallbackPayout(payout)).toEqual(first);
    for (const change of [{ identityId: "other" }, { amountCents: 1 }, { currency: "USD" }, { reason: "other" }]) {
      await expect(adapter.issueFallbackPayout({ ...payout, ...change })).rejects.toThrow(PaymentUnconfirmed);
    }
    expect(adapter.fallbackPayouts).toHaveLength(1);
  });

  it("disables every mock payment operation while preserving the provider name", async () => {
    const adapter = new MockPaymentAdapter({ disabled: true });
    expect(adapter.providerName).toBe("mock-psp");
    await expect(adapter.createPrimaryCharge(purchase)).rejects.toThrow(ChargeDeclined);
    await expect(adapter.createWaitlistSetupIntent(owner)).rejects.toThrow(ChargeDeclined);
    await expect(adapter.chargeOffSession(autoBuy)).rejects.toThrow(ChargeDeclined);
    await expect(adapter.refundOriginalCharge(refund)).rejects.toThrow(ChargeDeclined);
    await expect(adapter.issueFallbackPayout(payout)).rejects.toThrow(ChargeDeclined);
    expect(adapter.charges.size + adapter.setupIntents.size + adapter.refunds.length + adapter.fallbackPayouts.length).toBe(0);
  });
});

describe("Stripe payment evidence", () => {
  const adapter = new StripePaymentAdapter("fixture");
  const setup = {
    id: autoBuy.setupIntentId, status: "succeeded", usage: "off_session",
    metadata: { ...owner, flow: "WAITLIST_AUTOBUY" }, customer: "cus_fixture", payment_method: { id: "pm_fixture" }
  };
  const paid = {
    id: "pi_fixture", status: "succeeded", amount: 6500, amount_received: 6500, currency: "eur",
    metadata: { ...owner, flow: "PRIMARY_ISSUANCE", idempotencyKey: purchase.idempotencyKey }
  };
  const offSessionPaid = {
    ...paid, customer: { id: setup.customer }, payment_method: setup.payment_method.id,
    metadata: { ...owner, flow: "EXCHANGE_REISSUE", setupIntentId: setup.id, idempotencyKey: autoBuy.idempotencyKey }
  };

  beforeEach(() => {
    vi.resetAllMocks();
    stripe.setupIntents.retrieve.mockResolvedValue(setup);
  });

  it("requires full Stripe confirmation and sends no primary auto-confirm instruction", async () => {
    stripe.paymentIntents.create.mockResolvedValue(paid);
    const receipt = await adapter.createPrimaryCharge(purchase);
    assertConfirmedCharge(receipt, purchase);
    expect(receipt.paymentIntentId).toBe(paid.id);
    expect(stripe.paymentIntents.create).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 6500, currency: "eur", metadata: paid.metadata }),
      { idempotencyKey: purchase.idempotencyKey }
    );
    expect(stripe.paymentIntents.create.mock.calls[0]?.[0]).not.toHaveProperty("confirm");
  });

  it.each([
    { status: "requires_payment_method" }, { status: "requires_confirmation" }, { status: "requires_action" },
    { status: "requires_capture" }, { status: "processing" }, { status: "canceled" }, { status: undefined },
    { id: " " }, { amount: 6499 }, { amount_received: 0 }, { amount_received: 6501 }, { currency: "usd" },
    { metadata: undefined }, { metadata: { ...paid.metadata, identityId: "other" } },
    { metadata: { ...paid.metadata, eventId: "other" } }, { metadata: { ...paid.metadata, flow: "EXCHANGE_REISSUE" } },
    { metadata: { ...paid.metadata, idempotencyKey: "primary:other" } }
  ])("rejects incomplete or unrelated primary payments %#", async (change) => {
    stripe.paymentIntents.create.mockResolvedValue({ ...paid, ...change });
    await expect(adapter.createPrimaryCharge(purchase)).rejects.toThrow(PaymentUnconfirmed);
  });

  it("returns only confirmed setups and uses their verified customer and method for auto-buy", async () => {
    stripe.setupIntents.create.mockResolvedValue(setup);
    expect(await adapter.createWaitlistSetupIntent(owner)).toEqual({ setupIntentId: setup.id });
    stripe.paymentIntents.create.mockResolvedValue(offSessionPaid);
    assertConfirmedCharge(await adapter.chargeOffSession(autoBuy), autoBuy);
    expect(stripe.setupIntents.retrieve).toHaveBeenCalledWith(setup.id);
    expect(stripe.paymentIntents.create).toHaveBeenCalledWith({
      amount: 6500, currency: "eur", customer: setup.customer, payment_method: setup.payment_method.id,
      confirm: true, off_session: true, metadata: offSessionPaid.metadata
    }, { idempotencyKey: autoBuy.idempotencyKey });
  });

  it.each([
    { status: "requires_action" }, { payment_method: null }, { customer: null }, { usage: "on_session" },
    { metadata: { ...setup.metadata, identityId: "other" } }, { metadata: { ...setup.metadata, eventId: "other" } },
    { metadata: { ...setup.metadata, flow: "other" } }
  ])("never charges with incomplete or unrelated setup %#", async (change) => {
    stripe.setupIntents.create.mockResolvedValue({ ...setup, ...change });
    stripe.setupIntents.retrieve.mockResolvedValue({ ...setup, ...change });
    await expect(adapter.createWaitlistSetupIntent(owner)).rejects.toThrow(ChargeDeclined);
    await expect(adapter.chargeOffSession(autoBuy)).rejects.toThrow(ChargeDeclined);
    expect(stripe.paymentIntents.create).not.toHaveBeenCalled();
  });

  it("requires the exact saved SetupIntent", async () => {
    stripe.setupIntents.retrieve.mockResolvedValue({ ...setup, id: "seti_other" });
    await expect(adapter.chargeOffSession(autoBuy)).rejects.toThrow(ChargeDeclined);
    expect(stripe.paymentIntents.create).not.toHaveBeenCalled();
  });

  it.each([
    { status: "processing" }, { status: "requires_action" }, { amount_received: 0 },
    { amount: 1 }, { currency: "usd" }, { customer: "other" }, { payment_method: "other" },
    { metadata: { ...offSessionPaid.metadata, setupIntentId: "seti_other" } }
  ])("blocks unconfirmed or mismatched auto-buy receipts %#", async (change) => {
    stripe.paymentIntents.create.mockResolvedValue({ ...offSessionPaid, ...change });
    await expect(adapter.chargeOffSession(autoBuy)).rejects.toThrow(PaymentUnconfirmed);
  });

  it("keeps ambiguous failures separate from explicit zero-funds card declines", async () => {
    stripe.paymentIntents.create.mockRejectedValueOnce(new Error("provider detail"));
    await expect(adapter.chargeOffSession(autoBuy)).rejects.toThrow(new PaymentUnconfirmed().message);
    stripe.paymentIntents.create.mockRejectedValueOnce(new stripe.CardError("provider detail"));
    await expect(adapter.chargeOffSession(autoBuy)).rejects.toThrow(ChargeDeclined);
  });

  it("requires a confirmed full refund for the original intent and never invents store credit", async () => {
    const result = { id: "re_fixture", currency: "eur", status: "succeeded", amount: 6500, payment_intent: paid.id };
    for (const change of [{ status: "pending" }, { id: "" }, { amount: 1 }, { currency: "gbp" }, { payment_intent: "other" }]) {
      stripe.refunds.create.mockResolvedValue({ ...result, ...change });
      await expect(adapter.refundOriginalCharge(refund)).rejects.toThrow(PaymentUnconfirmed);
    }
    stripe.refunds.create.mockResolvedValue(result);
    expect(await adapter.refundOriginalCharge(refund)).toEqual({ refundId: result.id, amountCents: 6500 });
    await expect(adapter.issueFallbackPayout(payout)).rejects.toThrow(PaymentUnconfirmed);
  });
});

describe("Beta server payment configuration", () => {
  it("allows the simulator only for a disposable demo", async () => {
    const adapter = createPaymentAdapter({}, false);
    await expect(adapter.createPrimaryCharge(purchase)).rejects.toThrow(ChargeDeclined);
    await expect(createPaymentAdapter({}, true).createPrimaryCharge(purchase)).resolves.toMatchObject({
      status: "succeeded"
    });
    expect(() => createPaymentAdapter({ PAYMENT_PROVIDER: "stripe" }, true)).toThrow();
  });

  it("rejects live, incomplete and unknown configurations without falling back to mock payments", () => {
    for (const env of [
      { PAYMENT_PROVIDER: "stripe", STRIPE_SECRET_KEY: ["sk", "live", "invalid"].join("_") },
      { PAYMENT_PROVIDER: "adyen", ADYEN_API_KEY: "fixture", ADYEN_MERCHANT_ACCOUNT: "fixture", ADYEN_ENVIRONMENT: "live" },
      { PAYMENT_PROVIDER: "tappay", TAPPAY_PARTNER_KEY: "fixture", TAPPAY_MERCHANT_ID: "fixture", TAPPAY_SANDBOX: "false" },
      { PAYMENT_PROVIDER: "stripe" }, { PAYMENT_PROVIDER: "unknown" }
    ]) expect(() => createPaymentAdapter(env, false)).toThrow(/sandbox/);
  });
});
