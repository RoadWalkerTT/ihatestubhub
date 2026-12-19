import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import {
  assertValidTicketTransition,
  createGateCheckInReceipt,
  hashIdentityForGate,
  isCredentialRevealed,
  issueFairPassToken,
  verifyFairPassOffline,
  type RevocationListBundle,
  type TicketStatus
} from "@ihatestubhub/core";
import type { AppDb } from "../db/client.js";
import { events, gateCheckins, ticketAuditEvents, tickets } from "../db/schema.js";

function uid(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

export class GateService {
  constructor(private readonly db: AppDb) {}

  async issueLiveFairPass(input: {
    ticketId: string;
    ownerIdentityId: string;
    now?: Date;
    bypassDelayForDemo?: boolean;
  }) {
    const now = input.now ?? new Date();
    const [tkt] = await this.db.select().from(tickets).where(eq(tickets.id, input.ticketId));
    if (!tkt) throw new Error("Ticket not found.");
    if (tkt.ownerIdentityId !== input.ownerIdentityId) {
      throw new Error("Only the verified ticket owner can request a live FairPass credential.");
    }
    if (tkt.status !== "ACTIVE") {
      throw new Error(`Cannot issue FairPass credential for ticket in status ${tkt.status}.`);
    }

    const [ev] = await this.db.select().from(events).where(eq(events.id, tkt.eventId));
    if (!ev) throw new Error("Event not found.");

    const revealed = isCredentialRevealed(
      ev.startsAt,
      ev.policyConfig.credentialRevealHoursBeforeStart,
      now
    );

    if (!revealed && !input.bypassDelayForDemo) {
      const revealAt = new Date(
        ev.startsAt.getTime() - ev.policyConfig.credentialRevealHoursBeforeStart * 60 * 60 * 1000
      );
      throw new Error(
        `Delayed reveal lock active: FairPass unlocks at ${revealAt.toISOString()} (${ev.policyConfig.credentialRevealHoursBeforeStart}h before event start).`
      );
    }

    const ownerHash = hashIdentityForGate(tkt.ownerIdentityId, ev.id);
    const { token, payload } = issueFairPassToken(
      {
        ticketId: tkt.id,
        eventId: ev.id,
        credentialVersion: tkt.credentialVersion,
        ownerHash,
        ttlSeconds: ev.policyConfig.credentialTokenTtlSeconds,
        nowUnixSec: Math.floor(now.getTime() / 1000)
      },
      ev.ed25519PrivateKeyHex
    );

    return {
      token,
      payload,
      eventPublicKeyHex: ev.ed25519PublicKeyHex,
      delayedRevealBypassed: !revealed && Boolean(input.bypassDelayForDemo)
    };
  }

  /**
   * Exports compact offline verification bundle (Event Public Key + CRL + Checked-In IDs)
   * so venue gate scanners operate at full speed with zero internet connectivity.
   */
  async getOfflineGateBundle(eventId: string) {
    const [ev] = await this.db.select().from(events).where(eq(events.id, eventId));
    if (!ev) throw new Error("Event not found.");

    const eventTickets = await this.db.select().from(tickets).where(eq(tickets.eventId, eventId));
    const checkins = await this.db
      .select()
      .from(gateCheckins)
      .where(eq(gateCheckins.eventId, eventId));

    const revokedTicketIds: string[] = [];
    const minValidVersionByTicketId: Record<string, number> = {};

    for (const tkt of eventTickets) {
      if (tkt.status !== "ACTIVE" && tkt.status !== "CHECKED_IN") {
        revokedTicketIds.push(tkt.id);
      } else if (tkt.credentialVersion > 1) {
        minValidVersionByTicketId[tkt.id] = tkt.credentialVersion;
      }
    }

    const revocationList: RevocationListBundle = {
      eventId: ev.id,
      generatedAtUnixSec: Math.floor(Date.now() / 1000),
      revokedTicketIds,
      minValidVersionByTicketId
    };

    return {
      eventId: ev.id,
      eventName: ev.name,
      eventPublicKeyHex: ev.ed25519PublicKeyHex,
      revocationList,
      checkedInTicketIds: checkins.map((c) => c.ticketId)
    };
  }

  async checkInAtGate(input: {
    eventId: string;
    token: string;
    gateId: string;
    now?: Date;
  }) {
    const now = input.now ?? new Date();
    const bundle = await this.getOfflineGateBundle(input.eventId);
    const verification = verifyFairPassOffline(input.token, {
      eventPublicKeyHex: bundle.eventPublicKeyHex,
      expectedEventId: input.eventId,
      revocationList: bundle.revocationList,
      scannedTicketIds: new Set(bundle.checkedInTicketIds),
      nowUnixSec: Math.floor(now.getTime() / 1000)
    });

    if (!verification.valid || !verification.payload) {
      return {
        admitted: false,
        reasonCode: verification.reasonCode,
        reasonMessage: verification.reasonMessage
      };
    }

    const ticketId = verification.payload.tid;
    const [ev] = await this.db.select().from(events).where(eq(events.id, input.eventId));
    if (!ev) throw new Error("Event not found.");

    const [tkt] = await this.db.select().from(tickets).where(eq(tickets.id, ticketId));
    if (!tkt) {
      return {
        admitted: false,
        reasonCode: "TICKET_REVOKED" as const,
        reasonMessage: "Ticket record not found in primary ledger."
      };
    }

    assertValidTicketTransition(tkt.status as TicketStatus, "CHECKED_IN");

    const receipt = createGateCheckInReceipt(
      {
        ticketId: tkt.id,
        eventId: ev.id,
        gateId: input.gateId,
        checkedInAtUnixSec: Math.floor(now.getTime() / 1000),
        ownerHash: verification.payload.oh
      },
      ev.ed25519PrivateKeyHex
    );

    await this.db.transaction(async (tx) => {
      await tx.insert(gateCheckins).values({
        id: uid("chk"),
        ticketId: tkt.id,
        eventId: ev.id,
        gateId: input.gateId,
        ownerHash: verification.payload!.oh,
        receiptSignatureHex: receipt.signatureHex,
        checkedInAt: now
      });

      await tx
        .update(tickets)
        .set({ status: "CHECKED_IN", updatedAt: now })
        .where(eq(tickets.id, tkt.id));

      await tx.insert(ticketAuditEvents).values({
        id: uid("aud"),
        ticketId: tkt.id,
        eventId: ev.id,
        actorIdentityId: tkt.ownerIdentityId,
        action: "GATE_CHECKED_IN",
        metadata: {
          gateId: input.gateId,
          receiptSignatureHex: receipt.signatureHex
        }
      });
    });

    return {
      admitted: true,
      ticketId: tkt.id,
      seatLabel: tkt.seatLabel,
      receipt
    };
  }

  /**
   * Reconciles batched offline check-ins uploaded by venue gate scanners after
   * connectivity returns, flagging any cross-gate pass-back collision in the audit ledger.
   */
  async syncOfflineCheckInBatch(input: {
    eventId: string;
    scans: Array<{ token: string; gateId: string; scannedAtUnixSec: number }>;
  }) {
    const bundle = await this.getOfflineGateBundle(input.eventId);
    const [ev] = await this.db.select().from(events).where(eq(events.id, input.eventId));
    if (!ev) throw new Error("Event not found.");

    const scannedSet = new Set(bundle.checkedInTicketIds);
    const results: Array<{
      gateId: string;
      status: "SYNCED" | "CONFLICT_DUPLICATE" | "REJECTED";
      ticketId?: string;
      reasonCode?: string;
    }> = [];

    for (const scan of input.scans) {
      const verified = verifyFairPassOffline(scan.token, {
        eventPublicKeyHex: bundle.eventPublicKeyHex,
        expectedEventId: input.eventId,
        revocationList: bundle.revocationList,
        scannedTicketIds: scannedSet,
        nowUnixSec: scan.scannedAtUnixSec
      });

      if (!verified.valid || !verified.payload) {
        if (verified.reasonCode === "DUPLICATE_SCAN" && verified.payload) {
          await this.db.insert(ticketAuditEvents).values({
            id: uid("aud"),
            ticketId: verified.payload.tid,
            eventId: input.eventId,
            actorIdentityId: null,
            action: "OFFLINE_GATE_CROSS_CONFLICT",
            metadata: {
              gateId: scan.gateId,
              scannedAtUnixSec: scan.scannedAtUnixSec
            }
          });
          results.push({
            gateId: scan.gateId,
            status: "CONFLICT_DUPLICATE",
            ticketId: verified.payload.tid,
            reasonCode: verified.reasonCode
          });
        } else {
          results.push({
            gateId: scan.gateId,
            status: "REJECTED",
            reasonCode: verified.reasonCode
          });
        }
        continue;
      }

      const ticketId = verified.payload.tid;
      const scannedAt = new Date(scan.scannedAtUnixSec * 1000);
      const receipt = createGateCheckInReceipt(
        {
          ticketId,
          eventId: ev.id,
          gateId: scan.gateId,
          checkedInAtUnixSec: scan.scannedAtUnixSec,
          ownerHash: verified.payload.oh
        },
        ev.ed25519PrivateKeyHex
      );

      await this.db.transaction(async (tx) => {
        await tx.insert(gateCheckins).values({
          id: uid("chk"),
          ticketId,
          eventId: ev.id,
          gateId: scan.gateId,
          ownerHash: verified.payload!.oh,
          receiptSignatureHex: receipt.signatureHex,
          checkedInAt: scannedAt
        });
        await tx
          .update(tickets)
          .set({ status: "CHECKED_IN", updatedAt: scannedAt })
          .where(eq(tickets.id, ticketId));
        await tx.insert(ticketAuditEvents).values({
          id: uid("aud"),
          ticketId,
          eventId: ev.id,
          actorIdentityId: null,
          action: "GATE_OFFLINE_BATCH_SYNCED",
          metadata: {
            gateId: scan.gateId,
            scannedAtUnixSec: scan.scannedAtUnixSec,
            receiptSignatureHex: receipt.signatureHex
          }
        });
      });

      scannedSet.add(ticketId);
      results.push({ gateId: scan.gateId, status: "SYNCED", ticketId });
    }

    return {
      syncedCount: results.filter((r) => r.status === "SYNCED").length,
      conflictCount: results.filter((r) => r.status === "CONFLICT_DUPLICATE").length,
      rejectedCount: results.filter((r) => r.status === "REJECTED").length,
      results
    };
  }
}
