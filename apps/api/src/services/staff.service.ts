import { randomUUID } from "node:crypto";
import { and, eq, gt, isNotNull, isNull, lte, desc } from "drizzle-orm";
import { z } from "zod";
import type { AppDb } from "../db/client.js";
import { events, gateAssignments as grants, identities } from "../db/schema.js";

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

export async function revokeAssignment(db: AppDb, id: string) {
  const [row] = await db
    .update(grants)
    .set({ revokedAt: new Date() })
    .where(and(eq(grants.id, id), isNull(grants.revokedAt)))
    .returning();
  return row && { id: row.id };
}

export function activeAssignment(staffId: string, eventId: string, gateId?: string) {
  return and(
    eq(grants.staffId, staffId),
    eq(grants.eventId, eventId),
    gateId === undefined ? undefined : eq(grants.gateId, gateId),
    isNotNull(grants.acceptedAt),
    isNull(grants.revokedAt)
  );
}

export async function assignedGates(db: AppDb, staffId: string, eventId: string) {
  const rows = await db
    .select({ gateId: grants.gateId })
    .from(grants)
    .where(activeAssignment(staffId, eventId));
  return new Set(rows.map((row) => row.gateId));
}
