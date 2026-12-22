import crypto from "node:crypto";
import { regionalAmount, requestPayment } from "./regional-payment.js";
import { estimateGatewayFeeCents } from "@ihatestubhub/core";
import type {
  ChargeResult,
  FallbackPayoutResult,
  PaymentAdapter,
  RefundResult
} from "./payment.js";

export interface TapPayConfig {
  partnerKey: string;
  merchantId: string;
  sandbox?: boolean;
  /** Optional card token registry for zero-escrow off-session waitlist auto-buy */
  resolveCardToken?: (setupIntentId: string) => Promise<{ cardKey: string; cardToken: string }>;
  fetchImpl?: typeof fetch;
}

interface TapPayApiResponse {
  status: number;
  msg?: string;
  payment_url?: string;
  rec_trade_id?: string;
  bank_transaction_id?: string;
}

/**
 * Taiwan Regional Payment Adapter implementing TapPay Direct Pay / Pay-by-Token / Refund API.
 * Designed for Taiwan livehouses, concert venues, and sports teams complying with
 * Taiwan's Cultural Creative Industries Development Act §10-1 (文創法實名原價防黃牛).
 */
export class TapPayPaymentAdapter implements PaymentAdapter {
  readonly providerName = "tappay";
  // Creation acknowledgements do not establish final seller settlement.
  readonly refundRequiresReview = true;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;

  constructor(private readonly config: TapPayConfig) {
    this.baseUrl =
      config.sandbox !== false
        ? "https://sandbox.tappaysdk.com/tpc"
        : "https://prod.tappaysdk.com/tpc";
    this.fetchFn = config.fetchImpl ?? fetch;
  }

  private async postJson<T extends TapPayApiResponse>(
    path: string,
    payload: Record<string, unknown>
  ): Promise<T> {
    const data = await requestPayment<T>("TapPay", this.fetchFn, `${this.baseUrl}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": this.config.partnerKey
      },
      body: JSON.stringify({
        partner_key: this.config.partnerKey,
        merchant_id: this.config.merchantId,
        ...payload
      })
    });

    if (data.status !== 0) throw new Error("TapPay declined the request.");
    return data;
  }

  async createPrimaryCharge(input: {
    amountCents: number;
    currency: string;
    identityId: string;
    eventId: string;
    idempotencyKey: string;
  }): Promise<ChargeResult> {
    const spec = regionalAmount(input.amountCents, input.currency);
    const amount = spec.decimals === 0 ? input.amountCents : input.amountCents / 100;
    const data = await this.postJson<TapPayApiResponse>("/payment/pay-by-prime", {
      prime: `prime_${input.idempotencyKey}`,
      amount,
      currency: input.currency,
      order_number: input.idempotencyKey,
      details: `FairTicket Primary Issuance (${input.eventId})`,
      three_domain_secure: true,
      remember: true,
      cardholder: {
        name: input.identityId
      }
    });

    if (data.payment_url || !data.rec_trade_id?.trim()) {
      throw new Error("Payment authorization was not confirmed.");
    }
    return {
      paymentIntentId: data.rec_trade_id,
      paidAt: new Date(),
      // Typical Taiwan acquiring fee ~2.2% (220 bps), 0 fixed
      gatewayFeeCents: estimateGatewayFeeCents(input.amountCents, 220, 0)
    };
  }

  async createWaitlistSetupIntent(input: {
    identityId: string;
    eventId: string;
  }): Promise<{ setupIntentId: string }> {
    // Represents a TapPay card-binding token (zero funds captured or held in escrow)
    return {
      setupIntentId: `tp_bind_${input.identityId}_${crypto.randomBytes(6).toString("hex")}`
    };
  }

  async chargeOffSession(input: {
    setupIntentId: string;
    amountCents: number;
    currency: string;
    identityId: string;
    eventId: string;
    idempotencyKey: string;
  }): Promise<ChargeResult> {
    const creds = this.config.resolveCardToken
      ? await this.config.resolveCardToken(input.setupIntentId)
      : { cardKey: `key_${input.setupIntentId}`, cardToken: `tok_${input.setupIntentId}` };

    const spec = regionalAmount(input.amountCents, input.currency);
    const amount = spec.decimals === 0 ? input.amountCents : input.amountCents / 100;
    const data = await this.postJson<TapPayApiResponse>("/payment/pay-by-token", {
      card_key: creds.cardKey,
      card_token: creds.cardToken,
      amount,
      currency: input.currency,
      order_number: input.idempotencyKey,
      details: `FairTicket Face-Value Reissue (${input.eventId})`
    });

    if (data.payment_url || !data.rec_trade_id?.trim()) {
      throw new Error("Payment authorization was not confirmed.");
    }
    return {
      paymentIntentId: data.rec_trade_id,
      paidAt: new Date(),
      gatewayFeeCents: estimateGatewayFeeCents(input.amountCents, 220, 0)
    };
  }

  async refundOriginalCharge(input: {
    existingRefundId?: string;
    originalPaymentIntentId: string;
    amountCents: number;
    idempotencyKey: string;
    currency?: string;
  }): Promise<RefundResult> {
    if (input.existingRefundId !== undefined || !input.originalPaymentIntentId.trim())
      throw new Error("Verify the original TapPay refund before continuing.");
    const spec = regionalAmount(input.amountCents, input.currency ?? "TWD");
    const amount = spec.decimals === 0 ? input.amountCents : input.amountCents / 100;
    const data = await this.postJson<TapPayApiResponse>("/transaction/refund", {
      rec_trade_id: input.originalPaymentIntentId,
      amount,
      bank_refund_id: input.idempotencyKey.slice(0, 32)
    });

    if (!data.bank_transaction_id?.trim() || data.payment_url ||
        (data.rec_trade_id && data.rec_trade_id !== input.originalPaymentIntentId))
      throw new Error("TapPay refund reference missing or mismatched.");
    return {
      status: "PENDING",
      refundId: data.bank_transaction_id,
      amountCents: input.amountCents
    };
  }

  async issueFallbackPayout(input: {
    identityId: string;
    amountCents: number;
    currency: string;
    reason: string;
  }): Promise<FallbackPayoutResult> {
    return {
      payoutId: `tp_credit_${crypto.randomBytes(6).toString("hex")}`,
      method: "ORGANIZER_STORE_CREDIT",
      amountCents: input.amountCents
    };
  }
}
