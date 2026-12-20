import type Stripe from "stripe";
import { estimateGatewayFeeCents } from "@ihatestubhub/core";
import type { ChargeResult } from "./payment.js";

export interface Price {
  id: string;
  amountCents: number;
  currency: string;
}

export type CheckoutResult =
  | { status: "PENDING"; checkoutUrl?: string }
  | { status: "EXPIRED" | "FAILED" }
  | { status: "PAID"; charge: ChargeResult };

export interface HostedCheckout {
  create(price: Price): Promise<string>;
  read(price: Price, sessionId: string, failed: boolean): Promise<CheckoutResult>;
}

export class StripeCheckout implements HostedCheckout {
  private readonly origin: string;
  constructor(
    private readonly stripe: Stripe,
    origin: string | undefined
  ) {
    if (!origin || !origin.startsWith("https://") || URL.parse(origin)?.origin !== origin) {
      throw new Error("Configure WEB_ORIGIN with the exact public HTTPS site origin before checkout.");
    }
    this.origin = origin;
  }

  async create(price: Price) {
    const returnUrl = `${this.origin}/?checkout=${price.id}`;
    const metadata = { checkoutId: price.id };
    try {
      const session = await this.stripe.checkout.sessions.create(
        {
          mode: "payment",
          success_url: returnUrl,
          cancel_url: returnUrl + "&cancelled=1",
          client_reference_id: price.id,
          metadata,
          payment_intent_data: { metadata },
          adaptive_pricing: { enabled: false },
          line_items: [
            {
              price_data: {
                currency: price.currency.toLowerCase(),
                unit_amount: price.amountCents,
                product_data: { name: "Event tickets" }
              },
              quantity: 1
            }
          ]
        },
        { idempotencyKey: "checkout:" + price.id }
      );
      return session.id;
    } catch {
      throw new Error("Could not start checkout. Retry from your wallet.");
    }
  }

  async read(price: Price, sessionId: string, failed: boolean): Promise<CheckoutResult> {
    const session = await this.stripe.checkout.sessions
      .retrieve(sessionId, {
        expand: ["payment_intent"]
      })
      .catch(() => {
        throw new Error("Payment status unavailable. Retry from your wallet.");
      });
    const currency = price.currency.toLowerCase();
    if (
      session.id !== sessionId ||
      session.mode !== "payment" ||
      session.client_reference_id !== price.id ||
      session.metadata?.checkoutId !== price.id ||
      session.currency !== currency ||
      session.amount_total !== price.amountCents
    ) {
      throw new Error("Checkout does not match this reservation.");
    }
    if (session.payment_status !== "paid") {
      if (session.status === "expired") return { status: "EXPIRED" };
      if (session.status === "complete" && failed) return { status: "FAILED" };
      return session.status === "open" && session.url
        ? { status: "PENDING", checkoutUrl: session.url }
        : { status: "PENDING" };
    }
    const pi = session.payment_intent;
    if (
      session.status !== "complete" ||
      !pi ||
      typeof pi === "string" ||
      !pi.id ||
      pi.status !== "succeeded" ||
      pi.metadata.checkoutId !== price.id ||
      pi.amount_received !== price.amountCents ||
      pi.currency !== currency
    ) {
      throw new Error("Payment confirmation did not match the reservation.");
    }
    return {
      status: "PAID",
      charge: {
        paymentIntentId: pi.id,
        paidAt: new Date(),
        gatewayFeeCents: estimateGatewayFeeCents(price.amountCents)
      }
    };
  }
}
