import crypto from "node:crypto";
import Stripe from "stripe";
import { estimateGatewayFeeCents } from "@ihatestubhub/core";

export interface ChargeInput {
  amountCents: number;
  currency: string;
  identityId: string;
  eventId: string;
  /** Server-generated reference for this purchase, stable across retries. */
  idempotencyKey: string;
}

export interface OffSessionChargeInput extends ChargeInput {
  setupIntentId: string;
}

export interface ChargeResult extends ChargeInput {
  status: "succeeded";
  paymentIntentId: string;
  paidAt: Date;
  gatewayFeeCents: number;
}

/** Only a definitive decline is safe to release to the next waitlisted buyer. */
export class ChargeDeclined extends Error {}

export class PaymentUnconfirmed extends Error {
  constructor() {
    super("Payment not confirmed. Check payment status before retrying.");
  }
}

function isReference(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !/\s/.test(value);
}

function validChargeInput(input: ChargeInput): boolean {
  return Number.isSafeInteger(input.amountCents) && input.amountCents > 0 &&
    typeof input.currency === "string" && /^[A-Z]{3}$/i.test(input.currency) &&
    isReference(input.identityId) && isReference(input.eventId) && isReference(input.idempotencyKey);
}

function samePurchase(charge: ChargeInput, expected: ChargeInput): boolean {
  return charge.amountCents === expected.amountCents &&
    charge.currency === expected.currency &&
    charge.identityId === expected.identityId &&
    charge.eventId === expected.eventId &&
    charge.idempotencyKey === expected.idempotencyKey;
}

/** Check provider evidence again at the issuance boundary, including for custom adapters. */
export function assertConfirmedCharge(charge: ChargeResult, expected: ChargeInput): void {
  if (
    !validChargeInput(expected) || charge?.status !== "succeeded" || !samePurchase(charge, expected) ||
    !isReference(charge.paymentIntentId) ||
    !(charge.paidAt instanceof Date) || !Number.isFinite(charge.paidAt.getTime()) ||
    !Number.isSafeInteger(charge.gatewayFeeCents) || charge.gatewayFeeCents < 0
  ) {
    throw new PaymentUnconfirmed();
  }
}

export interface RefundInput {
  originalPaymentIntentId: string;
  amountCents: number;
  currency: string;
  idempotencyKey: string;
}

export function assertRefundInput(input: RefundInput): void {
  if (
    !isReference(input.originalPaymentIntentId) || !isReference(input.idempotencyKey) ||
    !Number.isSafeInteger(input.amountCents) || input.amountCents <= 0 ||
    typeof input.currency !== "string" || !/^[A-Z]{3}$/i.test(input.currency)
  ) {
    throw new PaymentUnconfirmed();
  }
}

export interface RefundResult {
  refundId: string;
  amountCents: number;
}

export interface FallbackPayoutInput {
  identityId: string;
  amountCents: number;
  currency: string;
  reason: string;
  idempotencyKey: string;
}

export interface FallbackPayoutResult {
  payoutId: string;
  method: "ORGANIZER_STORE_CREDIT" | "BANK_TRANSFER_ADAPTER";
  amountCents: number;
}

export interface PaymentAdapter {
  readonly providerName: string;
  createPrimaryCharge(input: ChargeInput): Promise<ChargeResult>;
  createWaitlistSetupIntent(input: {
    identityId: string;
    eventId: string;
  }): Promise<{ setupIntentId: string }>;
  chargeOffSession(input: OffSessionChargeInput): Promise<ChargeResult>;
  refundOriginalCharge(input: RefundInput): Promise<RefundResult>;
  issueFallbackPayout(input: FallbackPayoutInput): Promise<FallbackPayoutResult>;
}

/**
 * A provider may support refunds before the checkout integration can collect
 * verified payment credentials and establish capture. Never attempt a charge
 * or invent a setup token in that state.
 */
export abstract class RefundOnlyAdapter implements PaymentAdapter {
  abstract readonly providerName: string;
  abstract refundOriginalCharge(input: RefundInput): Promise<RefundResult>;

  async createPrimaryCharge(_input: ChargeInput): Promise<ChargeResult> {
    throw new ChargeDeclined("Confirmed checkout is unavailable for this provider.");
  }

  async createWaitlistSetupIntent(
    _input: Parameters<PaymentAdapter["createWaitlistSetupIntent"]>[0]
  ): Promise<{ setupIntentId: string }> {
    throw new ChargeDeclined("Payment setup is unavailable for this provider.");
  }

  async chargeOffSession(_input: OffSessionChargeInput): Promise<ChargeResult> {
    throw new ChargeDeclined("Auto-buy is unavailable for this provider.");
  }

  async issueFallbackPayout(_input: FallbackPayoutInput): Promise<FallbackPayoutResult> {
    throw new PaymentUnconfirmed();
  }
}

/**
 * Deterministic in-memory payment simulator for local dev and automated integration tests.
 * Never holds escrow funds; mirrors Stripe's PaymentIntent, SetupIntent, and Refund contracts.
 */
export class MockPaymentAdapter implements PaymentAdapter {
  readonly providerName = "mock-psp";
  public readonly charges = new Map<string, { amountCents: number; currency: string; refundedCents: number }>();
  public readonly setupIntents = new Map<string, { identityId: string; eventId: string }>();
  public readonly refunds: Array<RefundResult & {
    paymentIntentId: string; currency: string; idempotencyKey: string;
  }> = [];
  public readonly fallbackPayouts: Array<FallbackPayoutInput & FallbackPayoutResult> = [];
  public failNextOffSessionCharge = false;

  private readonly attempts = new Map<string, {
    input: ChargeInput;
    setupIntentId?: string;
    receipt: ChargeResult | null;
  }>();

  constructor(private readonly options: { disabled?: boolean } = {}) {}

  private assertEnabled() {
    if (this.options.disabled) throw new ChargeDeclined("Mock payments are disabled.");
  }

  private charge(input: ChargeInput, setupIntentId?: string): ChargeResult {
    this.assertEnabled();
    if (!validChargeInput(input)) throw new ChargeDeclined("Invalid payment request.");

    const previous = this.attempts.get(input.idempotencyKey);
    if (previous) {
      if (!samePurchase(previous.input, input) || previous.setupIntentId !== setupIntentId) {
        throw new PaymentUnconfirmed();
      }
      if (!previous.receipt) throw new ChargeDeclined("Mock off-session card authorization declined.");
      return { ...previous.receipt, paidAt: new Date(previous.receipt.paidAt) };
    }

    if (setupIntentId !== undefined) {
      const setup = this.setupIntents.get(setupIntentId);
      if (!setup || setup.identityId !== input.identityId || setup.eventId !== input.eventId) {
        throw new ChargeDeclined("No confirmed payment method for this purchase.");
      }
      if (this.failNextOffSessionCharge) {
        this.failNextOffSessionCharge = false;
        this.attempts.set(input.idempotencyKey, { input: { ...input }, setupIntentId, receipt: null });
        throw new ChargeDeclined("Mock off-session card authorization declined.");
      }
    }

    const prefix = setupIntentId ? "pi_mock_reissue_" : "pi_mock_";
    const paymentIntentId = prefix + crypto.randomBytes(8).toString("hex");
    const receipt: ChargeResult = {
      ...input,
      status: "succeeded",
      paymentIntentId,
      paidAt: new Date(),
      gatewayFeeCents: estimateGatewayFeeCents(input.amountCents)
    };
    this.attempts.set(input.idempotencyKey, { input: { ...input }, setupIntentId, receipt });
    this.charges.set(paymentIntentId, { amountCents: input.amountCents, currency: input.currency, refundedCents: 0 });
    return { ...receipt, paidAt: new Date(receipt.paidAt) };
  }

  async createPrimaryCharge(input: ChargeInput): Promise<ChargeResult> {
    return this.charge(input);
  }

  async createWaitlistSetupIntent(input: {
    identityId: string;
    eventId: string;
  }): Promise<{ setupIntentId: string }> {
    this.assertEnabled();
    const setupIntentId = `seti_mock_${crypto.randomBytes(8).toString("hex")}`;
    this.setupIntents.set(setupIntentId, { ...input });
    return { setupIntentId };
  }

  async chargeOffSession({ setupIntentId, ...input }: OffSessionChargeInput): Promise<ChargeResult> {
    if (!isReference(setupIntentId)) throw new ChargeDeclined("Missing payment setup.");
    return this.charge(input, setupIntentId);
  }

  async refundOriginalCharge(input: RefundInput): Promise<RefundResult> {
    this.assertEnabled();
    assertRefundInput(input);
    const { originalPaymentIntentId: paymentIntentId, amountCents, currency, idempotencyKey } = input;
    const prior = this.refunds.find((item) => item.idempotencyKey === idempotencyKey);
    if (prior) {
      if (prior.paymentIntentId !== paymentIntentId || prior.currency !== currency || prior.amountCents !== amountCents) {
        throw new PaymentUnconfirmed();
      }
      return { refundId: prior.refundId, amountCents };
    }
    const record = this.charges.get(paymentIntentId);
    if (
      !record || record.currency !== currency || amountCents > record.amountCents - record.refundedCents ||
      this.fallbackPayouts.some((item) => item.idempotencyKey === idempotencyKey)
    ) {
      throw new PaymentUnconfirmed();
    }
    record.refundedCents += amountCents;
    const refundId = `re_mock_${crypto.randomBytes(8).toString("hex")}`;
    this.refunds.push({ refundId, paymentIntentId, amountCents, currency, idempotencyKey });
    return { refundId, amountCents };
  }

  async issueFallbackPayout(input: FallbackPayoutInput): Promise<FallbackPayoutResult> {
    this.assertEnabled();
    const { identityId, amountCents, currency, reason, idempotencyKey } = input;
    if (
      !isReference(idempotencyKey) || !isReference(identityId) || !Number.isSafeInteger(amountCents) ||
      amountCents <= 0 || typeof currency !== "string" || !/^[A-Z]{3}$/i.test(currency) ||
      this.refunds.some((item) => item.idempotencyKey === idempotencyKey)
    ) {
      throw new PaymentUnconfirmed();
    }
    const prior = this.fallbackPayouts.find((item) => item.idempotencyKey === idempotencyKey);
    if (prior) {
      if (
        prior.identityId !== identityId || prior.currency !== currency ||
        prior.amountCents !== amountCents || prior.reason !== reason
      ) {
        throw new PaymentUnconfirmed();
      }
      return { payoutId: prior.payoutId, method: prior.method, amountCents };
    }
    const result: FallbackPayoutResult = {
      payoutId: `po_credit_${crypto.randomBytes(8).toString("hex")}`,
      method: "ORGANIZER_STORE_CREDIT",
      amountCents
    };
    this.fallbackPayouts.push({ ...input, ...result });
    return result;
  }
}

function stripeId(value: string | { id: string } | null): string | undefined {
  return typeof value === "string" ? value : value?.id;
}

type ConfirmedSetup = { setupIntentId: string; customer: string; paymentMethod: string };

function confirmedSetup(
  setup: Stripe.SetupIntent,
  expected: { identityId: string; eventId: string; setupIntentId?: string }
): ConfirmedSetup {
  const paymentMethod = stripeId(setup?.payment_method);
  const customer = stripeId(setup?.customer);
  if (
    !isReference(setup?.id) || (expected.setupIntentId !== undefined && setup.id !== expected.setupIntentId) ||
    setup.status !== "succeeded" || setup.usage !== "off_session" ||
    setup.metadata?.flow !== "WAITLIST_AUTOBUY" ||
    setup.metadata.identityId !== expected.identityId || setup.metadata.eventId !== expected.eventId ||
    !isReference(paymentMethod) || !isReference(customer)
  ) {
    throw new ChargeDeclined("No confirmed payment method for this purchase.");
  }
  return { setupIntentId: setup.id, customer, paymentMethod };
}

export class StripePaymentAdapter implements PaymentAdapter {
  readonly providerName = "stripe";
  private readonly stripe: Stripe;

  constructor(secretKey: string) {
    this.stripe = new Stripe(secretKey);
  }

  async createPrimaryCharge(input: ChargeInput): Promise<ChargeResult> {
    // Creation alone is not a payment. Never auto-confirm an on-session intent.
    return this.charge(input);
  }

  async createWaitlistSetupIntent(input: {
    identityId: string;
    eventId: string;
  }): Promise<{ setupIntentId: string }> {
    const setup = await this.stripe.setupIntents.create({
      usage: "off_session",
      metadata: { identityId: input.identityId, eventId: input.eventId, flow: "WAITLIST_AUTOBUY" }
    }).catch(() => { throw new PaymentUnconfirmed(); });
    const { setupIntentId } = confirmedSetup(setup, input);
    return { setupIntentId };
  }

  async chargeOffSession(input: OffSessionChargeInput): Promise<ChargeResult> {
    if (!isReference(input.setupIntentId)) throw new ChargeDeclined("Missing payment setup.");
    const setup = await this.stripe.setupIntents.retrieve(input.setupIntentId)
      .catch(() => { throw new PaymentUnconfirmed(); });
    return this.charge(input, confirmedSetup(setup, input));
  }

  private async charge(input: ChargeInput, setup?: ConfirmedSetup): Promise<ChargeResult> {
    if (!validChargeInput(input)) throw new ChargeDeclined("Invalid payment request.");
    const flow = setup ? "EXCHANGE_REISSUE" : "PRIMARY_ISSUANCE";
    const metadata = {
      identityId: input.identityId,
      eventId: input.eventId,
      idempotencyKey: input.idempotencyKey,
      flow,
      ...(setup && { setupIntentId: setup.setupIntentId })
    };
    let pi: Stripe.PaymentIntent;
    try {
      pi = await this.stripe.paymentIntents.create({
        amount: input.amountCents,
        currency: input.currency.toLowerCase(),
        metadata: { ...metadata },
        ...(setup
          ? {
              customer: setup.customer,
              payment_method: setup.paymentMethod,
              off_session: true,
              confirm: true
            }
          : { payment_method_options: { card: { request_three_d_secure: "any" } } })
      }, { idempotencyKey: input.idempotencyKey });
    } catch (error) {
      if (
        error instanceof Stripe.errors.StripeCardError && error.code === "card_declined" &&
        error.payment_intent?.status === "requires_payment_method" && error.payment_intent.amount_received === 0
      ) {
        throw new ChargeDeclined("Card declined.");
      }
      throw new PaymentUnconfirmed();
    }

    if (
      pi?.status !== "succeeded" || !isReference(pi.id) ||
      pi.amount !== input.amountCents || pi.amount_received !== input.amountCents ||
      pi.currency !== input.currency.toLowerCase() ||
      Object.entries(metadata).some(([key, value]) => pi.metadata?.[key] !== value) ||
      (setup && (stripeId(pi.customer) !== setup.customer || stripeId(pi.payment_method) !== setup.paymentMethod))
    ) {
      throw new PaymentUnconfirmed();
    }
    // Observe success now. The intent's creation timestamp can precede payment.
    return {
      status: "succeeded",
      paymentIntentId: pi.id,
      amountCents: pi.amount_received,
      currency: input.currency,
      identityId: input.identityId,
      eventId: input.eventId,
      idempotencyKey: input.idempotencyKey,
      paidAt: new Date(),
      gatewayFeeCents: estimateGatewayFeeCents(pi.amount_received)
    };
  }

  async refundOriginalCharge(input: RefundInput): Promise<RefundResult> {
    assertRefundInput(input);
    const refund = await this.stripe.refunds.create(
      {
        payment_intent: input.originalPaymentIntentId,
        amount: input.amountCents,
        reason: "requested_by_customer"
      },
      { idempotencyKey: input.idempotencyKey }
    ).catch(() => { throw new PaymentUnconfirmed(); });
    if (
      refund?.status !== "succeeded" || !isReference(refund.id) || refund.currency !== input.currency.toLowerCase() ||
      stripeId(refund.payment_intent) !== input.originalPaymentIntentId || refund.amount !== input.amountCents
    ) {
      throw new PaymentUnconfirmed();
    }
    return { refundId: refund.id, amountCents: refund.amount };
  }

  async issueFallbackPayout(_input: FallbackPayoutInput): Promise<FallbackPayoutResult> {
    throw new PaymentUnconfirmed();
  }
}
