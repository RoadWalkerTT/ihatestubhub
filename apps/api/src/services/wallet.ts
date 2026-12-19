import { and, desc, eq, isNull } from "drizzle-orm";
import type { AppDb } from "../db/client.js";
import { exchangeListings, lotteryEntries, tickets, ticketTransfers, waitlistEntries } from "../db/schema.js";

// The number of queries is independent of the size of the public event catalogue.
export async function readWallet(db: AppDb, actor: { id: string; email: string }) {
  const [owned, listings, transfers, entries, offers] = await Promise.all([
    db.select().from(tickets).where(eq(tickets.ownerIdentityId, actor.id))
      .orderBy(desc(tickets.createdAt), tickets.id),
    db.select().from(exchangeListings).where(and(
      eq(exchangeListings.sellerIdentityId, actor.id), eq(exchangeListings.status, "OPEN")
    )),
    db.select({ transfer: ticketTransfers, seatLabel: tickets.seatLabel })
      .from(ticketTransfers).innerJoin(tickets, eq(tickets.id, ticketTransfers.ticketId))
      .where(and(eq(ticketTransfers.toEmail, actor.email), eq(ticketTransfers.status, "PENDING"))),
    db.select().from(lotteryEntries).where(eq(lotteryEntries.identityId, actor.id)),
    db.select({
      id: waitlistEntries.id, eventId: waitlistEntries.eventId, tierId: waitlistEntries.tierId,
      expiresAt: exchangeListings.lockExpiresAt, price: exchangeListings.listedPriceCents
    }).from(waitlistEntries)
      .innerJoin(exchangeListings, eq(exchangeListings.lockedByWaitlistId, waitlistEntries.id))
      .where(and(eq(waitlistEntries.identityId, actor.id), eq(waitlistEntries.status, "OFFERED"),
        eq(waitlistEntries.requestedQuantity, 1), isNull(waitlistEntries.autoBuySetupIntentId),
        eq(exchangeListings.status, "LOCKED")))
  ]);
  return {
    tickets: owned, listings, entries, offers,
    transfers: transfers.map(({ transfer, seatLabel }) => ({ ...transfer, seatLabel }))
  };
}
