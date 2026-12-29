import { and, asc, desc, eq, gt, isNull, or } from "drizzle-orm";
import type { AppDb } from "../db/client.js";
import {
  exchangeListings, lotteryEntries, orders, tickets, ticketTransfers, waitlistEntries
} from "../db/schema.js";

type Actor = { id: string; email: string };

// Use the same account predicates and response fields for event views and the wallet.
// A transferred ticket still references the original purchaser's order in the ledger.
export function readOwnedTickets(db: AppDb, actor: Actor, eventId?: string) {
  return db.select({
    id: tickets.id, eventId: tickets.eventId, tierId: tickets.tierId,
    orderId: orders.id, ownerIdentityId: tickets.ownerIdentityId, seatLabel: tickets.seatLabel,
    faceValueCents: tickets.faceValueCents, status: tickets.status,
    credentialVersion: tickets.credentialVersion, transferCount: tickets.transferCount,
    createdAt: tickets.createdAt, updatedAt: tickets.updatedAt
  }).from(tickets)
    .leftJoin(orders, and(eq(orders.id, tickets.orderId), eq(orders.identityId, actor.id)))
    .where(and(eq(tickets.ownerIdentityId, actor.id), eventId ? eq(tickets.eventId, eventId) : undefined))
    .orderBy(desc(tickets.createdAt), tickets.id);
}

export function readEntries(db: AppDb, actor: Actor, eventId?: string) {
  return db.select().from(lotteryEntries).where(and(
    eq(lotteryEntries.identityId, actor.id),
    eventId ? eq(lotteryEntries.eventId, eventId) : undefined
  )).orderBy(lotteryEntries.createdAt);
}

export function listingView(row: typeof exchangeListings.$inferSelect) {
  const { id, ticketId, eventId, tierId, sellerIdentityId, listedPriceCents, status, settlementRoute, createdAt } = row;
  return { id, ticketId, eventId, tierId, sellerIdentityId, listedPriceCents, status, settlementRoute, createdAt };
}

export function waitlistView(row: typeof waitlistEntries.$inferSelect) {
  const { id, eventId, tierId, identityId, requestedQuantity, fifoPosition, status, createdAt } = row;
  return { id, eventId, tierId, identityId, requestedQuantity, fifoPosition, status, createdAt,
    autoBuy: row.autoBuySetupIntentId !== null };
}

async function readListings(db: AppDb, actor: Actor, eventId?: string) {
  const rows = await db.select().from(exchangeListings).where(and(
    eq(exchangeListings.sellerIdentityId, actor.id),
    eventId ? eq(exchangeListings.eventId, eventId) : eq(exchangeListings.status, "OPEN")
  )).orderBy(desc(exchangeListings.createdAt));
  return rows.map(listingView);
}

export async function readExchange(db: AppDb, actor: Actor, eventId: string) {
  const [listings, waitlist] = await Promise.all([
    readListings(db, actor, eventId),
    db.select().from(waitlistEntries).where(and(
      eq(waitlistEntries.identityId, actor.id), eq(waitlistEntries.eventId, eventId)
    )).orderBy(asc(waitlistEntries.fifoPosition))
  ]);
  return { listings, waitlist: waitlist.map(waitlistView) };
}

export function readTransfers(db: AppDb, actor: Actor, eventId?: string) {
  // An address authorizes only unexpired incoming invitations, never transfer history.
  const incoming = and(
    eq(ticketTransfers.toEmail, actor.email), eq(ticketTransfers.status, "PENDING"),
    gt(ticketTransfers.expiresAt, new Date()), eq(tickets.status, "TRANSFER_PENDING")
  );
  return db.select({
    id: ticketTransfers.id, ticketId: ticketTransfers.ticketId, fromIdentityId: ticketTransfers.fromIdentityId,
    seatLabel: tickets.seatLabel, status: ticketTransfers.status, expiresAt: ticketTransfers.expiresAt
  }).from(ticketTransfers).innerJoin(tickets, eq(tickets.id, ticketTransfers.ticketId))
    .where(eventId ? and(eq(tickets.eventId, eventId),
      or(eq(ticketTransfers.fromIdentityId, actor.id), incoming)) : incoming)
    .orderBy(desc(ticketTransfers.createdAt));
}

// The number of queries is independent of the size of the public event catalogue.
export async function readWallet(db: AppDb, actor: Actor) {
  const [owned, listings, transfers, entries, outgoingTransfers, offers] = await Promise.all([
    readOwnedTickets(db, actor),
    readListings(db, actor),
    readTransfers(db, actor),
    readEntries(db, actor),
    db.select({ id: ticketTransfers.id, ticketId: ticketTransfers.ticketId })
      .from(ticketTransfers)
      .where(and(eq(ticketTransfers.fromIdentityId, actor.id), eq(ticketTransfers.status, "PENDING"))),
    db.select({
      id: waitlistEntries.id, eventId: waitlistEntries.eventId, tierId: waitlistEntries.tierId,
      expiresAt: exchangeListings.lockExpiresAt, price: exchangeListings.listedPriceCents
    }).from(waitlistEntries)
      .innerJoin(exchangeListings, eq(exchangeListings.lockedByWaitlistId, waitlistEntries.id))
      .where(and(eq(waitlistEntries.identityId, actor.id), eq(waitlistEntries.status, "OFFERED"),
        eq(waitlistEntries.requestedQuantity, 1), isNull(waitlistEntries.autoBuySetupIntentId),
        eq(exchangeListings.status, "LOCKED"), gt(exchangeListings.lockExpiresAt, new Date())))
  ]);
  return { tickets: owned, listings, entries, offers, transfers, outgoingTransfers };
}
