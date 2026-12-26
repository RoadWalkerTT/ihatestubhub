import crypto from "node:crypto";
import { and, eq, sql, type SQLWrapper } from "drizzle-orm";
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
import { activeAssignment } from "./staff.service.js";
import { availableForAdmission } from "./transfer-lifecycle.js";
import { events, gateAssignments, gateCheckins, ticketAuditEvents, tickets } from "../db/schema.js";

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
    const [tkt] = await this.db.select().from(tickets)
      .where(and(eq(tickets.id, input.ticketId), availableForAdmission(this.db)));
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

    const eventTickets = await this.db.select({
      id: tickets.id, credentialVersion: tickets.credentialVersion, status: tickets.status,
      available: sql<boolean>`case when ${tickets.status} = 'ACTIVE' then ${availableForAdmission(this.db)} else false end`
    }).from(tickets).where(eq(tickets.eventId, eventId));
    const checkins = await this.db
      .select()
      .from(gateCheckins)
      .where(eq(gateCheckins.eventId, eventId));

    const revokedTicketIds: string[] = [];
    const admitted = new Set(checkins.map(c => c.ticketId));
    const minValidVersionByTicketId: Record<string, number> = {};

    for (const tkt of eventTickets) {
      if (!tkt.available && !(tkt.status === "CHECKED_IN" && admitted.has(tkt.id))) {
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
      checkedInTicketIds: [...admitted]
    };
  }

  private async getEvent(eventId: string) {
    const [event] = await this.db.select({
      id: events.id,
      ed25519PublicKeyHex: events.ed25519PublicKeyHex,
      ed25519PrivateKeyHex: events.ed25519PrivateKeyHex
    }).from(events).where(eq(events.id, eventId));
    if (!event) throw new Error("Event not found.");
    return event;
  }

  // All gates must take the same ticket lock before issuing a receipt. Recheck
  // ownership, version and status here even when a prior offline check passed.
  private async recordEntry(
    event: Pick<typeof events.$inferSelect, "id" | "ed25519PrivateKeyHex">,
    pass: FairPassPayload,
    gateId: string,
    at: Date,
    offline: boolean,
    staffId?: string,
    scoped = false,
    scanId?: string,
    assignmentId?: string
  ) {
    return this.db.transaction(async tx => {
      const lockTicket = (eventId: string | SQLWrapper) => tx.select({
        id: tickets.id, status: tickets.status, ownerIdentityId: tickets.ownerIdentityId,
        credentialVersion: tickets.credentialVersion, seatLabel: tickets.seatLabel,
        available: sql<boolean>`${availableForAdmission(tx)}`.as("available")
      }).from(tickets)
        .where(and(eq(tickets.id, pass.tid), eq(tickets.eventId, eventId)))
        .for("update");
      let ticket;
      if (scoped) {
        // The lateral lookup depends on the locked grant, preserving lock order.
        // A missing ticket leaves the grant row intact. A revoked grant returns no row.
        const grant = tx.select({ eventId: gateAssignments.eventId }).from(gateAssignments)
          .where(activeAssignment(staffId!, event.id, gateId, assignmentId)).for("share").as("permission");
        const [row] = await tx.select().from(grant)
          .leftJoinLateral(lockTicket(grant.eventId).as("ticket"), sql`true`);
        if (!row) throw new Error("Gate assignment has been revoked.");
        ticket = row.ticket;
      } else {
        [ticket] = await lockTicket(event.id);
      }
      const actorIdentityId = staffId ?? null;
      if (ticket?.status === "CHECKED_IN") {
        if (offline) {
          // A response can be lost after commit. Only the originating queue
          // item may acknowledge the existing entry. Never issue a new receipt.
          if (scanId && staffId && ticket.credentialVersion === pass.cv) {
            const [recorded] = await tx
              .select({ id: gateCheckins.id })
              .from(gateCheckins)
              .where(and(
                eq(gateCheckins.ticketId, ticket.id),
                eq(gateCheckins.eventId, event.id),
                eq(gateCheckins.offlineScanId, scanId),
                eq(gateCheckins.operatorId, staffId),
                eq(gateCheckins.gateId, gateId),
                eq(gateCheckins.checkedInAt, at),
                eq(gateCheckins.ownerHash, pass.oh)
              ));
            if (recorded) {
              return {
                admitted: false as const,
                reasonCode: "ALREADY_SYNCED" as const,
                reasonMessage: "This offline entry is already recorded."
              };
            }
          }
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
      if (!ticket || ticket.status !== "ACTIVE" || !ticket.available) {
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
      // Write the status, audit and unique receipt in one round trip while
      // holding the same ticket lock. Any constraint failure rolls back all three.
      const admitted = tx.$with("admitted").as(tx.update(tickets)
        .set({ status: "CHECKED_IN", updatedAt: at }).where(eq(tickets.id, ticket.id)));
      const audit = tx.$with("admission_audit").as(tx.insert(ticketAuditEvents).values({
        id: uid("aud"), ticketId: ticket.id, eventId: event.id, actorIdentityId,
        action: offline ? "GATE_OFFLINE_BATCH_SYNCED" : "GATE_CHECKED_IN",
        metadata: { gateId, scannedAtUnixSec: checkedInAtUnixSec, receiptSignatureHex: receipt.signatureHex }
      }));
      await tx.with(admitted, audit).insert(gateCheckins).values({
        id: uid("chk"), ticketId: ticket.id, eventId: event.id, gateId,
        operatorId: actorIdentityId, offlineScanId: offline ? scanId ?? null : null,
        ownerHash: pass.oh, receiptSignatureHex: receipt.signatureHex, checkedInAt: at
      });
      return { admitted: true as const, ticketId: ticket.id, seatLabel: ticket.seatLabel, receipt };
    });
  }

  async checkInAtGate(input: {
    assignmentId?: string;
    eventId: string;
    token: string;
    gateId: string;
    staffId?: string;
    scoped?: boolean;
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
    return this.recordEntry(event, verified.payload, input.gateId, now, false, input.staffId, input.scoped, undefined, input.assignmentId);
  }

  async syncOfflineCheckInBatch(input: {
    assignmentId?: string;
    eventId: string;
    staffId?: string;
    scoped?: boolean;
    scans: Array<{ token: string; gateId: string; scannedAtUnixSec: number; scanId?: string }>;
  }) {
    const event = await this.getEvent(input.eventId);
    const results: Array<{
      gateId: string;
      status: "SYNCED" | "CONFLICT_DUPLICATE" | "REJECTED";
      ticketId?: string;
      reasonCode?: string;
    }> = [];

    for (const scan of input.scans) {
      const verified = verifyFairPassOffline(scan.token, {
        eventPublicKeyHex: event.ed25519PublicKeyHex,
        expectedEventId: event.id,
        nowUnixSec: scan.scannedAtUnixSec
      });
      const { gateId } = scan;
      if (!verified.valid || !verified.payload) {
        results.push({ gateId, status: "REJECTED", reasonCode: verified.reasonCode });
        continue;
      }
      const entry = await this.recordEntry(
        event, verified.payload, gateId, new Date(scan.scannedAtUnixSec * 1000),
        true, input.staffId, input.scoped, scan.scanId, input.assignmentId
      );
      if (entry.admitted || entry.reasonCode === "ALREADY_SYNCED") {
        results.push({ gateId, status: "SYNCED", ticketId: verified.payload.tid });
      } else {
        results.push({
          gateId, ticketId: verified.payload.tid, reasonCode: entry.reasonCode,
          status: entry.reasonCode === "DUPLICATE_SCAN" ? "CONFLICT_DUPLICATE" : "REJECTED"
        });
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
