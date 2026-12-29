import { assertRefundInput, PaymentUnconfirmed, RefundOnlyAdapter, type RefundInput, type RefundResult } from "./payment.js";

export interface TapPayConfig {
  partnerKey: string;
  merchantId: string;
  sandbox?: boolean;
  /** Legacy callback. A stored token alone cannot confirm capture. */
  resolveCardToken?: (setupIntentId: string) => Promise<{ cardKey: string; cardToken: string }>;
  fetchImpl?: typeof fetch;
}

interface TapPayApiResponse {
  status: number;
  bank_transaction_id?: string;
}

/** TapPay supports native refunds. Checkout lacks a verified credential and capture flow. */
export class TapPayPaymentAdapter extends RefundOnlyAdapter {
  readonly providerName = "tappay";
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;

  constructor(private readonly config: TapPayConfig) {
    super();
    this.baseUrl =
      config.sandbox !== false
        ? "https://sandbox.tappaysdk.com/tpc"
        : "https://prod.tappaysdk.com/tpc";
    this.fetchFn = config.fetchImpl ?? fetch;
  }

  private async postJson(
    path: string,
    payload: Record<string, unknown>
  ): Promise<TapPayApiResponse> {
    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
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

    const data = (await res.json()) as TapPayApiResponse;
    if (!res.ok || data.status !== 0) throw new PaymentUnconfirmed();
    return data;
  }

  async refundOriginalCharge(input: RefundInput): Promise<RefundResult> {
    assertRefundInput(input);
    if (input.currency.toUpperCase() !== "TWD") throw new PaymentUnconfirmed();
    const data = await this.postJson("/transaction/refund", {
      rec_trade_id: input.originalPaymentIntentId,
      amount: input.amountCents,
      bank_refund_id: input.idempotencyKey.slice(0, 32)
    }).catch(() => { throw new PaymentUnconfirmed(); });

    const refundId = data.bank_transaction_id;
    if (typeof refundId !== "string" || !refundId || /\s/.test(refundId)) throw new PaymentUnconfirmed();
    return { refundId, amountCents: input.amountCents };
  }
}
