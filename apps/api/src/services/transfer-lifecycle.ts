import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, ne, notExists, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AppDb } from "../db/client.js";
import { exchangeListings, gateCheckins, ticketAuditEvents, tickets, ticketTransfers } from "../db/schema.js";

type Transfer = typeof ticketTransfers.$inferSelect;

// Closed transfers retain their ledger IDs without a routable or unique address.
export const REDACTED_TRANSFER_EMAIL = "[ERASED]";

// A historical race could leave a stale ticket status after admission or reissue.
export function unspentTicket(db: AppDb) {
  const child = alias(tickets, "replacement");
  return and(
    notExists(db.select({ id: gateCheckins.id }).from(gateCheckins).where(eq(gateCheckins.ticketId, tickets.id))),
    notExists(db.select({ id: child.id }).from(child).where(eq(child.parentTicketId, tickets.id))),
    // Older installations could have issued a child after a parent was used.
    // Follow actual replacements, never seat labels shared by different tiers.
    // UNION also terminates in the presence of a malformed cycle.
    sql`(${tickets.parentTicketId} is null or not exists (
      with recursive lineage(parent_id, child_id) as (
        select ${tickets.parentTicketId}, ${tickets.id}
        union
        select p.parent_ticket_id, p.id from tickets p join lineage l on p.id = l.parent_id
        where p.parent_ticket_id is not null
      )
      select 1 from lineage l
      left join tickets p on p.id = l.parent_id
      where p.id is null or p.status <> 'TRANSFERRED_OUT' or p.event_id <> ${tickets.eventId}
         or exists (select 1 from gate_checkins g where g.ticket_id = l.parent_id)
         or exists (select 1 from tickets s where s.parent_ticket_id = l.parent_id and s.id <> l.child_id)
    ))`
  );
}

export function noPendingTransfer(db: AppDb, except?: string | typeof ticketTransfers.id) {
  const other = alias(ticketTransfers, "other_invitation");
  return notExists(db.select({ id: other.id }).from(other).where(and(
    eq(other.ticketId, tickets.id), eq(other.status, "PENDING"), except ? ne(other.id, except) : undefined
  )));
}

export function outsidePool(db: AppDb) {
  return notExists(db.select({ id: exchangeListings.id }).from(exchangeListings).where(and(
    eq(exchangeListings.ticketId, tickets.id), ne(exchangeListings.status, "WITHDRAWN")
  )));
}

export function availableForAdmission(db: AppDb) {
  return and(unspentTicket(db), outsidePool(db), noPendingTransfer(db));
}

// Legacy invitations without a version still have to be the sole pending
// invitation from the current owner. Use the same test in the wallet and claim.
export function currentInvitation(db: AppDb) {
  return and(
    eq(tickets.status, "TRANSFER_PENDING"),
    eq(tickets.ownerIdentityId, ticketTransfers.fromIdentityId),
    or(isNull(ticketTransfers.reservedVersion), eq(ticketTransfers.reservedVersion, tickets.credentialVersion)),
    noPendingTransfer(db, ticketTransfers.id), unspentTicket(db), outsidePool(db)
  );
}

// Caller closed these rows in this transaction. Lock sources in a consistent
// order and take a new snapshot after any concurrent legacy cancellation.
export async function releaseClosedTransfers(tx: AppDb, closed: Transfer[], now: Date) {
  if (!closed.length) return [];
  const sources = await tx.select({ id: tickets.id }).from(tickets)
    .where(and(inArray(tickets.id, closed.map(row => row.ticketId)), eq(tickets.status, "TRANSFER_PENDING")))
    .orderBy(tickets.id).for("update");
  if (!sources.length) return [];

  const matching = tx.select({ ticketId: ticketTransfers.ticketId }).from(ticketTransfers).where(and(
    inArray(ticketTransfers.id, closed.map(row => row.id)),
    eq(ticketTransfers.fromIdentityId, tickets.ownerIdentityId),
    or(isNull(ticketTransfers.reservedVersion), eq(ticketTransfers.reservedVersion, tickets.credentialVersion))
  ));
  return tx.update(tickets)
    .set({ status: "ACTIVE", credentialVersion: sql`${tickets.credentialVersion} + 1`, updatedAt: now })
    .where(and(
      inArray(tickets.id, sources.map(row => row.id)), inArray(tickets.id, matching),
      eq(tickets.status, "TRANSFER_PENDING"), noPendingTransfer(tx), unspentTicket(tx), outsidePool(tx)
    )).returning();
}

// Caller selected these pending invitations FOR UPDATE.
export async function expireLockedTransfers(tx: AppDb, due: Transfer[], now: Date) {
  if (!due.length) return { expiredTransferCount: 0, restoredTicketCount: 0 };
  const closed = await tx.update(ticketTransfers)
    .set({ status: "EXPIRED", toEmail: REDACTED_TRANSFER_EMAIL })
    .where(and(
      inArray(ticketTransfers.id, due.map(row => row.id)), eq(ticketTransfers.status, "PENDING")
    )).returning();
  const restored = await releaseClosedTransfers(tx, closed, now);
  if (restored.length) {
    await tx.insert(ticketAuditEvents).values(restored.map(ticket => ({
      id: randomUUID(), eventId: ticket.eventId, ticketId: ticket.id, actorIdentityId: null,
      action: "TRANSFER_EXPIRED_TICKET_RESTORED", metadata: { credentialVersion: ticket.credentialVersion }
    })));
  }
  return { expiredTransferCount: closed.length, restoredTicketCount: restored.length };
}
