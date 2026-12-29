import Stripe from "stripe";
import { PaymentUnconfirmed } from "./payment.js";

export interface HostedInput {
  id: string;
  amountCents: number;
  currency: string;
  expiresAt: Date;
}

export type HostedState = {
  id: string;
  status: "OPEN" | "PENDING" | "EXPIRED" | "PAID";
  url?: string;
  paymentIntentId?: string;
  refundedCents?: number;
  refundPending?: boolean;
  refundFailed?: boolean;
  disputed?: boolean;
};

type RefundState = "PENDING" | "SUCCEEDED" | "FAILED";

export interface HostedProvider {
  create(input: HostedInput): Promise<HostedState>;
  retrieve(input: HostedInput, sessionId: string): Promise<HostedState>;
  expire(input: HostedInput, sessionId: string): Promise<HostedState>;
  refund(input: HostedInput, paymentIntentId: string, key: string): Promise<RefundState>;
}

function requireEvidence(condition: unknown): asserts condition {
  if (!condition) throw new PaymentUnconfirmed();
}

function checkInput(input: HostedInput) {
  requireEvidence(typeof input.id === "string" && /^[\w-]{1,160}$/.test(input.id) &&
    Number.isSafeInteger(input.amountCents) && input.amountCents > 0 && input.amountCents <= 99_999_999 &&
    typeof input.currency === "string" && /^[a-z]{3}$/i.test(input.currency) &&
    input.expiresAt instanceof Date && Number.isFinite(input.expiresAt.getTime()));
}

// Neither SDK errors nor malformed URLs may expose a provider response or a payment link.
async function guarded<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch {
    throw new PaymentUnconfirmed();
  }
}

function intentFor(input: HostedInput, intent: Stripe.PaymentIntent | string | null) {
  requireEvidence(intent && typeof intent !== "string" && /^pi_\w+$/.test(intent.id) &&
    intent.livemode === false && intent.metadata?.checkoutId === input.id &&
    intent.currency === input.currency.toLowerCase() && intent.amount === input.amountCents);
  return intent;
}

function refundState(refund: Stripe.Refund, intent: Stripe.PaymentIntent, charge: Stripe.Charge): RefundState {
  // Stripe refunds have no livemode field. Bind them to the verified sandbox charge and intent.
  requireEvidence(/^re_\w+$/.test(refund.id) && refund.payment_intent === intent.id &&
    refund.charge === charge.id && refund.currency === intent.currency &&
    Number.isSafeInteger(refund.amount) && refund.amount > 0 && refund.amount <= intent.amount);
  switch (refund.status) {
    case "succeeded": return "SUCCEEDED";
    case "pending":
    case "requires_action": return "PENDING";
    case "failed":
    case "canceled": return "FAILED";
    default: throw new PaymentUnconfirmed();
  }
}

function paidEvidence(intent: Stripe.PaymentIntent) {
  const charge = intent.latest_charge;
  requireEvidence(intent.status === "succeeded" && intent.amount_received === intent.amount &&
    charge && typeof charge !== "string" && /^ch_\w+$/.test(charge.id) && charge.payment_intent === intent.id &&
    charge.livemode === false && charge.status === "succeeded" && charge.paid === true && charge.captured === true &&
    charge.amount === intent.amount && charge.amount_captured === intent.amount && charge.currency === intent.currency &&
    typeof charge.disputed === "boolean" && typeof charge.refunded === "boolean");

  // A pending refund can already affect amount_refunded. Count only final successes.
  const refunds = charge.refunds;
  requireEvidence(refunds === null || (refunds?.has_more === false && Array.isArray(refunds.data)));
  const seen = new Set<string>();
  let refundedCents = 0;
  let pending = 0;
  let failed = false;
  for (const refund of refunds?.data ?? []) {
    requireEvidence(!seen.has(refund.id));
    seen.add(refund.id);
    switch (refundState(refund, intent, charge)) {
      case "SUCCEEDED": refundedCents += refund.amount; break;
      case "PENDING": pending += refund.amount; break;
      case "FAILED": failed = true; break;
    }
  }
  requireEvidence(Number.isSafeInteger(charge.amount_refunded) && refundedCents <= charge.amount_refunded &&
    charge.amount_refunded <= refundedCents + pending && refundedCents + pending <= intent.amount &&
    (!charge.refunded || charge.amount_refunded === intent.amount) &&
    (charge.refunded || refundedCents < intent.amount));
  return {
    charge,
    summary: {
      paymentIntentId: intent.id, disputed: charge.disputed, refundedCents,
      ...(pending && { refundPending: true }), ...(failed && { refundFailed: true })
    }
  };
}

const sessionExpansion = ["payment_intent.latest_charge.refunds"];
const testSession = /^cs_test_\w+$/;

export class StripeHostedProvider implements HostedProvider {
  private readonly stripe: Stripe;
  private readonly origin: string;

  constructor(secretKey: string, publicOrigin: string) {
    requireEvidence(/^(sk|rk)_test_[a-zA-Z0-9]+$/.test(secretKey));
    try {
      const { origin, protocol } = new URL(publicOrigin);
      requireEvidence(protocol === "https:" && (publicOrigin === origin || publicOrigin === origin + "/"));
      this.origin = origin;
      this.stripe = new Stripe(secretKey, { timeout: 10_000, maxNetworkRetries: 1 });
    } catch {
      throw new PaymentUnconfirmed();
    }
  }

  create(input: HostedInput) {
    return guarded(async () => {
      checkInput(input);
      const metadata = { checkoutId: input.id };
      const session = await this.stripe.checkout.sessions.create({
        mode: "payment", ui_mode: "hosted_page", allowed_payment_method_types: ["card"],
        adaptive_pricing: { enabled: false },
        success_url: this.origin + "/?checkout=return", cancel_url: this.origin + "/?checkout=cancel",
        expires_at: Math.floor(input.expiresAt.getTime() / 1000),
        metadata, payment_intent_data: { metadata },
        line_items: [{ quantity: 1, price_data: {
          currency: input.currency.toLowerCase(), unit_amount: input.amountCents, product_data: { name: "Event ticket" }
        } }],
        expand: sessionExpansion
      }, { idempotencyKey: "checkout:" + input.id });
      return this.inspect(input, session, session.id);
    });
  }

  retrieve(input: HostedInput, sessionId: string) {
    return guarded(async () => {
      checkInput(input);
      requireEvidence(testSession.test(sessionId));
      const session = await this.stripe.checkout.sessions.retrieve(sessionId, { expand: sessionExpansion });
      return this.inspect(input, session, sessionId);
    });
  }

  async expire(input: HostedInput, sessionId: string): Promise<HostedState> {
    const current = await this.retrieve(input, sessionId);
    if (current.status !== "OPEN") return current;
    try {
      const session = await this.stripe.checkout.sessions.expire(sessionId, { expand: sessionExpansion },
        { idempotencyKey: "expire:" + input.id });
      return this.inspect(input, session, sessionId);
    } catch {
      // Cancellation can race with payment. Only a definitive unpaid expiry releases the seat.
      return this.retrieve(input, sessionId);
    }
  }

  private inspect(input: HostedInput, session: Stripe.Checkout.Session, id: string): HostedState {
    requireEvidence(session.id === id && testSession.test(id) && session.livemode === false &&
      session.mode === "payment" && session.ui_mode === "hosted_page" && session.metadata?.checkoutId === input.id &&
      session.amount_total === input.amountCents && session.currency === input.currency.toLowerCase() &&
      session.expires_at === Math.floor(input.expiresAt.getTime() / 1000));

    const intent = session.payment_intent === null ? null : intentFor(input, session.payment_intent);
    if (session.payment_status === "paid") {
      requireEvidence(session.status === "complete" && intent);
      return { id, status: "PAID", ...paidEvidence(intent).summary };
    }

    requireEvidence(session.payment_status === "unpaid" && (!intent || intent.amount_received === 0));
    if (session.status === "expired") {
      if (intent) {
        const last = intent.latest_charge;
        requireEvidence(intent.status === "canceled" && (last === null ||
          (typeof last !== "string" && last.status === "failed" && last.paid === false &&
           last.livemode === false && last.payment_intent === intent.id && last.amount_captured === 0)));
      }
      return { id, status: "EXPIRED" };
    }
    requireEvidence(session.status === "open" || session.status === "complete");
    if (session.status === "complete" || intent?.status === "processing") return { id, status: "PENDING" };
    requireEvidence(session.url &&
      session.success_url === this.origin + "/?checkout=return" && session.cancel_url === this.origin + "/?checkout=cancel");
    const url = new URL(session.url);
    requireEvidence(url.origin === "https://checkout.stripe.com" && !url.username && !url.password &&
      (url.pathname === "/c/pay/" + id || url.pathname === "/pay/" + id));
    return { id, status: "OPEN", url: session.url };
  }

  refund(input: HostedInput, paymentIntentId: string, key: string): Promise<RefundState> {
    return guarded(async () => {
      checkInput(input);
      requireEvidence(/^pi_\w+$/.test(paymentIntentId) && typeof key === "string" && /^[\w:-]{1,255}$/.test(key));
      const intent = intentFor(input, await this.stripe.paymentIntents.retrieve(paymentIntentId, {
        expand: ["latest_charge.refunds"]
      }));
      requireEvidence(intent.id === paymentIntentId);
      const { charge, summary } = paidEvidence(intent);
      if (summary.refundedCents === input.amountCents) return "SUCCEEDED";
      requireEvidence(summary.refundedCents === 0 && !summary.disputed);
      if (summary.refundPending) return "PENDING";
      if (summary.refundFailed) return "FAILED";
      const refund = await this.stripe.refunds.create({
        payment_intent: paymentIntentId, amount: input.amountCents, metadata: { checkoutId: input.id }
      }, { idempotencyKey: key });
      requireEvidence(refund.amount === input.amountCents && refund.metadata?.checkoutId === input.id);
      return refundState(refund, intent, charge);
    });
  }
}
