import crypto from "node:crypto";
import { regionalAmount, requestPayment } from "./regional-payment.js";
import { estimateGatewayFeeCents } from "@ihatestubhub/core";
import { ChargeDeclined } from "./payment.js";
import type {
  ChargeResult,
  FallbackPayoutResult,
  PaymentAdapter,
  RefundResult
} from "./payment.js";

export interface AdyenConfig {
  apiKey: string;
  merchantAccount: string;
  environment?: "test" | "live";
  /** Live URL prefix assigned by Adyen (required when environment="live") */
  liveUrlPrefix?: string;
  resolveStoredMethod?: (setupIntentId: string) => Promise<{
    shopperReference: string;
    storedPaymentMethodId: string;
  }>;
  fetchImpl?: typeof fetch;
}

interface AdyenApiResponse {
  pspReference?: string;
  merchantReference?: string;
  resultCode?: string;
  refusalReason?: string;
  message?: string;
  status?: number;
}

/**
 * European & UK Payment Adapter built on Adyen Checkout API v71.
 * - Enforces EU PSD2 / UK Strong Customer Authentication (3DS2 `attemptAuthentication: always`)
 * - Supports EUR/GBP/USD/JPY minor-unit integer amounts natively
 * - Supports zero-escrow Waitlist Auto-Buy via `UnscheduledCardOnFile` recurring tokens
 * - Supports native original-method refunds (`POST /payments/{pspReference}/refunds`)
 */
export class AdyenPaymentAdapter implements PaymentAdapter {
  readonly providerName = "adyen";
  // Creation acknowledgements do not establish final seller settlement.
  readonly refundRequiresReview = true;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;

  constructor(private readonly config: AdyenConfig) {
    if (config.environment === "live") {
      if (!config.liveUrlPrefix || !/^[a-zA-Z0-9-]{1,48}$/.test(config.liveUrlPrefix)) {
        throw new Error("AdyenPaymentAdapter requires liveUrlPrefix when environment is 'live'.");
      }
      this.baseUrl = `https://${config.liveUrlPrefix}-checkout-live.adyenpayments.com/checkout/v71`;
    } else {
      this.baseUrl = "https://checkout-test.adyen.com/v71";
    }
    this.fetchFn = config.fetchImpl ?? fetch;
  }

  private async postJson(
    path: string,
    payload: Record<string, unknown>,
    idempotencyKey?: string
  ): Promise<AdyenApiResponse> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-api-key": this.config.apiKey
    };
    if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;

    const data = await requestPayment<AdyenApiResponse>("Adyen", this.fetchFn, `${this.baseUrl}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        merchantAccount: this.config.merchantAccount,
        ...payload
      })
    });

    // Only a terminal refusal of this payment releases a reserved seat.
    // Errors, incomplete replies and refused refunds cannot establish that.
    if (path === "/payments" && data.merchantReference !== undefined && data.merchantReference !== payload.reference)
      throw new Error("Adyen payment reference mismatch.");
    if (path === "/payments" && data.resultCode === "Refused" &&
        typeof data.pspReference === "string" && data.pspReference.trim())
      throw new ChargeDeclined("Adyen declined the request.");
    if (data.resultCode === "Refused" || data.resultCode === "Error")
      throw new Error("Adyen declined the request.");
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
    const data = await this.postJson(
      "/payments",
      {
        amount: { currency: spec.code, value: input.amountCents },
        reference: input.idempotencyKey,
        shopperReference: input.identityId,
        shopperInteraction: "Ecommerce",
        storePaymentMethod: true,
        recurringProcessingModel: "UnscheduledCardOnFile",
        authenticationData: {
          attemptAuthentication: "always"
        },
        metadata: {
          eventId: input.eventId,
          flow: "PRIMARY_ISSUANCE"
        }
      },
      input.idempotencyKey
    );

    if (data.resultCode !== "Authorised" || !data.pspReference?.trim()) {
      throw new Error("Payment authorization was not confirmed.");
    }
    return {
      paymentIntentId: data.pspReference,
      paidAt: new Date(),
      gatewayFeeCents: estimateGatewayFeeCents(
        input.amountCents,
        spec.defaultGatewayRateBps,
        spec.defaultGatewayFixedMinor
      )
    };
  }

  async createWaitlistSetupIntent(input: {
    identityId: string;
    eventId: string;
  }): Promise<{ setupIntentId: string }> {
    return {
      setupIntentId: `adyen_tok_${input.identityId}_${crypto.randomBytes(6).toString("hex")}`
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
    const spec = regionalAmount(input.amountCents, input.currency);
    const stored = this.config.resolveStoredMethod
      ? await this.config.resolveStoredMethod(input.setupIntentId)
      : {
          shopperReference: input.identityId,
          storedPaymentMethodId: input.setupIntentId
        };

    const data = await this.postJson(
      "/payments",
      {
        amount: { currency: spec.code, value: input.amountCents },
        reference: input.idempotencyKey,
        shopperReference: stored.shopperReference,
        shopperInteraction: "ContAuth",
        recurringProcessingModel: "UnscheduledCardOnFile",
        paymentMethod: {
          storedPaymentMethodId: stored.storedPaymentMethodId
        },
        metadata: {
          eventId: input.eventId,
          flow: "EXCHANGE_REISSUE"
        }
      },
      input.idempotencyKey
    );

    if (data.resultCode !== "Authorised" || !data.pspReference?.trim()) {
      throw new Error("Payment authorization was not confirmed.");
    }
    return {
      paymentIntentId: data.pspReference,
      paidAt: new Date(),
      gatewayFeeCents: estimateGatewayFeeCents(
        input.amountCents,
        spec.defaultGatewayRateBps,
        spec.defaultGatewayFixedMinor
      )
    };
  }

  async refundOriginalCharge(input: {
    existingRefundId?: string;
    originalPaymentIntentId: string;
    amountCents: number;
    idempotencyKey: string;
    currency?: string;
  }): Promise<RefundResult> {
    if (input.existingRefundId !== undefined || !input.originalPaymentIntentId.trim() || !input.currency)
      throw new Error("Verify the original Adyen refund and currency before continuing.");
    const spec = regionalAmount(input.amountCents, input.currency);
    const data = await this.postJson(
      `/payments/${encodeURIComponent(input.originalPaymentIntentId)}/refunds`,
      {
        amount: { currency: spec.code, value: input.amountCents },
        reference: input.idempotencyKey
      },
      input.idempotencyKey
    );

    if (!data.pspReference?.trim()) throw new Error("Adyen refund reference missing.");
    return {
      status: "PENDING",
      refundId: data.pspReference,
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
      payoutId: `adyen_sepa_credit_${crypto.randomBytes(6).toString("hex")}`,
      method: "ORGANIZER_STORE_CREDIT",
      amountCents: input.amountCents
    };
  }
}
