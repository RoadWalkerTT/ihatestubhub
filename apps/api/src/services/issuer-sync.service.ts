import { randomUUID } from "node:crypto";
import { and, asc, eq, isNotNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { ExternalIssuerAdapter } from "../adapters/external-issuer.js";
import type { AppDb } from "../db/client.js";
import { events, orders, ticketAuditEvents, tickets } from "../db/schema.js";

// Leave a safety margin inside the pretix 24-hour idempotency window.
const retryWindow = 23 * 60 * 60 * 1000;
const original = alias(tickets, "original");

export class IssuerSync {
  constructor(private readonly db: AppDb, private readonly adapter?: ExternalIssuerAdapter) {}

  requireAdapter(url: string) {
    if (!this.adapter) throw new Error("The external issuer bridge is unavailable.");
    this.adapter.assertDestination?.(url);
    return this.adapter;
  }

  // The committed RESERVED exchange ticket is the durable work item. Neither
  // retry nor the administrator can select a new destination, buyer or seat.
  private reservations(ticketId?: string) {
    return this.db.select({
      ticketId: tickets.id, eventId: tickets.eventId, ownerId: tickets.ownerIdentityId,
      parentId: original.id, destination: events.externalIssuerWebhookUrl, createdAt: tickets.createdAt
    }).from(tickets)
      .innerJoin(events, eq(tickets.eventId, events.id))
      .innerJoin(orders, and(eq(orders.id, tickets.orderId), eq(orders.eventId, events.id),
        eq(orders.identityId, tickets.ownerIdentityId)))
      .innerJoin(original, and(eq(original.id, tickets.parentTicketId), eq(original.eventId, events.id),
        eq(original.tierId, tickets.tierId), eq(original.seatLabel, tickets.seatLabel)))
      .where(and(
        isNotNull(events.externalIssuerWebhookUrl), eq(tickets.status, "RESERVED"),
        eq(original.status, "TRANSFERRED_OUT"), eq(orders.orderType, "EXCHANGE_REISSUE"),
        eq(orders.status, "PAID"), ticketId === undefined ? undefined : eq(tickets.id, ticketId)
      )).orderBy(asc(tickets.createdAt));
  }

  async pending() {
    return (await this.reservations()).map(({ eventId, ticketId, createdAt }) => ({
      eventId, ticketId, createdAt, retryBefore: new Date(createdAt.getTime() + retryWindow)
    }));
  }

  async deliver(ticketId: string, actorIdentityId: string | null = null) {
    const [item] = await this.reservations(ticketId);
    if (!item?.destination || Date.now() - item.createdAt.getTime() >= retryWindow) return false;
    const adapter = this.requireAdapter(item.destination);
    const target = { eventId: item.eventId, webhookUrl: item.destination };
    await adapter.notifyTicketRevoked({
      ...target, revokedTicketId: item.parentId, reason: "EXCHANGE_SOLD"
    });
    await adapter.notifyTicketReissued({
      ...target, newTicketId: ticketId, parentTicketId: item.parentId, newOwnerIdentityId: item.ownerId
    });
    return this.db.transaction(async tx => {
      const [activated] = await tx.update(tickets).set({ status: "ACTIVE", updatedAt: new Date() })
        .where(and(eq(tickets.id, ticketId), eq(tickets.status, "RESERVED"),
          eq(tickets.ownerIdentityId, item.ownerId), eq(tickets.parentTicketId, item.parentId)))
        .returning();
      if (!activated) return false;
      await tx.insert(ticketAuditEvents).values({
        id: "aud_" + randomUUID(), eventId: item.eventId, ticketId, actorIdentityId,
        action: "ISSUER_EXCHANGE_CONFIRMED", metadata: { parentTicketId: item.parentId }
      });
      return true;
    });
  }
}
