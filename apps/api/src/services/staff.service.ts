import { randomUUID } from "node:crypto";
import { and, eq, gt, isNotNull, isNull, lte, desc } from "drizzle-orm";
import { z } from "zod";
import type { AppDb } from "../db/client.js";
import {
  events,
  gateAssignments as grants,
  gateReports,
  identities,
  ticketAuditEvents
} from "../db/schema.js";

export const staffEmail = z.string().trim().toLowerCase().email().max(254);

// An invitation never upgrades a fan account or grants a preexisting account
// access to another role. Staff use a dedicated work address and email OTP.
export async function provisionOperator(db: AppDb, email: string, role: "ORGANIZER_ADMIN" | "GATE_STAFF") {
  const address = staffEmail.parse(email);
  const id = randomUUID();
  await db
    .insert(identities)
    .values({
      id,
      role,
      email: address,
      displayName: role === "GATE_STAFF" ? "Gate staff" : "Organizer",
      phoneHash: "operator-" + id,
      identityDedupHash: "operator-" + id,
      verificationLevel: "EMAIL_ONLY"
    })
    .onConflictDoNothing({ target: identities.email });
  const [operator] = await db.select().from(identities).where(eq(identities.email, address));
  if (!operator || operator.role !== role || operator.isBanned) {
    throw new Error("Use a separate work address for this role.");
  }
  return operator;
}

export async function inviteStaff(
  db: AppDb,
  actor: string,
  input: { email: string; eventId: string; gateId: string }
) {
  const [event] = await db.select({ id: events.id }).from(events).where(eq(events.id, input.eventId));
  if (!event) throw new Error("Event unavailable.");
  const staff = await provisionOperator(db, input.email, "GATE_STAFF");
  const now = new Date();
  return db.transaction(async (tx) => {
    await tx
      .update(grants)
      .set({ revokedAt: now })
      .where(
        and(
          eq(grants.staffId, staff.id),
          eq(grants.eventId, event.id),
          eq(grants.gateId, input.gateId),
          isNull(grants.acceptedAt),
          isNull(grants.revokedAt),
          lte(grants.expiresAt, now)
        )
      );
    const [created] = await tx
      .insert(grants)
      .values({
        id: randomUUID(),
        staffId: staff.id,
        eventId: event.id,
        gateId: input.gateId,
        invitedBy: actor,
        expiresAt: new Date(now.getTime() + 48 * 3600_000)
      })
      .onConflictDoNothing()
      .returning();
    if (!created) throw new Error("This staff member already has an invitation or assignment for this gate.");
    return { id: created.id };
  });
}

export function listAssignments(db: AppDb, staffId?: string) {
  return db
    .select({
      id: grants.id,
      gateId: grants.gateId,
      eventId: grants.eventId,
      event: events.name,
      email: identities.email,
      expiresAt: grants.expiresAt,
      acceptedAt: grants.acceptedAt,
      revokedAt: grants.revokedAt
    })
    .from(grants)
    .innerJoin(identities, eq(identities.id, grants.staffId))
    .innerJoin(events, eq(events.id, grants.eventId))
    .where(staffId ? and(eq(grants.staffId, staffId), isNull(grants.revokedAt)) : undefined)
    .orderBy(desc(grants.invitedAt));
}

export async function acceptAssignment(db: AppDb, id: string, staffId: string) {
  const now = new Date();
  const [row] = await db
    .update(grants)
    .set({ acceptedAt: now })
    .where(
      and(
        eq(grants.id, id),
        eq(grants.staffId, staffId),
        isNull(grants.revokedAt),
        isNull(grants.acceptedAt),
        gt(grants.expiresAt, now)
      )
    )
    .returning();
  return row && { id: row.id };
}

// Serialize with heartbeats and revocation. A retry after a lost reply is safe
// even when the last device has already closed this assignment.
export async function retireScanner(db: AppDb, id: string, staffId: string, deviceId: string) {
  return db.transaction(async (tx) => {
    const [grant] = await tx
      .select()
      .from(grants)
      .where(and(eq(grants.id, id), eq(grants.staffId, staffId), isNotNull(grants.acceptedAt)))
      .for("update");
    if (!grant) return "denied";
    const devices = await tx.select().from(gateReports).where(eq(gateReports.assignmentId, id)).for("update");
    const current = devices.find((row) => row.deviceId === deviceId);
    if (current?.retiredAt) return "retired";
    if (grant.revokedAt) return "denied";
    if (
      !current ||
      current.pending ||
      current.conflicts.length ||
      Date.now() - current.lastSeen.getTime() > 90000
    )
      return "pending";

    // A replacement invitation can recover the same browser's queue after an
    // emergency revocation. Never supersede a different operator, device or lane.
    const previous = await tx
      .select({ report: gateReports })
      .from(gateReports)
      .innerJoin(grants, eq(grants.id, gateReports.assignmentId))
      .where(
        and(
          eq(grants.staffId, staffId),
          eq(grants.eventId, grant.eventId),
          eq(grants.gateId, grant.gateId),
          isNotNull(grants.revokedAt),
          eq(gateReports.deviceId, deviceId),
          isNull(gateReports.retiredAt)
        )
      )
      .for("update");
    if (previous.some(({ report }) => report.conflicts.length && !report.reviewed)) return "pending";
    const retiredAt = new Date();
    for (const row of [current, ...previous.map(({ report }) => report)]) {
      await tx
        .update(gateReports)
        .set({ retiredAt, pending: 0, conflicts: [] })
        .where(eq(gateReports.id, row.id));
      await tx.insert(ticketAuditEvents).values({
        id: randomUUID(),
        eventId: grant.eventId,
        actorIdentityId: staffId,
        action: "SCANNER_RETIRED",
        metadata: {
          assignmentId: row.assignmentId,
          finalAssignmentId: id,
          gateId: grant.gateId,
          deviceId,
          previousPending: row.pending
        }
      });
    }
    if (devices.every((row) => row.retiredAt || row.id === current.id))
      await tx.update(grants).set({ revokedAt: retiredAt }).where(eq(grants.id, id));
    return "retired";
  });
}

export async function revokeAssignment(db: AppDb, id: string) {
  const [row] = await db
    .update(grants)
    .set({ revokedAt: new Date() })
    .where(and(eq(grants.id, id), isNull(grants.revokedAt)))
    .returning();
  return row && { id: row.id };
}

export function activeAssignment(staffId: string, eventId: string, gateId?: string, assignmentId?: string) {
  return and(
    assignmentId ? eq(grants.id, assignmentId) : undefined,
    eq(grants.staffId, staffId),
    eq(grants.eventId, eventId),
    gateId === undefined ? undefined : eq(grants.gateId, gateId),
    isNotNull(grants.acceptedAt),
    isNull(grants.revokedAt)
  );
}

export async function assignedGates(db: AppDb, staffId: string, eventId: string, assignmentId?: string) {
  const rows = await db
    .select({ gateId: grants.gateId })
    .from(grants)
    .where(activeAssignment(staffId, eventId, undefined, assignmentId));
  return new Set(rows.map((row) => row.gateId));
}
