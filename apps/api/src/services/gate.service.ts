import crypto from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  type FairPassPayload,
  createGateCheckInReceipt,
  hashIdentityForGate,
  isCredentialRevealed,
  issueFairPassToken,
  verifyFairPassOffline,
  type RevocationListBundle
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
    if (!ev || ev.publicationStatus !== "PUBLISHED") throw new Error("Event not found.");

    // Guided free events make the rotating credential available on issuance.
    const revealed = ev.freeAdmission || ev.paidAdmission || isCredentialRevealed(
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
    if (!ev || ev.publicationStatus !== "PUBLISHED") throw new Error("Event not found.");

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

  private async getEvent(eventId: string) {
    const [event] = await this.db.select().from(events).where(eq(events.id, eventId));
    if (!event || event.publicationStatus !== "PUBLISHED") throw new Error("Event not found.");
    return event;
  }

  // All gates must take the same ticket lock before issuing a receipt. Recheck
  // ownership, version and status here even when a prior offline check passed.
  private async recordEntry(
    event: typeof events.$inferSelect,
    pass: FairPassPayload,
    gateId: string,
    at: Date,
    offline: boolean,
    staffId?: string
  ) {
    return this.db.transaction(async tx => {
      const [ticket] = await tx.select().from(tickets)
        .where(and(eq(tickets.id, pass.tid), eq(tickets.eventId, event.id)))
        .for("update");
      const actorIdentityId = staffId ?? null;
      if (ticket?.status === "CHECKED_IN") {
        if (offline) {
          await tx.insert(ticketAuditEvents).values({
            id: uid("aud"), ticketId: ticket.id, eventId: event.id, actorIdentityId,
            action: "OFFLINE_GATE_CROSS_CONFLICT",
            metadata: { gateId, scannedAtUnixSec: Math.floor(at.getTime() / 1000) }
          });
        }
        return {
          admitted: false as const, reasonCode: "DUPLICATE_SCAN" as const,
          reasonMessage: "Ticket has already been scanned at a venue gate."
        };
      }
      if (!ticket || ticket.status !== "ACTIVE") {
        return {
          admitted: false as const, reasonCode: "TICKET_REVOKED" as const,
          reasonMessage: "Ticket is no longer active."
        };
      }
      if (ticket.credentialVersion !== pass.cv || hashIdentityForGate(ticket.ownerIdentityId, event.id) !== pass.oh) {
        return {
          admitted: false as const, reasonCode: "CREDENTIAL_VERSION_SUPERSEDED" as const,
          reasonMessage: "Please present the current owner's latest pass."
        };
      }

      const checkedInAtUnixSec = Math.floor(at.getTime() / 1000);
      const receipt = createGateCheckInReceipt({
        ticketId: ticket.id, eventId: event.id, gateId, checkedInAtUnixSec, ownerHash: pass.oh
      }, event.ed25519PrivateKeyHex);
      await tx.insert(gateCheckins).values({
        id: uid("chk"), ticketId: ticket.id, eventId: event.id, gateId,
        ownerHash: pass.oh, receiptSignatureHex: receipt.signatureHex, checkedInAt: at
      });
      await tx.update(tickets).set({ status: "CHECKED_IN", updatedAt: at }).where(eq(tickets.id, ticket.id));
      await tx.insert(ticketAuditEvents).values({
        id: uid("aud"), ticketId: ticket.id, eventId: event.id, actorIdentityId,
        action: offline ? "GATE_OFFLINE_BATCH_SYNCED" : "GATE_CHECKED_IN",
        metadata: { gateId, scannedAtUnixSec: checkedInAtUnixSec, receiptSignatureHex: receipt.signatureHex }
      });
      return { admitted: true as const, ticketId: ticket.id, seatLabel: ticket.seatLabel, receipt };
    });
  }

  async checkInAtGate(input: {
    eventId: string;
    token: string;
    gateId: string;
    staffId?: string;
    now?: Date;
  }) {
    const event = await this.getEvent(input.eventId);
    const now = input.now ?? new Date();
    const verified = verifyFairPassOffline(input.token, {
      eventPublicKeyHex: event.ed25519PublicKeyHex,
      expectedEventId: event.id,
      nowUnixSec: Math.floor(now.getTime() / 1000)
    });
    if (!verified.valid || !verified.payload) {
      return { admitted: false as const, reasonCode: verified.reasonCode, reasonMessage: verified.reasonMessage };
    }
    return this.recordEntry(event, verified.payload, input.gateId, now, false, input.staffId);
  }

  async syncOfflineCheckInBatch(input: {
    eventId: string;
    staffId?: string;
    scans: Array<{ token: string; gateId: string; scannedAtUnixSec: number }>;
  }) {
    const event = await this.getEvent(input.eventId);
    const results: Array<{
      gateId: string;
      status: "SYNCED" | "CONFLICT_DUPLICATE" | "REJECTED";
      ticketId?: string;
      reasonCode?: string;
    }> = [];

    const valid: Array<{ index: number; pass: FairPassPayload; gateId: string; at: Date }> = [];
    for (const [index, scan] of input.scans.entries()) {
      const verified = verifyFairPassOffline(scan.token, {
        eventPublicKeyHex: event.ed25519PublicKeyHex,
        expectedEventId: event.id,
        nowUnixSec: scan.scannedAtUnixSec
      });
      if (!verified.valid || !verified.payload) {
        results[index] = { gateId: scan.gateId, status: "REJECTED", reasonCode: verified.reasonCode };
        continue;
      }
      valid.push({ index, pass: verified.payload, gateId: scan.gateId, at: new Date(scan.scannedAtUnixSec * 1000) });
    }

    // Overlapping batches must lock tickets in the same order. Use the signed ID,
    // breaking ties by scan order and returning every result at its original index.
    valid.sort((a, b) => a.pass.tid < b.pass.tid ? -1 : a.pass.tid > b.pass.tid ? 1 : a.index - b.index);
    for (const { index, pass, gateId, at } of valid) {
      const entry = await this.recordEntry(event, pass, gateId, at, true, input.staffId);
      if (entry.admitted) {
        results[index] = { gateId, status: "SYNCED", ticketId: entry.ticketId };
      } else {
        results[index] = {
          gateId, ticketId: pass.tid, reasonCode: entry.reasonCode,
          status: entry.reasonCode === "DUPLICATE_SCAN" ? "CONFLICT_DUPLICATE" : "REJECTED"
        };
      }
    }

    return {
      syncedCount: results.filter((r) => r.status === "SYNCED").length,
      conflictCount: results.filter((r) => r.status === "CONFLICT_DUPLICATE").length,
      rejectedCount: results.filter((r) => r.status === "REJECTED").length,
      results
    };
  }
}
