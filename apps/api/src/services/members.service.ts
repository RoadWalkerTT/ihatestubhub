import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { teamRoles, type MemberRole, type EventFinance } from "@ihatestubhub/core";
import type { AppDb } from "../db/client.js";
import {
  authChallenges,
  authSessions,
  identities,
  ticketAuditEvents,
  events,
  orders,
  pendingSettlements
} from "../db/schema.js";

const memberFields = {
  id: identities.id,
  email: identities.email,
  role: identities.role,
  revision: identities.accessRevision
};
const memberRoles = [...teamRoles, "INACTIVE"] as const;

export async function listMembers(db: AppDb) {
  return db
    .select(memberFields)
    .from(identities)
    .where(and(inArray(identities.role, memberRoles), eq(identities.isBanned, false)))
    .orderBy(asc(identities.email));
}

type Change =
  | { email: string; role: Exclude<MemberRole, "INACTIVE"> }
  | { id: string; revision: number; role: MemberRole };

export async function changeMember(db: AppDb, actorId: string, change: Change) {
  return db.transaction(async (tx) => {
    let member;
    let previous: string | null = null;
    if ("email" in change) {
      const id = randomUUID();
      // Never reinterpret a customer, gate worker or existing admin account.
      [member] = await tx
        .insert(identities)
        .values({
          id,
          email: change.email,
          role: change.role,
          displayName: "Team member",
          phoneHash: "operator-" + id,
          identityDedupHash: "operator-" + id,
          verificationLevel: "EMAIL_ONLY"
        })
        .onConflictDoNothing({ target: identities.email })
        .returning();
    } else {
      const [current] = await tx
        .select(memberFields)
        .from(identities)
        .where(
          and(
            eq(identities.id, change.id),
            eq(identities.accessRevision, change.revision),
            inArray(identities.role, memberRoles),
            eq(identities.isBanned, false)
          )
        )
        .for("update");
      if (!current || current.role === change.role || current.id === actorId) return null;
      previous = current.role;
      [member] = await tx
        .update(identities)
        .set({
          role: change.role,
          accessRevision: current.revision + 1,
          passkeyRegistered: false,
          passkeyPublicKeyHex: null
        })
        .where(eq(identities.id, current.id))
        .returning();
      const now = new Date();
      await tx
        .update(authSessions)
        .set({ revokedAt: now })
        .where(and(eq(authSessions.identityId, current.id), isNull(authSessions.revokedAt)));
      await tx
        .update(authChallenges)
        .set({ consumedAt: now })
        .where(and(eq(authChallenges.identityId, current.id), isNull(authChallenges.consumedAt)));
    }
    if (!member) return null;
    await tx.insert(ticketAuditEvents).values({
      id: randomUUID(),
      eventId: "COMPANY_ACCESS",
      actorIdentityId: actorId,
      action:
        change.role === "INACTIVE"
          ? "TEAM_ACCESS_REMOVED"
          : previous
            ? "TEAM_ROLE_CHANGED"
            : "TEAM_ACCESS_GRANTED",
      metadata: { memberId: member.id, previous, role: change.role, revision: member.accessRevision }
    });
    return { id: member.id, email: member.email, role: member.role, revision: member.accessRevision };
  });
}

// Aggregate each ledger separately so a join cannot multiply paid orders.
// Currency stays attached to each event. No buyer or processor identifiers leave the API.
export async function financeSummary(db: AppDb): Promise<EventFinance[]> {
  const paid = db
    .select({
      eventId: orders.eventId,
      count: sql<number>`count(*)`.as("paid_count"),
      charged: sql<number>`sum(${orders.totalChargedCents})`.as("charged")
    })
    .from(orders)
    .where(eq(orders.status, "PAID"))
    .groupBy(orders.eventId)
    .as("paid");
  const balances = db
    .select({
      eventId: pendingSettlements.eventId,
      held: sql<number>`sum(${pendingSettlements.amountCents}) filter (where ${pendingSettlements.status} in ('HELD','REFUND_REVIEW'))`.as(
        "held"
      ),
      disputed:
        sql<number>`sum(${pendingSettlements.amountCents}) filter (where ${pendingSettlements.status} = 'FROZEN_DISPUTE')`.as(
          "disputed"
        )
    })
    .from(pendingSettlements)
    .groupBy(pendingSettlements.eventId)
    .as("balances");
  return db
    .select({
      id: events.id,
      name: events.name,
      currency: events.currency,
      paidOrders: sql<number>`coalesce(${paid.count},0)`.mapWith(Number),
      charged: sql<number>`coalesce(${paid.charged},0)`.mapWith(Number),
      held: sql<number>`coalesce(${balances.held},0)`.mapWith(Number),
      disputed: sql<number>`coalesce(${balances.disputed},0)`.mapWith(Number)
    })
    .from(events)
    .leftJoin(paid, eq(paid.eventId, events.id))
    .leftJoin(balances, eq(balances.eventId, events.id))
    .orderBy(asc(events.startsAt), asc(events.id));
}
