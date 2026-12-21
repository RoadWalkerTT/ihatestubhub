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
  waitlistEntries,
  pendingSettlements,
  identities,
  ticketAuditEvents,
  tickets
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
    await this.db.transaction(async (tx) => {
      const [ident] = await tx
        .select()
        .from(identities)
        .where(eq(identities.id, input.identityId))
        .for("update");
      if (!ident) throw new Error("Identity not found.");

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
      if (exchange || settlement) throw new Error("Erasure deferred while exchange settlement is pending.");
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
          financialLedgerRetainedAnonymously: true
        }
      });
    });

    return {
      erased: true,
      identityId: input.identityId,
      legalBasis:
        "GDPR Art. 17 (PII scrubbed; immutable financial audit ledger pseudonymized per Art. 17(3)(b))"
    };
  }
}
