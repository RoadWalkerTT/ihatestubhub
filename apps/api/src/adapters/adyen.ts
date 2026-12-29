import { getCurrencySpec } from "@ihatestubhub/core";
import { assertRefundInput, PaymentUnconfirmed, RefundOnlyAdapter, type RefundInput, type RefundResult } from "./payment.js";

export interface AdyenConfig {
  apiKey: string;
  merchantAccount: string;
  environment?: "test" | "live";
  /** Live URL prefix assigned by Adyen (required when environment="live") */
  liveUrlPrefix?: string;
  /** Legacy callback. A stored method alone cannot confirm capture. */
  resolveStoredMethod?: (setupIntentId: string) => Promise<{
    shopperReference: string;
    storedPaymentMethodId: string;
  }>;
  fetchImpl?: typeof fetch;
}

interface AdyenApiResponse {
  pspReference?: string;
  resultCode?: string;
}

/** Adyen supports native refunds. Checkout lacks a verified credential and capture flow. */
export class AdyenPaymentAdapter extends RefundOnlyAdapter {
  readonly providerName = "adyen";
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;

  constructor(private readonly config: AdyenConfig) {
    super();
    if (config.environment === "live") {
      if (!config.liveUrlPrefix) {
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

    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        merchantAccount: this.config.merchantAccount,
        ...payload
      })
    });

    const data = (await res.json()) as AdyenApiResponse;
    if (!res.ok || data.resultCode !== "Authorised") throw new PaymentUnconfirmed();
    return data;
  }

  async refundOriginalCharge(input: RefundInput): Promise<RefundResult> {
    assertRefundInput(input);
    const spec = getCurrencySpec(input.currency);
    if (spec.code !== input.currency.toUpperCase()) throw new PaymentUnconfirmed();
    const data = await this.postJson(
      `/payments/${encodeURIComponent(input.originalPaymentIntentId)}/refunds`,
      {
        amount: { currency: spec.code, value: input.amountCents },
        reference: input.idempotencyKey
      },
      input.idempotencyKey
    ).catch(() => { throw new PaymentUnconfirmed(); });

    const refundId = data.pspReference;
    if (typeof refundId !== "string" || !refundId || /\s/.test(refundId)) throw new PaymentUnconfirmed();
    return { refundId, amountCents: input.amountCents };
  }
}
