import crypto from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import type { AppDb } from "../db/client.js";
import {
  authChallenges,
  authSessions,
  identityChecks,
  directSales,
  hostedCheckouts,
  exchangePayments,
  exchangeListings,
  waitlistEntries,
  pendingSettlements,
  identities,
  ticketAuditEvents,
  ticketTransfers,
  tickets
} from "../db/schema.js";
import { REDACTED_TRANSFER_EMAIL, releaseClosedTransfers } from "./transfer-lifecycle.js";

function uid(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

/** Pseudonymize the local account while retaining order and audit references. */
export class PrivacyService {
  constructor(private readonly db: AppDb) {}

  async eraseIdentityGdpr(input: { identityId: string; now?: Date }) {
    const now = input.now ?? new Date();
    await this.db.transaction(async (tx) => {
      const [ident] = await tx
        .select()
        .from(identities)
        .where(eq(identities.id, input.identityId))
        .for("update");
      if (!ident) throw new Error("Identity not found.");
      if (ident.isBanned) {
        const [erased] = await tx.select({ id: ticketAuditEvents.id }).from(ticketAuditEvents)
          .where(and(
            eq(ticketAuditEvents.actorIdentityId, ident.id),
            eq(ticketAuditEvents.action, "GDPR_ART17_IDENTITY_ERASED")
          )).limit(1);
        if (erased) return;
      }

      // Block erasure if fan holds unsettled active tickets (must return to pool or attend first)
      const liveTickets = await tx
        .select({ id: tickets.id, status: tickets.status })
        .from(tickets)
        .where(
          and(
            eq(tickets.ownerIdentityId, ident.id),
            inArray(tickets.status, [
              "RESERVED",
              "ACTIVE",
              "LISTED_IN_POOL",
              "MATCHING_LOCKED",
              "TRANSFER_PENDING"
            ])
          )
        );

      if (liveTickets.length > 0) {
        throw new Error(
          `GDPR erasure deferred: account still holds ${liveTickets.length} active/unsettled ticket(s). Return them to the exchange pool or complete attendance first.`
        );
      }

      const anonToken = crypto.randomBytes(12).toString("hex");
      const scrubbedEmail = `erased+${anonToken}@anonymized.invalid`;
      const scrubbedPhoneHash = crypto.randomBytes(32).toString("hex");
      const scrubbedDedupHash = crypto.randomBytes(32).toString("hex");

      const [pending] = await tx
        .select({ id: hostedCheckouts.id })
        .from(hostedCheckouts)
        .where(and(eq(hostedCheckouts.identityId, ident.id), eq(hostedCheckouts.status, "PENDING")));
      const [direct] = await tx.select({ id: directSales.id }).from(directSales).where(and(
        eq(directSales.identityId, ident.id), inArray(directSales.status, ["PENDING", "REFUND_PENDING", "REFUND_REVIEW"])
      )).limit(1);
      if (pending || direct) throw new Error("Erasure deferred while payment is pending.");
      const [exchange] = await tx
        .select({ id: exchangePayments.id })
        .from(exchangePayments)
        .where(and(eq(exchangePayments.identityId, ident.id), eq(exchangePayments.status, "PENDING")));
      const [settlement] = await tx
        .select({ id: pendingSettlements.id })
        .from(pendingSettlements)
        .where(
          and(
            eq(pendingSettlements.sellerIdentityId, ident.id),
            inArray(pendingSettlements.status, ["HELD", "FROZEN_DISPUTE", "REFUND_REVIEW"])
          )
        );
      // Includes interrupted reservations from before charge journaling.
      const [settling] = await tx.select({ id: waitlistEntries.id }).from(waitlistEntries)
        .innerJoin(exchangeListings, eq(exchangeListings.lockedByWaitlistId, waitlistEntries.id))
        .where(and(eq(waitlistEntries.identityId, ident.id), eq(exchangeListings.status, "SETTLING"))).limit(1);
      if (exchange || settlement || settling) throw new Error("Erasure deferred while exchange settlement is pending.");

      // End incoming invitations before freeing the address for re-registration.
      // Include overdue invitations and remove contact details from older history.
      const addressedToFan = eq(ticketTransfers.toEmail, ident.email);
      const cancelled = await tx.update(ticketTransfers)
        .set({ status: "CANCELLED", toEmail: REDACTED_TRANSFER_EMAIL })
        .where(and(addressedToFan, eq(ticketTransfers.status, "PENDING")))
        .returning();
      await tx.update(ticketTransfers).set({ toEmail: REDACTED_TRANSFER_EMAIL }).where(addressedToFan);

      await releaseClosedTransfers(tx, cancelled, now);
      await tx
        .update(waitlistEntries)
        .set({ status: "CANCELLED", autoBuySetupIntentId: null })
        .where(and(eq(waitlistEntries.identityId, ident.id), eq(waitlistEntries.status, "WAITING")));
      await tx.delete(identityChecks).where(eq(identityChecks.identityId, ident.id));
      await tx.delete(authChallenges).where(eq(authChallenges.signupEmail, ident.email));
      await tx
        .update(identities)
        .set({
          email: scrubbedEmail,
          displayName: "[ERASED PER GDPR ART. 17]",
          phoneHash: scrubbedPhoneHash,
          identityDedupHash: scrubbedDedupHash,
          verificationLevel: "EMAIL_ONLY",
          verificationExpiresAt: null,
          passkeyRegistered: false,
          passkeyPublicKeyHex: null,
          accessRevision: ident.accessRevision + 1,
          isBanned: true
        })
        .where(eq(identities.id, ident.id));

      await tx.update(authSessions).set({ revokedAt: now }).where(eq(authSessions.identityId, ident.id));

      await tx.update(authChallenges).set({ consumedAt: now }).where(eq(authChallenges.identityId, ident.id));

      await tx.insert(ticketAuditEvents).values({
        id: uid("aud"),
        eventId: "PRIVACY_GLOBAL",
        ticketId: null,
        actorIdentityId: ident.id,
        action: "GDPR_ART17_IDENTITY_ERASED",
        metadata: {
          legalBasis: "GDPR_ART_17_WITH_ART_17_3_B_LEDGER_RETENTION",
          pseudonymizedAt: now.toISOString(),
          financialLedgerRetained: true,
          incomingTransfersCancelled: cancelled.length
        }
      });
    });

    return {
      erased: true,
      identityId: input.identityId,
      legalBasis: "GDPR Art. 17 request completed. Local account data was pseudonymized and payment and audit records were retained."
    };
  }
}
