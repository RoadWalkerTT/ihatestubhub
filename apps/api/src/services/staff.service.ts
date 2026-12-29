import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { MailDelivery } from "../adapters/mail.js";
import type { AppDb } from "../db/client.js";
import { events, identities, staffAssignments as grants, ticketAuditEvents } from "../db/schema.js";
import { GateService } from "./gate.service.js";

export const gateLabel = z.string().trim().regex(/^[A-Za-z0-9_-]{1,40}$/).transform(s => s.toUpperCase());
export const staffEmail = z.string().trim().max(254).email().transform(s => s.toLowerCase());
export class StaffAccessDenied extends Error {}
export class InvitationUnavailable extends Error {}
export class MailUnavailable extends Error {}

type Grant = typeof grants.$inferSelect;
const invitationLifetime = 48 * 60 * 60 * 1000;

function view(row: Grant, now: Date) {
  const { id, eventId, gateId, status, expiresAt } = row;
  return { id, eventId, gateId, expiresAt, status: status === "PENDING" && expiresAt <= now ? "EXPIRED" : status };
}

// Staff accounts do not submit a phone number or claim a stronger verification level.
// Unlinked random values fill the existing unique, non-null phone and dedup columns.
function staffIdentity(email: string, role: "GATE_STAFF" | "ORGANIZER_ADMIN") {
  return {
    id: "ident_" + randomUUID(), email, role, verificationLevel: "EMAIL_ONLY",
    displayName: role === "GATE_STAFF" ? "Gate staff" : "Organizer",
    phoneHash: "unset_" + randomUUID(), identityDedupHash: "unset_" + randomUUID()
  };
}

// Local operator command only. Never promote an existing fan by email or expose a setup route.
export async function provisionFirstOrganizer(db: AppDb, address: string) {
  const email = staffEmail.parse(address);
  await db.transaction(async tx => {
    await tx.execute(sql`LOCK TABLE identities IN SHARE ROW EXCLUSIVE MODE`);
    const [existing] = await tx.select({ id: identities.id }).from(identities)
      .where(or(eq(identities.role, "ORGANIZER_ADMIN"), eq(identities.email, email))).limit(1);
    if (existing) throw new Error("Organizer or address already exists.");
    await tx.insert(identities).values(staffIdentity(email, "ORGANIZER_ADMIN"));
  });
}

async function audit(db: AppDb, action: string, actorIdentityId: string, row: Grant) {
  await db.insert(ticketAuditEvents).values({
    id: "aud_" + randomUUID(), actorIdentityId, eventId: row.eventId, ticketId: null, action,
    metadata: { assignmentId: row.id, gateId: row.gateId }
  });
}

export class StaffService {
  constructor(
    private readonly db: AppDb,
    private readonly mail?: MailDelivery,
    private readonly demo = false
  ) {}

  async mine(identityId: string, now = new Date()) {
    const rows = await this.db.select().from(grants).where(and(eq(grants.identityId, identityId),
      or(eq(grants.status, "ACTIVE"), and(eq(grants.status, "PENDING"), gt(grants.expiresAt, now)))))
      .orderBy(asc(grants.createdAt));
    return rows.map(row => view(row, now));
  }

  async roster(eventId: string, now = new Date()) {
    const rows = await this.db.select({ grant: grants, email: identities.email })
      .from(grants).innerJoin(identities, eq(grants.identityId, identities.id))
      .where(and(eq(grants.eventId, eventId), eq(identities.isBanned, false))).orderBy(desc(grants.createdAt));
    return rows.map(({ grant, email }) => ({ ...view(grant, now), email }));
  }

  async invite(actorId: string, eventId: string, address: string, gate: string, now = new Date()) {
    const email = staffEmail.parse(address);
    const gateId = gateLabel.parse(gate);
    if (!this.demo && !this.mail) throw new MailUnavailable();
    return this.db.transaction(async tx => {
      const [event] = await tx.select({ name: events.name }).from(events).where(eq(events.id, eventId));
      if (!event) throw new InvitationUnavailable();
      await tx.insert(identities).values(staffIdentity(email, "GATE_STAFF"))
        .onConflictDoNothing({ target: identities.email });
      const [person] = await tx.select().from(identities).where(eq(identities.email, email)).for("update");
      if (!person || person.isBanned || person.role === "ORGANIZER_ADMIN") throw new InvitationUnavailable();

      const sameGate = and(eq(grants.identityId, person.id), eq(grants.eventId, eventId), eq(grants.gateId, gateId));
      await tx.update(grants).set({ status: "EXPIRED" })
        .where(and(sameGate, eq(grants.status, "PENDING"), lte(grants.expiresAt, now)));
      const [grant] = await tx.insert(grants).values({
        id: "staff_" + randomUUID(), eventId, identityId: person.id, gateId, createdAt: now,
        expiresAt: new Date(now.getTime() + invitationLifetime)
      }).onConflictDoNothing().returning();
      if (!grant) throw new InvitationUnavailable();
      await audit(tx, "STAFF_INVITED", actorId, grant);

      // The transport has a bounded timeout. A rejected send rolls back the new
      // account and invitation. The message itself never grants access.
      if (!this.demo) {
        try {
          await this.mail!.sendInvitation({ to: email, eventName: event.name, gateId, expiresAt: grant.expiresAt });
        } catch {
          throw new MailUnavailable();
        }
      }
      return { ...view(grant, now), email };
    });
  }

  async accept(identityId: string, id: string, now = new Date()) {
    return this.db.transaction(async tx => {
      const [row] = await tx.update(grants).set({ status: "ACTIVE", acceptedAt: now })
        .where(and(eq(grants.id, id), eq(grants.identityId, identityId), eq(grants.status, "PENDING"),
          gt(grants.expiresAt, now))).returning();
      if (!row) throw new InvitationUnavailable();
      await audit(tx, "STAFF_ACCEPTED", identityId, row);
      return view(row, now);
    });
  }

  async revoke(actorId: string, eventId: string, id: string, now = new Date()) {
    return this.db.transaction(async tx => {
      const [row] = await tx.update(grants).set({ status: "REVOKED", revokedAt: now })
        .where(and(eq(grants.id, id), eq(grants.eventId, eventId),
          inArray(grants.status, ["PENDING", "ACTIVE"]))).returning();
      if (!row) throw new InvitationUnavailable();
      await audit(tx, "STAFF_REVOKED", actorId, row);
      return { revoked: true };
    });
  }

  // Hold shared locks through the complete gate operation. Revocation must
  // serialize with admission and an unauthorized batch cannot partially commit.
  async withGateAccess<T>(
    identityId: string, eventId: string,
    operation: { kind: "bundle" } | { kind: "online"; gateId: string } |
      { kind: "batch"; scans: Array<{ gateId: string; assignmentId?: string; scannedAtUnixSec: number }> },
    run: (gate: GateService) => Promise<T>
  ): Promise<T> {
    return this.db.transaction(async tx => {
      const [person] = await tx.select({ role: identities.role }).from(identities)
        .where(and(eq(identities.id, identityId), eq(identities.isBanned, false))).for("share");
      if (!person) throw new StaffAccessDenied();
      if (person.role !== "ORGANIZER_ADMIN") {
        const active = await tx.select({ id: grants.id, gateId: grants.gateId, acceptedAt: grants.acceptedAt }).from(grants)
          .where(and(eq(grants.identityId, identityId), eq(grants.eventId, eventId), eq(grants.status, "ACTIVE")))
          .orderBy(asc(grants.id)).for("share");
        const allowed = new Map(active.map(row => [row.gateId, row]));
        if (!allowed.size || (operation.kind === "online" && !allowed.has(operation.gateId)) ||
            (operation.kind === "batch" && operation.scans.some(scan => {
              const grant = allowed.get(scan.gateId);
              // Both the signed pass and scanner use whole Unix seconds.
              return !grant?.acceptedAt || grant.id !== scan.assignmentId ||
                scan.scannedAtUnixSec < Math.floor(grant.acceptedAt.getTime() / 1000);
            }))) throw new StaffAccessDenied();
      }
      return run(new GateService(tx));
    });
  }
}
