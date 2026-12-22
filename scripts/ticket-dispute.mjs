import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import {
  identities, pendingSettlements, pendingStripeDisputes, ticketAuditEvents, tickets
} from "../apps/api/dist/db/schema.js";
import { exerciseAuto } from "./ticket-auto-recovery.mjs";

function only(rows) {
  assert.equal(rows.length, 1);
  return rows[0];
}

async function frozenSettlement(db, run) {
  const item = only(await db.select().from(pendingSettlements));
  assert.ok(item.status === "FROZEN_DISPUTE" && item.buyerOrderId === run.buyerOrderId &&
    item.eventId === run.eventId && item.sellerIdentityId === run.seller.id && item.listingId === run.listingId &&
    item.originalPaymentIntentId === run.sourceId && item.settlementRoute === "NATIVE_REFUND" &&
    item.currency === "USD" && item.amountCents === 100 && item.releaseAt.getTime() <= Date.now() &&
    item.attemptedAt === null && item.settlementRefId === null);
  return item.id;
}

async function verifyEvidence(db, run, eventId) {
  const ticket = only(await db.select().from(tickets).where(eq(tickets.orderId, run.buyerOrderId)));
  const audit = only(await db.select().from(ticketAuditEvents)
    .where(eq(ticketAuditEvents.action, "CHARGEBACK_DISPUTE_OPENED")));
  assert.ok(audit.eventId === run.eventId && audit.actorIdentityId === run.buyer.id &&
    audit.ticketId === ticket.id && audit.metadata.webhookEventId === eventId &&
    audit.metadata.paymentIntentId === run.paymentId && audit.metadata.orderId === run.buyerOrderId &&
    audit.metadata.frozenSettlementCount === 1);
  assert.equal((await db.select().from(pendingStripeDisputes)).length, 0);
  const actor = async id => only(await db.select().from(identities).where(eq(identities.id, id)));
  assert.equal((await actor(run.buyer.id)).riskScore, run.buyer.riskScore + 50);
  const seller = await actor(run.seller.id);
  assert.equal(seller.riskScore, run.seller.riskScore);
  assert.equal(seller.storeCreditCents, run.seller.storeCreditCents);
}

// The receiver must deliver the original signed event through the company
// webhook and replay it after fulfillment. An early dispute can be queued.
export async function rehearseDispute({ stripe, app, db, services, stage, waitForDispute, expectBuyerIntent }) {
  assert.equal(typeof waitForDispute, "function");
  return exerciseAuto({ stripe, app, db, services, stage, expectBuyerIntent }, async (run, admin, at) => {
    at("signed buyer dispute");
    const eventId = await waitForDispute(run.paymentId);
    assert.ok(typeof eventId === "string" && eventId.length > 0);
    at("frozen seller settlement and organizer review");
    const id = await frozenSettlement(db, run);
    const item = only((await admin("organizer/payments?view=refunds")).items);
    assert.ok(item.kind === "REFUND" && item.id === id && item.status === "FROZEN_DISPUTE" &&
      item.canRecheck === false);
    await admin("organizer/payments/REFUND/" + id + "/recheck", {}, 409);
    at("blocked seller release and dispute audit");
    for (let i = 0; i < 2; i++) {
      const result = await admin("admin/jobs/release-settlements", {});
      assert.equal(result.releasedCount, 0);
      assert.ok(await frozenSettlement(db, run) === id);
    }
    await verifyEvidence(db, run, eventId);
    at("provider check for unintended seller refunds");
    const refunds = await stripe.refunds.list({ payment_intent: run.sourceId, limit: 1 });
    assert.ok(refunds.has_more === false && refunds.data.length === 0);
  });
}
