import { and, desc, eq, gt, inArray, isNull, or } from "drizzle-orm";
import type { AppDb } from "../db/client.js";
import { currentInvitation } from "./transfer-lifecycle.js";
import {
  directSales,
  exchangePayments,
  identities,
  pendingSettlements,
  exchangeListings,
  lotteryEntries,
  tickets,
  ticketTransfers,
  waitlistEntries
} from "../db/schema.js";

// The number of queries is independent of the size of the public event catalogue.
export async function readWallet(db: AppDb, actor: { id: string; email: string }, now = new Date()) {
  const [owned, listings, transfers, entries, offers, exchange, refunds, direct] = await Promise.all([
    db
      .select()
      .from(tickets)
      .where(eq(tickets.ownerIdentityId, actor.id))
      .orderBy(desc(tickets.createdAt), tickets.id),
    db
      .select()
      .from(exchangeListings)
      .where(and(eq(exchangeListings.sellerIdentityId, actor.id), eq(exchangeListings.status, "OPEN"))),
    db
      .select({
        id: ticketTransfers.id,
        eventId: tickets.eventId,
        seatLabel: tickets.seatLabel,
        expiresAt: ticketTransfers.expiresAt
      })
      .from(ticketTransfers)
      .innerJoin(tickets, eq(tickets.id, ticketTransfers.ticketId))
      // Recheck the address binding in this query. A session resolved before
      // erasure must not see invitations for a new account at the same address.
      .innerJoin(identities, and(
        eq(identities.id, actor.id),
        eq(identities.email, ticketTransfers.toEmail),
        eq(identities.role, "FAN"),
        eq(identities.isBanned, false)
      ))
      .where(and(
        eq(ticketTransfers.toEmail, actor.email), eq(ticketTransfers.status, "PENDING"),
        gt(ticketTransfers.expiresAt, now), currentInvitation(db)
      )),
    db.select().from(lotteryEntries).where(eq(lotteryEntries.identityId, actor.id)),
    db
      .select({
        id: waitlistEntries.id,
        eventId: waitlistEntries.eventId,
        tierId: waitlistEntries.tierId,
        expiresAt: exchangeListings.lockExpiresAt,
        price: exchangeListings.listedPriceCents
      })
      .from(waitlistEntries)
      .innerJoin(exchangeListings, eq(exchangeListings.lockedByWaitlistId, waitlistEntries.id))
      .where(
        and(
          eq(waitlistEntries.identityId, actor.id),
          eq(waitlistEntries.status, "OFFERED"),
          eq(waitlistEntries.requestedQuantity, 1),
          isNull(waitlistEntries.autoBuySetupIntentId),
          eq(exchangeListings.status, "LOCKED"),
          gt(exchangeListings.lockExpiresAt, now)
        )
      ),
    db
      .select({
        id: exchangePayments.id,
        kind: exchangePayments.kind,
        amount: exchangePayments.amountCents,
        currency: exchangePayments.currency,
        status: exchangePayments.status,
        waitlistId: waitlistEntries.id,
        tierId: waitlistEntries.tierId,
        eventId: waitlistEntries.eventId
      })
      .from(exchangePayments)
      .innerJoin(waitlistEntries, eq(waitlistEntries.id, exchangePayments.waitlistId))
      .where(
        and(
          eq(exchangePayments.identityId, actor.id),
          or(
            eq(exchangePayments.status, "PENDING"),
            and(eq(exchangePayments.status, "READY"), eq(waitlistEntries.status, "WAITING")),
            and(
              eq(exchangePayments.kind, "AUTO"),
              inArray(exchangePayments.status, ["FAILED", "EXPIRED"]),
              gt(exchangePayments.createdAt, new Date(Date.now() - 86400000))
            )
          )
        )
      ),
    db
      .select({
        id: pendingSettlements.id,
        eventId: pendingSettlements.eventId,
        amount: pendingSettlements.amountCents,
        currency: pendingSettlements.currency,
        status: pendingSettlements.status,
        route: pendingSettlements.settlementRoute
      })
      .from(pendingSettlements)
      .where(eq(pendingSettlements.sellerIdentityId, actor.id))
      .orderBy(desc(pendingSettlements.createdAt))
      .limit(50),
    db.select({
      id: directSales.id, eventId: directSales.eventId, tierId: directSales.tierId,
      quantity: directSales.quantity, amountCents: directSales.amountCents, currency: directSales.currency,
      expiresAt: directSales.expiresAt, status: directSales.status, orderId: directSales.orderId
    }).from(directSales).where(and(eq(directSales.identityId, actor.id), or(
      inArray(directSales.status, ["PENDING", "REFUND_PENDING", "REFUND_REVIEW"]),
      gt(directSales.createdAt, new Date(Date.now() - 86400000))
    ))).orderBy(desc(directSales.createdAt))
  ]);
  return {
    ...(direct.length ? { direct } : {}),
    tickets: owned,
    listings,
    entries,
    offers,
    exchange,
    refunds,
    transfers
  };
}
