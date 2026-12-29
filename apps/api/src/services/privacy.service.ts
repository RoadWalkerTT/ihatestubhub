import crypto from "node:crypto";
import { and, eq, gt, inArray, or, sql } from "drizzle-orm";
import type { AppDb } from "../db/client.js";
import {
  authChallenges,
  checkouts,
  authSessions,
  events,
  identities,
  lotteryEntries,
  staffAssignments,
  ticketAuditEvents,
  tickets,
  ticketTransfers,
  waitlistEntries
} from "../db/schema.js";

function uid(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

/**
 * EU & UK GDPR Article 17 Right-to-Erasure / Pseudonymization Service.
 *
 * Harmonizes GDPR Art. 17 erasure with statutory tax/financial ledger retention (Art. 17(3)(b)):
 * - Scrubs all directly and indirectly identifying data from `identities`
 * - Revokes all active sessions, challenges, and passkey credentials
 * - Preserves immutable financial `orders` and `ticket_audit_events` referencing only opaque UUIDs
 */
export class PrivacyService {
  constructor(private readonly db: AppDb) {}

  async eraseIdentityGdpr(input: { identityId: string; now?: Date }) {
    const now = input.now ?? new Date();
    const anonToken = crypto.randomBytes(12).toString("hex");
    const scrubbedEmail = `erased+${anonToken}@anonymized.invalid`;
    const scrubbedPhoneHash = crypto.randomBytes(32).toString("hex");
    const scrubbedDedupHash = crypto.randomBytes(32).toString("hex");

    await this.db.transaction(async (tx) => {
      const [ident] = await tx.select().from(identities)
        .where(eq(identities.id, input.identityId)).for("update");
      if (!ident || ident.isBanned) throw new Error("Identity not found.");

      // Stop queued auto-buys, but never abandon an in-flight payment or active ticket.
      await tx.update(waitlistEntries).set({ status: "CANCELLED" })
        .where(and(eq(waitlistEntries.identityId, ident.id), eq(waitlistEntries.status, "WAITING")));
      const [offer] = await tx.select({ id: waitlistEntries.id }).from(waitlistEntries)
        .where(and(eq(waitlistEntries.identityId, ident.id), eq(waitlistEntries.status, "OFFERED")))
        .limit(1);
      const [ticket] = await tx.select({ id: tickets.id }).from(tickets)
        .where(and(eq(tickets.ownerIdentityId, ident.id), inArray(tickets.status, [
          "RESERVED", "ACTIVE", "LISTED_IN_POOL", "MATCHING_LOCKED", "TRANSFER_PENDING"
        ]))).limit(1);
      const [unsettled] = await tx.select({ id: checkouts.id }).from(checkouts)
        .where(and(eq(checkouts.identityId, ident.id), inArray(checkouts.status,
          ["CREATING", "OPEN", "PROCESSING", "REVIEW", "REFUND_PENDING", "DISPUTED"]))).limit(1);
      if (ticket || offer || unsettled) throw new Error("GDPR erasure deferred: outstanding tickets or offers.");

      // Registration and drawing take a shared identity lock. This exclusive
      // lock therefore sees either a pending entry or the final draw result.
      // A claim locks its WON entry first, so only read wins and write pending rows.
      const [win] = await tx.select({ id: lotteryEntries.id }).from(lotteryEntries)
        .innerJoin(events, eq(events.id, lotteryEntries.eventId))
        .where(and(eq(lotteryEntries.identityId, ident.id), eq(lotteryEntries.status, "WON"),
          or(eq(events.freeAdmission, true), eq(events.paidAdmission, true)), gt(events.startsAt, now))).limit(1);
      if (win) throw new Error("GDPR erasure deferred: outstanding lottery win.");
      await tx.update(lotteryEntries).set({ status: "WITHDRAWN" })
        .where(and(eq(lotteryEntries.identityId, ident.id), eq(lotteryEntries.status, "PENDING"),
          inArray(lotteryEntries.eventId, tx.select({ id: events.id }).from(events).where(or(eq(events.freeAdmission, true), eq(events.paidAdmission, true))))));

      await tx.update(staffAssignments).set({ status: "REVOKED", revokedAt: now })
        .where(and(eq(staffAssignments.identityId, ident.id), inArray(staffAssignments.status, ["PENDING", "ACTIVE"])));
      await tx.update(waitlistEntries).set({ autoBuySetupIntentId: null })
        .where(eq(waitlistEntries.identityId, ident.id));

      // Never let someone registering the same address inherit a previous invitation.
      const cancelled = await tx.update(ticketTransfers)
        .set({ status: "CANCELLED", toEmail: scrubbedEmail })
        .where(and(eq(ticketTransfers.toEmail, ident.email), eq(ticketTransfers.status, "PENDING")))
        .returning();
      if (cancelled.length) {
        await tx.update(tickets)
          .set({ status: "ACTIVE", credentialVersion: sql`${tickets.credentialVersion} + 1`, updatedAt: now })
          .where(and(inArray(tickets.id, cancelled.map(t => t.ticketId)), eq(tickets.status, "TRANSFER_PENDING")));
      }
      await tx.update(ticketTransfers).set({ toEmail: scrubbedEmail }).where(eq(ticketTransfers.toEmail, ident.email));

      await tx
        .update(identities)
        .set({
          // Only a completed erasure retires the role. A suspended organizer
          // must still prevent bootstrapping a second administrator.
          role: "FAN",
          email: scrubbedEmail,
          displayName: "[ERASED PER GDPR ART. 17]",
          phoneHash: scrubbedPhoneHash,
          identityDedupHash: scrubbedDedupHash,
          passkeyRegistered: false,
          passkeyPublicKeyHex: null,
          isBanned: true
        })
        .where(eq(identities.id, ident.id));

      await tx
        .update(authSessions)
        .set({ revokedAt: now })
        .where(eq(authSessions.identityId, ident.id));

      await tx
        .update(authChallenges)
        .set({ consumedAt: now })
        .where(eq(authChallenges.identityId, ident.id));

      await tx.insert(ticketAuditEvents).values({
        id: uid("aud"),
        eventId: "PRIVACY_GLOBAL",
        ticketId: null,
        actorIdentityId: ident.id,
        action: "GDPR_ART17_IDENTITY_ERASED",
        metadata: {
          legalBasis: "GDPR_ART_17_WITH_ART_17_3_B_LEDGER_RETENTION",
          pseudonymizedAt: now.toISOString(),
          financialLedgerRetainedAnonymously: true
        }
      });
    });

    return {
      erased: true,
      identityId: input.identityId,
      legalBasis: "GDPR Art. 17 (PII scrubbed; immutable financial audit ledger pseudonymized per Art. 17(3)(b))"
    };
  }
}
