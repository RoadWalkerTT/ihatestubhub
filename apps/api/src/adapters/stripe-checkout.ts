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

export type SetupResult =
  | { status: "READY"; setupIntentId: string }
  | { status: "PENDING"; checkoutUrl?: string }
  | { status: "EXPIRED" | "FAILED" };

export interface AutoPrice extends Price {
  setupIntentId: string;
  consentId: string;
  limit: number;
}

export interface HostedCheckout {
  expire(sessionId: string): Promise<void>;
  createSetup(price: Price): Promise<string>;
  readSetup(price: Price, sessionId: string): Promise<SetupResult>;
  createAuto(price: AutoPrice): Promise<string>;
  readAuto(price: AutoPrice, intentId: string, mode: "inspect" | "confirm" | "expire", confirmBeforeMs?: number): Promise<CheckoutResult>;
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

  async expire(sessionId: string) {
    // A simultaneous payment can win this race. The caller always reads the
    // session again before deciding whether the seat can go back on sale.
    await this.stripe.checkout.sessions.expire(sessionId).catch(() => undefined);
  }

  async createSetup(price: Price) {
    const metadata = { checkoutId: price.id, maxAmount: String(price.amountCents), currency: price.currency };
    const customer = await this.stripe.customers.create(
      { metadata },
      { idempotencyKey: "waitlist-customer:" + price.id }
    );
    const url = `${this.origin}/?checkout=${price.id}`;
    const session = await this.stripe.checkout.sessions.create(
      {
        mode: "setup",
        customer: customer.id,
        currency: price.currency.toLowerCase(),
        success_url: url,
        cancel_url: url + "&cancelled=1",
        client_reference_id: price.id,
        metadata,
        setup_intent_data: { metadata }
      },
      { idempotencyKey: "waitlist-setup:" + price.id }
    );
    return session.id;
  }

  async readSetup(price: Price, sessionId: string): Promise<SetupResult> {
    const session = await this.stripe.checkout.sessions.retrieve(sessionId, { expand: ["setup_intent"] });
    if (
      session.id !== sessionId ||
      session.mode !== "setup" ||
      session.client_reference_id !== price.id ||
      session.metadata?.checkoutId !== price.id
    )
      throw new Error("Incorrect Auto-Buy session.");
    if (session.status === "expired") return { status: "EXPIRED" };
    if (session.status === "open") return { status: "PENDING", checkoutUrl: session.url ?? undefined };
    const setup = session.setup_intent;
    if (
      session.status !== "complete" ||
      !setup ||
      typeof setup === "string" ||
      !session.customer ||
      session.customer !== setup.customer
    )
      throw new Error("Auto-Buy setup mismatch.");
    if (setup.status === "canceled" || setup.status === "requires_payment_method")
      return { status: "FAILED" };
    if (setup.status !== "succeeded") return { status: "PENDING" };
    this.checkConsent(setup, price);
    return { status: "READY", setupIntentId: setup.id };
  }

  private checkConsent(setup: Stripe.SetupIntent, price: Price) {
    const meta = setup.metadata;
    if (
      setup.status !== "succeeded" ||
      setup.usage !== "off_session" ||
      typeof setup.customer !== "string" ||
      typeof setup.payment_method !== "string" ||
      meta?.checkoutId !== price.id ||
      meta.maxAmount !== String(price.amountCents) ||
      meta.currency !== price.currency
    )
      throw new Error("Auto-Buy consent mismatch.");
    return { customer: setup.customer, payment_method: setup.payment_method };
  }

  async createAuto(price: AutoPrice) {
    const setup = await this.stripe.setupIntents.retrieve(price.setupIntentId);
    if (setup.id !== price.setupIntentId || price.amountCents > price.limit)
      throw new Error("Invalid payment authorization.");
    const method = this.checkConsent(setup, {
      id: price.consentId,
      amountCents: price.limit,
      currency: price.currency
    });
    // Deliberately create without confirming. Persist the provider ID before
    // any money can move, so a lost confirm response never starts a new charge.
    const intent = await this.stripe.paymentIntents.create(
      {
        ...method,
        amount: price.amountCents,
        currency: price.currency.toLowerCase(),
        automatic_payment_methods: { enabled: true, allow_redirects: "never" },
        metadata: { checkoutId: price.id, consentId: price.consentId }
      },
      { idempotencyKey: "waitlist-intent:" + price.id }
    );
    return intent.id;
  }

  async readAuto(
    price: AutoPrice, intentId: string, mode: "inspect" | "confirm" | "expire", confirmBeforeMs = Infinity
  ): Promise<CheckoutResult> {
    const payments = this.stripe.paymentIntents;
    const read = async () => {
      const intent = await payments.retrieve(intentId);
      if (
        intent.id !== intentId ||
        intent.metadata?.checkoutId !== price.id ||
        intent.metadata.consentId !== price.consentId ||
        intent.currency !== price.currency.toLowerCase() ||
        intent.amount !== price.amountCents ||
        price.amountCents > price.limit
      )
        throw new Error("Off-session charge mismatch.");
      return intent;
    };
    let pi = await read();
    // The provider lookup can itself outlast the hold. Do not initiate a
    // charge based on the timestamp from before the network round trip.
    if (mode === "confirm" && !(Date.now() < confirmBeforeMs)) mode = "expire";
    if (pi.status === "requires_confirmation" && mode === "confirm") {
      await payments
        .confirm(intentId, { off_session: true }, { idempotencyKey: "waitlist-confirm:" + price.id })
        .catch(() => undefined);
      pi = await read();
    }
    if (
      mode !== "inspect" &&
      ((mode === "expire" && pi.status === "requires_confirmation") ||
        pi.status === "requires_payment_method" ||
        pi.status === "requires_action")
    ) {
      await payments.cancel(intentId).catch(() => undefined);
      pi = await read();
    }
    if (pi.status === "canceled") return { status: "FAILED" };
    if (pi.status !== "succeeded") return { status: "PENDING" };
    if (pi.amount_received !== price.amountCents) throw new Error("Off-session receipt mismatch.");
    return {
      status: "PAID",
      charge: {
        paymentIntentId: pi.id,
        paidAt: new Date(),
        gatewayFeeCents: estimateGatewayFeeCents(price.amountCents)
      }
    };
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
