import crypto from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { AppDb } from "../db/client.js";
import {
  gateCheckins,
  identities,
  orders,
  pendingSettlements,
  ticketAuditEvents,
  tickets
} from "../db/schema.js";

function uid(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

export interface StripeWebhookPayload {
  id: string;
  type: "payment_intent.succeeded" | "payment_intent.payment_failed" | "charge.dispute.created"
    | "checkout.session.completed" | "checkout.session.expired"
    | "checkout.session.async_payment_succeeded" | "checkout.session.async_payment_failed";
  data: {
    object: {
      client_reference_id?: string;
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
  const sigHex = crypto
    .createHmac("sha256", webhookSecret)
    .update(signedPayload)
    .digest("hex");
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
  const parts = Object.fromEntries(
    signatureHeader.split(",").map((kv) => {
      const [k, v] = kv.split("=");
      return [k?.trim(), v?.trim()];
    })
  );
  const timestamp = Number(parts.t);
  const v1 = parts.v1;
  if (!Number.isFinite(timestamp) || !v1) return false;
  if (Math.abs(nowUnixSec - timestamp) > toleranceSeconds) return false;

  const expected = crypto
    .createHmac("sha256", webhookSecret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");

  const bufA = Buffer.from(expected, "hex");
  const bufB = Buffer.from(v1, "hex");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export class WebhookService {
  private readonly webhookSecret: string;

  constructor(
    private readonly db: AppDb,
    webhookSecret?: string,
    private readonly onCheckout?: (sessionId: string, reference: string | undefined, failed: boolean) => Promise<void>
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
    if (this.onCheckout && [
      "checkout.session.completed", "checkout.session.expired",
      "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed"
    ].includes(event.type)) {
      const session = event.data.object;
      if (!session.id) throw new Error("Missing Checkout session.");
      await this.onCheckout(session.id, session.client_reference_id, event.type === "checkout.session.async_payment_failed");
      return { processed: true, action: "CHECKOUT_CHECKED" };
    }
    const paymentIntentId = event.data.object.payment_intent ?? event.data.object.id;

    if (event.type === "charge.dispute.created" && paymentIntentId) {
      const [order] = await this.db
        .select()
        .from(orders)
        .where(eq(orders.paymentIntentId, paymentIntentId));

      if (!order) {
        return { processed: true, action: "ORDER_NOT_FOUND" };
      }

      // 1. Freeze any delayed seller settlement tied to this disputed buyer order
      const frozen = await this.db
        .update(pendingSettlements)
        .set({ status: "FROZEN_DISPUTE" })
        .where(eq(pendingSettlements.buyerOrderId, order.id))
        .returning();

      // 2. Increase buyer risk score to prevent repeat friendly fraud
      await this.db
        .update(identities)
        .set({ riskScore: sql`${identities.riskScore} + 50` })
        .where(eq(identities.id, order.identityId));

      // 3. Gather signed Gate Check-In receipts for chargeback representment evidence
      const orderTickets = await this.db
        .select()
        .from(tickets)
        .where(eq(tickets.orderId, order.id));
      const representmentReceipts = [];
      for (const tkt of orderTickets) {
        const [chk] = await this.db
          .select()
          .from(gateCheckins)
          .where(eq(gateCheckins.ticketId, tkt.id));
        if (chk) {
          representmentReceipts.push({
            ticketId: tkt.id,
            gateId: chk.gateId,
            checkedInAt: chk.checkedInAt,
            receiptSignatureHex: chk.receiptSignatureHex
          });
        }
      }

      await this.db.insert(ticketAuditEvents).values({
        id: uid("aud"),
        eventId: order.eventId,
        ticketId: orderTickets[0]?.id ?? null,
        actorIdentityId: order.identityId,
        action: "CHARGEBACK_DISPUTE_OPENED",
        metadata: {
          webhookEventId: event.id,
          paymentIntentId,
          orderId: order.id,
          disputeReason: event.data.object.reason ?? "fraudulent",
          frozenSettlementCount: frozen.length,
          gateRepresentmentEvidence: representmentReceipts
        }
      });

      return {
        processed: true,
        action: "DISPUTE_FROZEN_AND_EVIDENCE_COLLECTED",
        frozenSettlementCount: frozen.length,
        representmentEvidenceCount: representmentReceipts.length
      };
    }

    return { processed: true, action: event.type };
  }
}
