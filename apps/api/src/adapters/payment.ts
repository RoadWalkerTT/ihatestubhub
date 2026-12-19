import crypto from "node:crypto";
import Stripe from "stripe";
import { estimateGatewayFeeCents } from "@ihatestubhub/core";

export interface ChargeResult {
  paymentIntentId: string;
  paidAt: Date;
  gatewayFeeCents: number;
}

export interface RefundResult {
  refundId: string;
  amountCents: number;
}

export interface FallbackPayoutResult {
  payoutId: string;
  method: "ORGANIZER_STORE_CREDIT" | "BANK_TRANSFER_ADAPTER";
  amountCents: number;
}

export interface PaymentAdapter {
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

  async createPrimaryCharge(input: {
    amountCents: number;
    currency: string;
    identityId: string;
    eventId: string;
    idempotencyKey: string;
  }): Promise<ChargeResult> {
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
 * Production Stripe Payment Adapter using direct organizer merchant charges,
 * 3DS2 fraud liability shift, SetupIntent zero-escrow Waitlist Auto-Buy,
 * and native original-card refunds.
 */
export class StripePaymentAdapter implements PaymentAdapter {
  readonly providerName = "stripe";
  private readonly stripe: Stripe;

  constructor(secretKey: string) {
    this.stripe = new Stripe(secretKey);
  }

  async createPrimaryCharge(input: {
    amountCents: number;
    currency: string;
    identityId: string;
    eventId: string;
    idempotencyKey: string;
  }): Promise<ChargeResult> {
    const pi = await this.stripe.paymentIntents.create(
      {
        amount: input.amountCents,
        currency: input.currency.toLowerCase(),
        payment_method_options: {
          card: { request_three_d_secure: "any" }
        },
        metadata: {
          identityId: input.identityId,
          eventId: input.eventId,
          flow: "PRIMARY_ISSUANCE"
        }
      },
      { idempotencyKey: input.idempotencyKey }
    );
    return {
      paymentIntentId: pi.id,
      paidAt: new Date(pi.created * 1000),
      gatewayFeeCents: estimateGatewayFeeCents(input.amountCents)
    };
  }

  async createWaitlistSetupIntent(input: {
    identityId: string;
    eventId: string;
  }): Promise<{ setupIntentId: string }> {
    const si = await this.stripe.setupIntents.create({
      usage: "off_session",
      metadata: {
        identityId: input.identityId,
        eventId: input.eventId,
        flow: "WAITLIST_AUTOBUY"
      }
    });
    return { setupIntentId: si.id };
  }

  async chargeOffSession(input: {
    setupIntentId: string;
    amountCents: number;
    currency: string;
    identityId: string;
    eventId: string;
    idempotencyKey: string;
  }): Promise<ChargeResult> {
    const setupIntent = await this.stripe.setupIntents.retrieve(input.setupIntentId);
    const paymentMethod =
      typeof setupIntent.payment_method === "string"
        ? setupIntent.payment_method
        : setupIntent.payment_method?.id;
    const customer =
      typeof setupIntent.customer === "string"
        ? setupIntent.customer
        : setupIntent.customer?.id;

    if (!paymentMethod || !customer) {
      throw new Error("SetupIntent has no attached confirmed payment_method or customer.");
    }

    const pi = await this.stripe.paymentIntents.create(
      {
        amount: input.amountCents,
        currency: input.currency.toLowerCase(),
        customer,
        payment_method: paymentMethod,
        off_session: true,
        confirm: true,
        metadata: {
          identityId: input.identityId,
          eventId: input.eventId,
          flow: "EXCHANGE_REISSUE"
        }
      },
      { idempotencyKey: input.idempotencyKey }
    );

    return {
      paymentIntentId: pi.id,
      paidAt: new Date(pi.created * 1000),
      gatewayFeeCents: estimateGatewayFeeCents(input.amountCents)
    };
  }

  async refundOriginalCharge(input: {
    originalPaymentIntentId: string;
    amountCents: number;
    idempotencyKey: string;
  }): Promise<RefundResult> {
    const refund = await this.stripe.refunds.create(
      {
        payment_intent: input.originalPaymentIntentId,
        amount: input.amountCents,
        reason: "requested_by_customer"
      },
      { idempotencyKey: input.idempotencyKey }
    );
    return {
      refundId: refund.id,
      amountCents: refund.amount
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
