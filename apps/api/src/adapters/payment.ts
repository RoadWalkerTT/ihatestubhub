import crypto from "node:crypto";
import Stripe from "stripe";
import { StripeCheckout, type HostedCheckout } from "./stripe-checkout.js";
import { estimateGatewayFeeCents } from "@ihatestubhub/core";

export interface ChargeResult {
  paymentIntentId: string;
  paidAt: Date;
  gatewayFeeCents: number;
}

export interface RefundResult {
  status?: "PENDING" | "FAILED" | "SUCCEEDED";
  refundId: string;
  amountCents: number;
}

export interface FallbackPayoutResult {
  payoutId: string;
  method: "ORGANIZER_STORE_CREDIT" | "BANK_TRANSFER_ADAPTER";
  amountCents: number;
}

export interface PaymentAdapter {
  /** A submission alone is inconclusive. Hold these refunds for operator review. */
  readonly refundRequiresReview?: boolean;
  readonly hostedCheckout?: HostedCheckout;
  readonly stripeLiveMode?: boolean;
  readonly providerName: string;
  createPrimaryCharge(input: {
    amountCents: number;
    currency: string;
    identityId: string;
    eventId: string;
    idempotencyKey: string;
  }): Promise<ChargeResult>;
  createWaitlistSetupIntent(input: {
    identityId: string;
    eventId: string;
  }): Promise<{ setupIntentId: string }>;
  chargeOffSession(input: {
    setupIntentId: string;
    amountCents: number;
    currency: string;
    identityId: string;
    eventId: string;
    idempotencyKey: string;
  }): Promise<ChargeResult>;
  refundOriginalCharge(input: {
    existingRefundId?: string;
    currency?: string;
    originalPaymentIntentId: string;
    amountCents: number;
    idempotencyKey: string;
  }): Promise<RefundResult>;
  issueFallbackPayout(input: {
    identityId: string;
    amountCents: number;
    currency: string;
    reason: string;
  }): Promise<FallbackPayoutResult>;
}

/**
 * Deterministic in-memory payment simulator for local dev and automated integration tests.
 * Never holds escrow funds; mirrors Stripe's PaymentIntent, SetupIntent, and Refund contracts.
 */
export class MockPaymentAdapter implements PaymentAdapter {
  readonly providerName = "mock-psp";
  public readonly charges = new Map<string, { amountCents: number; refundedCents: number }>();
  public readonly setupIntents = new Map<string, { identityId: string; eventId: string }>();
  public readonly refunds: Array<{ refundId: string; paymentIntentId: string; amountCents: number }> = [];
  public readonly fallbackPayouts: Array<{ payoutId: string; identityId: string; amountCents: number }> = [];
  public failNextOffSessionCharge = false;

  constructor(private readonly options: { sandbox?: boolean } = {}) {}

  private requireSimulation() {
    if (process.env.NODE_ENV === "production" && !this.options.sandbox) {
      throw new Error("Simulated charges are disabled. Configure a payment provider for paid tickets.");
    }
  }

  async createPrimaryCharge(input: {
    amountCents: number;
    currency: string;
    identityId: string;
    eventId: string;
    idempotencyKey: string;
  }): Promise<ChargeResult> {
    this.requireSimulation();
    const paymentIntentId = `pi_mock_${crypto.randomBytes(8).toString("hex")}`;
    this.charges.set(paymentIntentId, { amountCents: input.amountCents, refundedCents: 0 });
    return {
      paymentIntentId,
      paidAt: new Date(),
      gatewayFeeCents: estimateGatewayFeeCents(input.amountCents)
    };
  }

  async createWaitlistSetupIntent(input: {
    identityId: string;
    eventId: string;
  }): Promise<{ setupIntentId: string }> {
    this.requireSimulation();
    const setupIntentId = `seti_mock_${crypto.randomBytes(8).toString("hex")}`;
    this.setupIntents.set(setupIntentId, input);
    return { setupIntentId };
  }

  async chargeOffSession(input: {
    setupIntentId: string;
    amountCents: number;
    currency: string;
    identityId: string;
    eventId: string;
    idempotencyKey: string;
  }): Promise<ChargeResult> {
    this.requireSimulation();
    if (this.failNextOffSessionCharge) {
      this.failNextOffSessionCharge = false;
      throw new Error("Mock off-session card authorization declined.");
    }
    const paymentIntentId = `pi_mock_reissue_${crypto.randomBytes(8).toString("hex")}`;
    this.charges.set(paymentIntentId, { amountCents: input.amountCents, refundedCents: 0 });
    return {
      paymentIntentId,
      paidAt: new Date(),
      gatewayFeeCents: estimateGatewayFeeCents(input.amountCents)
    };
  }

  async refundOriginalCharge(input: {
    existingRefundId?: string;
    currency?: string;
    originalPaymentIntentId: string;
    amountCents: number;
    idempotencyKey: string;
  }): Promise<RefundResult> {
    const record = this.charges.get(input.originalPaymentIntentId);
    if (record) {
      record.refundedCents += input.amountCents;
    }
    const refundId = `re_mock_${crypto.randomBytes(8).toString("hex")}`;
    this.refunds.push({
      refundId,
      paymentIntentId: input.originalPaymentIntentId,
      amountCents: input.amountCents
    });
    return { refundId, amountCents: input.amountCents };
  }

  async issueFallbackPayout(input: {
    identityId: string;
    amountCents: number;
    currency: string;
    reason: string;
  }): Promise<FallbackPayoutResult> {
    const payoutId = `po_credit_${crypto.randomBytes(8).toString("hex")}`;
    this.fallbackPayouts.push({
      payoutId,
      identityId: input.identityId,
      amountCents: input.amountCents
    });
    return {
      payoutId,
      method: "ORGANIZER_STORE_CREDIT",
      amountCents: input.amountCents
    };
  }
}

/**
 * Hosted Stripe payments with separately authorized off-session exchanges.
 */
export class StripePaymentAdapter implements PaymentAdapter {
  readonly providerName = "stripe";
  private readonly stripe: Stripe;
  readonly hostedCheckout: HostedCheckout;
  readonly stripeLiveMode?: boolean;

  constructor(client: string | Stripe, origin = process.env.WEB_ORIGIN) {
    // Claimable CLI sandboxes issue restricted test-only credentials. They
    // still require signed test events. Deployment readiness stays separate.
    if (typeof client === "string" && /^(?:[sr]k_(?:test|live)|rkcs_test)_/.test(client)) {
      this.stripeLiveMode = client.startsWith("sk_live_") || client.startsWith("rk_live_");
    }
    this.stripe = typeof client === "string" ? new Stripe(client) : client;
    this.hostedCheckout = new StripeCheckout(this.stripe, origin);
  }

  async pilotDisputeRun(intentId: string) {
    if (this.stripeLiveMode !== false) throw new Error("Stripe test account required.");
    try {
      const intent = await this.stripe.paymentIntents.retrieve(
        intentId, {}, { timeout: 8000, maxNetworkRetries: 0 }
      );
      if (intent.id === intentId && intent.livemode === false) return intent.metadata.pilotRun;
    } catch {
      // Never forward Stripe error details.
    }
    throw new Error("Pilot intent unavailable.");
  }

  async createPrimaryCharge(): Promise<ChargeResult> {
    throw new Error("Stripe requires a verified hosted checkout.");
  }

  async createWaitlistSetupIntent(): Promise<{ setupIntentId: string }> {
    throw new Error("Use hosted Auto-Buy consent.");
  }

  async chargeOffSession(): Promise<ChargeResult> {
    throw new Error("Use a persisted Auto-Buy reservation.");
  }

  async refundOriginalCharge(input: {
    existingRefundId?: string;
    currency?: string;
    originalPaymentIntentId: string;
    amountCents: number;
    idempotencyKey: string;
  }): Promise<RefundResult> {
    const refund = input.existingRefundId
      ? await this.stripe.refunds.retrieve(input.existingRefundId)
      : await this.stripe.refunds.create(
          {
            payment_intent: input.originalPaymentIntentId,
            amount: input.amountCents,
            reason: "requested_by_customer",
            metadata: { settlement: input.idempotencyKey }
          },
          { idempotencyKey: input.idempotencyKey }
        );
    if (
      !refund.id ||
      refund.payment_intent !== input.originalPaymentIntentId ||
      refund.amount !== input.amountCents ||
      (input.currency && refund.currency !== input.currency.toLowerCase()) ||
      refund.metadata?.settlement !== input.idempotencyKey ||
      (input.existingRefundId && refund.id !== input.existingRefundId)
    ) {
      throw new Error("Stripe refund did not match the seller settlement.");
    }
    return {
      refundId: refund.id,
      amountCents: refund.amount,
      status:
        refund.status === "succeeded"
          ? "SUCCEEDED"
          : refund.status === "failed" || refund.status === "canceled"
            ? "FAILED"
            : "PENDING"
    };
  }

  async issueFallbackPayout(input: {
    identityId: string;
    amountCents: number;
    currency: string;
    reason: string;
  }): Promise<FallbackPayoutResult> {
    // Organizer store credit fallback when native 180-day refund window is exceeded
    return {
      payoutId: `credit_${crypto.randomBytes(8).toString("hex")}`,
      method: "ORGANIZER_STORE_CREDIT",
      amountCents: input.amountCents
    };
  }
}
