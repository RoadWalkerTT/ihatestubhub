import { and, eq, inArray, sql } from "drizzle-orm";
import type { AppDb } from "../db/client.js";
import {
  gateCheckins,
  identities,
  orders,
  pendingSettlements,
  pendingStripeDisputes,
  ticketAuditEvents,
  tickets
} from "../db/schema.js";

type Dispute = Omit<typeof pendingStripeDisputes.$inferSelect, "createdAt">;
type DisputedOrder = Pick<typeof orders.$inferSelect, "id" | "eventId" | "identityId">;

// A SELECT FOR UPDATE cannot lock a missing order. Serialize the webhook
// and the final fulfillment transaction by intent, without network I/O.
async function lockIntent(tx: AppDb, paymentIntentId: string) {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('stripe-dispute'), hashtext(${paymentIntentId}))`
  );
}

export async function receiveDispute(db: AppDb, dispute: Dispute) {
  return db.transaction(async (tx) => {
    await lockIntent(tx, dispute.paymentIntentId);
    const [order] = await tx
      .select()
      .from(orders)
      .where(eq(orders.paymentIntentId, dispute.paymentIntentId))
      .for("update");
    if (order) return applyDispute(tx, order, dispute);
    await tx.insert(pendingStripeDisputes).values(dispute).onConflictDoNothing();
    return { processed: true, action: "DISPUTE_QUEUED" };
  });
}

// Called after the order, tickets and any settlement are written, before
// they become visible to the release worker. Rollback restores the queue.
export async function applyPendingDisputes(tx: AppDb, paymentIntentId: string, order: DisputedOrder) {
  await lockIntent(tx, paymentIntentId);
  const pending = await tx
    .delete(pendingStripeDisputes)
    .where(eq(pendingStripeDisputes.paymentIntentId, paymentIntentId))
    .returning();
  for (const dispute of pending) await applyDispute(tx, order, dispute);
}

async function applyDispute(tx: AppDb, order: DisputedOrder, dispute: Dispute) {
  const auditId = "stripe_dispute_" + dispute.id;
  const [existing] = await tx
    .select({ id: ticketAuditEvents.id })
    .from(ticketAuditEvents)
    .where(eq(ticketAuditEvents.id, auditId));
  if (existing) return { processed: true, action: "DISPUTE_ALREADY_RECORDED" };

  // Freeze unreleased funds, including failed refunds awaiting operator review.
  const frozen = await tx
    .update(pendingSettlements)
    .set({ status: "FROZEN_DISPUTE" })
    .where(
      and(
        eq(pendingSettlements.buyerOrderId, order.id),
        inArray(pendingSettlements.status, ["HELD", "REFUND_REVIEW"])
      )
    )
    .returning();

  // Apply the risk adjustment once per dispute.
  await tx
    .update(identities)
    .set({ riskScore: sql`${identities.riskScore} + 50` })
    .where(eq(identities.id, order.identityId));

  // Preserve any signed admission receipts as dispute evidence.
  const orderTickets = await tx.select().from(tickets).where(eq(tickets.orderId, order.id));
  const representmentReceipts = [];
  for (const tkt of orderTickets) {
    const [chk] = await tx.select().from(gateCheckins).where(eq(gateCheckins.ticketId, tkt.id));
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
    id: auditId,
    eventId: order.eventId,
    ticketId: orderTickets[0]?.id ?? null,
    actorIdentityId: order.identityId,
    action: "CHARGEBACK_DISPUTE_OPENED",
    metadata: {
      webhookEventId: dispute.webhookEventId,
      paymentIntentId: dispute.paymentIntentId,
      orderId: order.id,
      disputeReason: dispute.reason,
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
