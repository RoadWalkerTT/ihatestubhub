import crypto from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { CheckoutService } from "./checkout.service.js";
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
  type: "payment_intent.succeeded" | "payment_intent.payment_failed" | "charge.dispute.created";
  data: {
    object: {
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
  const fields = signatureHeader.split(",").map(field => field.trim());
  const time = fields.filter(field => field.startsWith("t="));
  if (time.length !== 1 || !/^t=\d+$/.test(time[0]!)) return false;
  const timestamp = Number(time[0]!.slice(2));
  if (!Number.isSafeInteger(timestamp)) return false;
  if (Math.abs(nowUnixSec - timestamp) > toleranceSeconds) return false;

  const expected = crypto
    .createHmac("sha256", webhookSecret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");

  const bufA = Buffer.from(expected, "hex");
  // Stripe can send multiple signatures during endpoint secret rotation.
  return fields.some(field => /^v1=[a-f0-9]{64}$/i.test(field) &&
    crypto.timingSafeEqual(bufA, Buffer.from(field.slice(3), "hex")));
}

const reference = z.string().max(180).regex(/^[a-zA-Z0-9_-]+$/);
const envelope = z.object({
  id: reference, type: z.string().max(120), livemode: z.boolean().optional(),
  data: z.object({ object: z.record(z.string(), z.unknown()) })
});
const checkoutTypes = new Set(["checkout.session.completed", "checkout.session.expired",
  "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed"]);
const disputes = new Set(["charge.dispute.created", "charge.dispute.closed", "charge.dispute.updated"]);
const refunds = new Set(["charge.refunded", "refund.created", "refund.updated", "refund.failed", "charge.refund.updated"]);

export class RetryWebhook extends Error {}

export class WebhookService {
  private readonly webhookSecret: string;

  constructor(
    private readonly db: AppDb,
    webhookSecret?: string,
    private readonly paymentProvider: "stripe" | "mock-psp" = "stripe",
    private readonly checkout?: CheckoutService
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

    const body = envelope.parse(JSON.parse(rawBody));
    if (body.livemode || (this.checkout && body.livemode !== false)) throw new Error("Expected test event.");
    if (this.checkout) {
      const { type, id, data: { object } } = body;
      if (checkoutTypes.has(type)) {
        const { checkoutId } = z.object({ checkoutId: z.string().uuid().optional() }).parse(object.metadata ?? {});
        const session = reference.regex(/^cs_test_/).parse(object.id);
        if (checkoutId) {
          try { await this.checkout.sessionEvent(id, checkoutId, session); }
          catch { throw new RetryWebhook(); }
        }
        return { processed: true };
      }
      if (disputes.has(type) || refunds.has(type)) {
        const intent = reference.regex(/^pi_/).parse(object.payment_intent);
        const kind = disputes.has(type) ? "dispute" : "refund";
        const objectId = reference.regex(kind === "dispute" ? /^dp_/ : /^(re|ch)_/).parse(object.id);
        const outcome = type === "charge.dispute.closed"
          ? z.enum(["won", "lost", "warning_closed"]).parse(object.status) : "open";
        try {
          if (await this.checkout.financialEvent({
            id, intent, kind, objectId, outcome: outcome === "warning_closed" ? "won" : outcome
          })) return { processed: true };
        } catch { throw new RetryWebhook(); }
      }
    }
    const event = body as StripeWebhookPayload;
    if (event.type !== "charge.dispute.created") return { processed: true, action: event.type };
    const paymentIntentId = event.data.object.payment_intent;
    if (!event.id || typeof event.id !== "string" || !paymentIntentId || typeof paymentIntentId !== "string")
      throw new Error("Missing dispute reference.");

    return this.db.transaction(async (tx) => {
      // Serialize duplicate deliveries and keep risk, audit and payout state consistent.
      const [order] = await tx.select().from(orders)
        .where(and(eq(orders.paymentProvider, this.paymentProvider), eq(orders.paymentIntentId, paymentIntentId)))
        .for("update");
      if (!order) return { processed: true, action: "ORDER_NOT_FOUND" };
      const [processed] = await tx.select({ id: ticketAuditEvents.id }).from(ticketAuditEvents).where(and(
        eq(ticketAuditEvents.eventId, order.eventId),
        eq(ticketAuditEvents.action, "CHARGEBACK_DISPUTE_OPENED"),
        sql`${ticketAuditEvents.metadata}->>'webhookEventId' = ${event.id}`
      )).limit(1);
      if (processed) return { processed: true, action: "ALREADY_PROCESSED" };

      // 1. Freeze any delayed seller settlement tied to this disputed buyer order
      const frozen = await tx
        .update(pendingSettlements)
        .set({ status: "FROZEN_DISPUTE" })
        .where(and(eq(pendingSettlements.buyerOrderId, order.id), eq(pendingSettlements.status, "HELD")))
        .returning();

      // 2. Increase buyer risk score to prevent repeat friendly fraud
      await tx
        .update(identities)
        .set({ riskScore: sql`${identities.riskScore} + 50` })
        .where(eq(identities.id, order.identityId));

      // 3. Gather signed Gate Check-In receipts for chargeback representment evidence
      const orderTickets = await tx
        .select()
        .from(tickets)
        .where(eq(tickets.orderId, order.id));
      const representmentReceipts = [];
      for (const tkt of orderTickets) {
        const [chk] = await tx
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

      await tx.insert(ticketAuditEvents).values({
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
    });
  }
}
