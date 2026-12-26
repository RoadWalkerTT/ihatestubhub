import crypto from "node:crypto";
import Stripe from "stripe";
import type { ProviderPilot } from "./provider-pilot.js";
import type { AppDb } from "../db/client.js";
import { receiveDispute } from "./dispute.service.js";

export interface StripeWebhookPayload {
  livemode?: boolean;
  id: string;
  type:
    | "payment_intent.succeeded"
    | "payment_intent.payment_failed"
    | "charge.dispute.created"
    | "refund.created"
    | "refund.updated"
    | "refund.failed"
    | "checkout.session.completed"
    | "checkout.session.expired"
    | "checkout.session.async_payment_succeeded"
    | "checkout.session.async_payment_failed";
  data: {
    object: {
      metadata?: { settlement?: string };
      client_reference_id?: string;
      status?: string;
      payment_intent?: string;
      id?: string;
      reason?: string;
      amount?: number;
    };
  };
}

/**
 * Verifies Stripe-compatible HMAC-SHA256 webhook signatures (`t=<unix>,v1=<hex>`)
 * and executes dispute freeze + chargeback evidence linkage.
 */
export function signStripeWebhookPayload(
  rawBody: string,
  webhookSecret: string,
  timestampUnixSec = Math.floor(Date.now() / 1000)
): string {
  const signedPayload = `${timestampUnixSec}.${rawBody}`;
  const sigHex = crypto.createHmac("sha256", webhookSecret).update(signedPayload).digest("hex");
  return `t=${timestampUnixSec},v1=${sigHex}`;
}

export function verifyStripeWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  webhookSecret: string,
  toleranceSeconds = 300,
  nowUnixSec = Math.floor(Date.now() / 1000)
): boolean {
  if (!signatureHeader) return false;
  // Keep the local clock-skew bound in both directions. Stripe's verifier
  // validates all v1 candidates during an endpoint signing-secret rotation.
  const fields = signatureHeader.split(",").map((part) => part.trim());
  const timestamps = fields.filter((part) => part.startsWith("t="));
  if (timestamps.length !== 1 || !/^t=\d+$/.test(timestamps[0]!)) return false;
  const timestamp = Number(timestamps[0]!.slice(2));
  if (Math.abs(nowUnixSec - timestamp) > toleranceSeconds) return false;
  try {
    return (
      Stripe.webhooks.signature?.verifyHeader(
        rawBody,
        fields.join(","),
        webhookSecret,
        toleranceSeconds,
        undefined,
        nowUnixSec * 1000
      ) === true
    );
  } catch {
    return false;
  }
}

export class WebhookService {
  private readonly webhookSecret: string;

  constructor(
    private readonly db: AppDb,
    webhookSecret?: string,
    private readonly onCheckout?: (
      sessionId: string,
      reference: string | undefined,
      failed: boolean
    ) => Promise<void>,
    private readonly onRefund?: (reference: string, refundId: string, kind: "exchange" | "direct") => Promise<void>,
    private readonly liveMode?: boolean,
    private readonly pilot?: ProviderPilot
  ) {
    const resolved = webhookSecret ?? process.env.STRIPE_WEBHOOK_SECRET?.trim();
    if (!resolved) {
      if (process.env.NODE_ENV === "production") {
        throw new Error("STRIPE_WEBHOOK_SECRET environment variable is required in production.");
      }
      // Ephemeral random secret in local dev so forged static defaults can never validate
      this.webhookSecret = crypto.randomBytes(32).toString("hex");
    } else {
      this.webhookSecret = resolved;
    }
  }

  async handleStripeWebhook(rawBody: string, signatureHeader: string | undefined) {
    if (!verifyStripeWebhookSignature(rawBody, signatureHeader, this.webhookSecret)) {
      throw new Error("Invalid Stripe webhook signature.");
    }

    const event = JSON.parse(rawBody) as StripeWebhookPayload;
    if (this.liveMode !== undefined && event.livemode !== this.liveMode)
      throw new Error("Stripe event mode does not match this deployment.");
    if (await this.pilot?.record(event)) return { processed: true, action: "PILOT_RECEIVED" };
    if (this.onRefund && ["refund.created", "refund.updated", "refund.failed"].includes(event.type)) {
      const refund = event.data.object;
      const ref = refund.metadata?.settlement;
      if (refund.id && ref?.startsWith("exchange-refund:")) {
        await this.onRefund(ref.slice("exchange-refund:".length), refund.id, "exchange");
      } else if (refund.id && ref?.startsWith("direct-refund:")) {
        await this.onRefund(ref.slice("direct-refund:".length), refund.id, "direct");
      }
      return { processed: true, action: "REFUND_CHECKED" };
    }
    if (
      this.onCheckout &&
      [
        "checkout.session.completed",
        "checkout.session.expired",
        "checkout.session.async_payment_succeeded",
        "checkout.session.async_payment_failed"
      ].includes(event.type)
    ) {
      const session = event.data.object;
      if (!session.id) throw new Error("Missing Checkout session.");
      await this.onCheckout(
        session.id,
        session.client_reference_id,
        event.type === "checkout.session.async_payment_failed"
      );
      return { processed: true, action: "CHECKOUT_CHECKED" };
    }
    if (event.type === "charge.dispute.created") {
      const dispute = event.data.object;
      const paymentIntentId = dispute.payment_intent;
      if (!paymentIntentId || typeof paymentIntentId !== "string" || !event.id)
        throw new Error("Missing dispute reference.");
      return receiveDispute(this.db, {
        id: dispute.id || event.id,
        paymentIntentId,
        webhookEventId: event.id,
        reason: dispute.reason ?? "unknown"
      });
    }

    return { processed: true, action: event.type };
  }
}
