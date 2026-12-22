import { randomUUID } from "node:crypto";
import type Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";
import { createPaymentAdapter } from "../adapters/payment-config.js";
import { AdyenPaymentAdapter } from "../adapters/adyen.js";
import { StripePaymentAdapter, type PaymentAdapter } from "../adapters/payment.js";
import { TapPayPaymentAdapter } from "../adapters/tappay.js";
import type { Price } from "../adapters/stripe-checkout.js";

type Outcome = "open" | "outage" | "expired" | "wrong-amount" | "wrong-currency" | "wrong-reference" | "paid";
type Fixture = {
  adapter: PaymentAdapter;
  outcome: (state: Outcome) => void;
  created: () => number;
  refundCreates: () => number;
  confirmRefund: () => void;
};

// Run this same contract with another adapter's network boundary replaced.
// Keep the real adapter, including validation of the provider receipt.
function hostedContract(label: string, factory: (quote: Price) => Fixture) {
  describe(label, () => {
    const price = () => ({ id: randomUUID(), amountCents: 2500, currency: "USD" });
    it("recovers one reservation across retries, an outage and a repeated paid read", async () => {
      const quote = price(), test = factory(quote);
      const hosted = test.adapter.hostedCheckout!;
      const id = await hosted.create(quote);
      expect(await hosted.create(quote)).toBe(id);
      expect(test.created()).toBe(1);
      expect(await hosted.read(quote, id, false)).toMatchObject({ status: "PENDING" });
      for (const state of ["outage", "wrong-reference", "wrong-amount", "wrong-currency"] as const) {
        test.outcome(state);
        await expect(hosted.read(quote, id, false)).rejects.toThrow();
      }
      test.outcome("paid");
      const result = await hosted.read(quote, id, false);
      if (result.status !== "PAID") throw new Error("A verified payment was expected.");
      const intent = result.charge.paymentIntentId;
      expect(intent.trim()).toBeTruthy();
      await hosted.expire(id);
      expect(await hosted.read(quote, id, true)).toMatchObject({ status: "PAID", charge: { paymentIntentId: intent } });
      const input = {
        originalPaymentIntentId: intent, amountCents: quote.amountCents,
        currency: quote.currency, idempotencyKey: randomUUID()
      };
      const submitted = await test.adapter.refundOriginalCharge(input);
      expect(submitted.status).toBe("PENDING");
      expect(submitted.refundId.trim()).toBeTruthy();
      test.confirmRefund();
      const read = { ...input, existingRefundId: submitted.refundId };
      await expect(test.adapter.refundOriginalCharge({ ...read, amountCents: 1 })).rejects.toThrow();
      await expect(test.adapter.refundOriginalCharge({ ...read, originalPaymentIntentId: randomUUID() })).rejects.toThrow();
      expect(await test.adapter.refundOriginalCharge(read)).toMatchObject({ ...submitted, status: "SUCCEEDED" });
      expect(test.refundCreates()).toBe(1);
      expect(test.created()).toBe(1);
    });

    it("confirms an unpaid expiry independently of a cancel URL", async () => {
      const quote = price(), test = factory(quote);
      const hosted = test.adapter.hostedCheckout!;
      const id = await hosted.create(quote);
      await hosted.expire(id);
      expect(await hosted.read(quote, id, false)).toEqual({ status: "EXPIRED" });
      expect(test.refundCreates()).toBe(0);
    });
  });
}

hostedContract("Stripe hosted purchase contract", quote => {
  let state: Outcome = "open";
  const intent = "pi_" + randomUUID();
  const sessions = new Map<string, string>();
  let refund: Record<string, unknown> | undefined;
  const submit = vi.fn(async (input: Record<string, unknown>) =>
    refund = { ...input, id: "re_" + randomUUID(), status: "pending", currency: "usd" });
  const sdk = {
    checkout: { sessions: {
      async create(body: Stripe.Checkout.SessionCreateParams, options: Stripe.RequestOptions) {
        expect(body.client_reference_id).toBe(quote.id);
        expect(body.line_items?.[0]?.price_data?.unit_amount).toBe(quote.amountCents);
        const key = options.idempotencyKey!;
        expect(key).toBeTruthy();
        if (!sessions.has(key)) sessions.set(key, "cs_" + randomUUID());
        return { id: sessions.get(key) };
      },
      async expire() { if (state !== "paid") state = "expired"; },
      async retrieve(id: string) {
        if (state === "outage") throw new Error();
        const pending = state === "open" || state === "expired";
        return {
          id, mode: "payment", status: pending ? state : "complete", payment_status: pending ? "unpaid" : "paid",
          client_reference_id: quote.id, metadata: { checkoutId: quote.id },
          currency: "usd", amount_total: quote.amountCents,
          url: "https://checkout.example.invalid/" + id,
          payment_intent: pending ? null : {
            id: intent, status: "succeeded", currency: state === "wrong-currency" ? "eur" : "usd",
            amount_received: state === "wrong-amount" ? 1 : quote.amountCents,
            metadata: { checkoutId: state === "wrong-reference" ? randomUUID() : quote.id }
          }
        };
      }
    } },
    refunds: { create: submit, async retrieve() { return refund; } }
  };
  return {
    adapter: new StripePaymentAdapter(sdk as unknown as Stripe, "https://venue.example.invalid"),
    outcome(value) { state = value; },
    created: () => sessions.size,
    refundCreates: () => submit.mock.calls.length,
    confirmRefund() { refund!.status = "succeeded"; }
  };
});

for (const kind of ["adyen", "tappay"] as const) {
  it(`keeps the ${kind} experiment off production servers and live endpoints`, () => {
    const env = {
      PAYMENT_PROVIDER: kind, ADYEN_API_KEY: randomUUID(), ADYEN_MERCHANT_ACCOUNT: randomUUID(),
      TAPPAY_PARTNER_KEY: randomUUID(), TAPPAY_MERCHANT_ID: randomUUID()
    };
    expect(createPaymentAdapter(false, env).providerName).toBe(kind);
    expect(() => createPaymentAdapter(false, { ...env, NODE_ENV: "production" })).toThrow(/test mode/);
    expect(() => createPaymentAdapter(true, {
      ...env, ADYEN_ENVIRONMENT: "live", TAPPAY_SANDBOX: "false"
    })).toThrow(/test mode/);
  });

  it(kind + " keeps uncertain refunds out of the success path and never repeats a create on lookup", async () => {
    const secret = randomUUID();
    let response: Record<string, unknown> = { status: 0 };
    const send = vi.fn(async (_url: RequestInfo | URL, options?: RequestInit) => {
      expect(options?.redirect).toBe("error");
      expect(options?.signal).toBeInstanceOf(AbortSignal);
      return Response.json(response);
    });
    const adapter = kind === "adyen"
      ? new AdyenPaymentAdapter({ apiKey: secret, merchantAccount: randomUUID(), fetchImpl: send })
      : new TapPayPaymentAdapter({ partnerKey: secret, merchantId: randomUUID(), fetchImpl: send });
    const input = {
      amountCents: 1200, currency: "USD", idempotencyKey: randomUUID(), originalPaymentIntentId: randomUUID()
    };
    expect(adapter.refundRequiresReview).toBe(true);
    for (const bad of [{ currency: "XYZ" }, { amountCents: 0 }, { amountCents: 1.2 }, { existingRefundId: randomUUID() }])
      await expect(adapter.refundOriginalCharge({ ...input, ...bad })).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    await expect(adapter.refundOriginalCharge(input)).rejects.toThrow(/reference/);
    response = { status: 1, resultCode: "Refused", refusalReason: secret, msg: secret };
    await expect(adapter.refundOriginalCharge(input)).rejects.toThrow(/declined the request\.$/);
    const id = randomUUID();
    response = { status: 0, pspReference: id, bank_transaction_id: id };
    const result = await adapter.refundOriginalCharge(input);
    expect(result).toEqual({ refundId: id, amountCents: 1200, status: "PENDING" });
    const body = JSON.parse(String(send.mock.lastCall![1]!.body));
    expect(body.amount).toEqual(kind === "adyen" ? { value: 1200, currency: "USD" } : 12);
    expect(send).toHaveBeenCalledTimes(3);
  });
}
