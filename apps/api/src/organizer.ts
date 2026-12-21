import { listMembers, changeMember, financeSummary } from "./services/members.service.js";
import type { Hono, Context } from "hono";
import { z } from "zod";
import { and, eq, isNull, isNotNull, desc } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import {
  permissions,
  teamRoles,
  can,
  type UserRole,
  SiteConfigSchema,
  type SiteConfig
} from "@ihatestubhub/core";
import type { AppDb } from "./db/client.js";
import { gateAssignments, gateReports, siteImages, siteState, ticketAuditEvents } from "./db/schema.js";
import {
  acceptAssignment,
  inviteStaff,
  listAssignments,
  retireScanner,
  revokeAssignment,
  staffEmail
} from "./services/staff.service.js";

const changeSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("save"),
    config: SiteConfigSchema,
    revision: z.number().int().nonnegative()
  }),
  z.strictObject({ action: z.enum(["publish", "rollback"]), revision: z.number().int().nonnegative() })
]);

export async function publishedConfig(db: AppDb) {
  const [state] = await db
    .select({ published: siteState.published })
    .from(siteState)
    .where(eq(siteState.id, 1));
  return state?.published ?? null;
}

const assetPath = (id: string) => "/api-proxy/api/site/images/" + id;

function imageType(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "image/png";
  if (bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))) return "image/jpeg";
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP")
    return "image/webp";
  throw new Error("Choose a PNG, JPEG or WebP image.");
}

export function organizerRoutes(
  app: Hono,
  db: AppDb,
  requireRole: (c: Context, roles: readonly UserRole[]) => Promise<{ id: string; role: string }>,
  defaults?: SiteConfig
) {
  const editor = (c: Context) => requireRole(c, permissions.draft);
  const supervisor = (c: Context) => requireRole(c, permissions.gates);

  app.get("/api/organizer/members", async (c) => {
    await requireRole(c, permissions.access);
    return c.json({ members: await listMembers(db) });
  });
  app.post("/api/organizer/members", async (c) => {
    const actor = await requireRole(c, permissions.access);
    const input = z.strictObject({ email: staffEmail, role: z.enum(teamRoles) }).parse(await c.req.json());
    const member = await changeMember(db, actor.id, input);
    return member
      ? c.json(member, 201)
      : c.json({ error: "Use a separate work address or edit the existing member." }, 409);
  });
  app.post("/api/organizer/members/:id", async (c) => {
    const actor = await requireRole(c, permissions.access);
    const update = z
      .strictObject({ role: z.enum([...teamRoles, "INACTIVE"]), revision: z.number().int().nonnegative() })
      .parse(await c.req.json());
    const member = await changeMember(db, actor.id, { ...update, id: c.req.param("id") });
    return member ? c.json(member) : c.json({ error: "Member changed or unavailable." }, 409);
  });
  app.get("/api/organizer/finance", async (c) => {
    await requireRole(c, permissions.finance);
    return c.json({ events: await financeSummary(db) });
  });

  app.get("/api/site", async (c) => c.json({ published: await publishedConfig(db), defaults }));

  app.get("/api/organizer/site", async (c) => {
    await editor(c);
    const [state] = await db.select().from(siteState).where(eq(siteState.id, 1));
    return c.json(state ?? { revision: 0, draft: null, published: null, canRollback: false });
  });
  app.post("/api/organizer/site", async (c) => {
    const actor = await editor(c);
    const change = changeSchema.parse(await c.req.json());
    if (change.action !== "save" && !can(actor.role, "publish")) {
      return c.json({ error: "Administrator approval required." }, 403);
    }
    // Compare revisions under a single row lock. Publish exactly the reviewed
    // draft, and retain a null snapshot when rolling back to deployment defaults.
    const next = await db.transaction(async (tx) => {
      await tx.insert(siteState).values({ id: 1 }).onConflictDoNothing();
      const [state] = await tx.select().from(siteState).where(eq(siteState.id, 1)).for("update");
      if (!state || state.revision !== change.revision) return null;
      if (change.action === "publish" && !state.draft) throw new Error("Save a draft first.");
      if (change.action === "rollback" && !state.canRollback) throw new Error("No prior version.");
      const updated =
        change.action === "save"
          ? { draft: change.config }
          : change.action === "publish"
            ? {
                published: SiteConfigSchema.parse(state.draft),
                draft: null,
                previous: state.published,
                canRollback: true
              }
            : { published: state.previous, previous: null, canRollback: false };
      const [row] = await tx
        .update(siteState)
        .set({
          ...updated,
          revision: state.revision + 1,
          updatedBy: actor.id
        })
        .where(eq(siteState.id, 1))
        .returning();
      return row;
    });
    return next
      ? c.json(next)
      : c.json({ error: "Another organizer updated the site. Export your changes and reload." }, 409);
  });

  app.post("/api/organizer/images", async (c) => {
    const actor = await editor(c);
    const { data } = z
      .strictObject({ data: z.string().min(16).max(1_398_104).base64() })
      .parse(await c.req.json());
    const bytes = Buffer.from(data, "base64");
    if (bytes.length > 1_048_576) return c.json({ error: "Image exceeds 1 MiB." }, 413);
    const id = randomUUID();
    await db.insert(siteImages).values({ id, uploadedBy: actor.id, mime: imageType(bytes), data });
    return c.json({ path: assetPath(id) }, 201);
  });
  app.get("/api/site/images/:id", async (c) => {
    const id = c.req.param("id");
    const config = await publishedConfig(db);
    if (config?.site.logo !== assetPath(id) && config?.home.banner !== assetPath(id)) await editor(c);
    const [image] = await db.select().from(siteImages).where(eq(siteImages.id, id));
    if (!image) return c.notFound();
    return c.body(new Uint8Array(Buffer.from(image.data, "base64")), 200, {
      "Content-Type": image.mime,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox"
    });
  });

  app.get("/api/organizer/staff", async (c) => {
    await supervisor(c);
    const [assignments, reports] = await Promise.all([
      listAssignments(db),
      db.select().from(gateReports).orderBy(desc(gateReports.lastSeen))
    ]);
    return c.json({ assignments, reports });
  });
  app.post("/api/organizer/staff", async (c) => {
    const actor = await supervisor(c);
    const input = z
      .strictObject({
        email: staffEmail,
        gateId: z.string().trim().min(1).max(64),
        eventId: z.string().min(1).max(128)
      })
      .parse(await c.req.json());
    return c.json(await inviteStaff(db, actor.id, input), 201);
  });
  app.post("/api/organizer/staff/:id/revoke", async (c) => {
    await supervisor(c);
    const updated = await revokeAssignment(db, c.req.param("id"));
    return updated ? c.json(updated) : c.json({ error: "Assignment unavailable." }, 404);
  });
  app.post("/api/staff/assignments/:id/report", async (c) => {
    const staff = await requireRole(c, ["GATE_STAFF"]);
    const assignmentId = c.req.param("id");
    // Reports contain only queue metadata. They cannot record an admission.
    const input = z
      .strictObject({
        deviceId: z.string().uuid(),
        pending: z.number().int().nonnegative(),
        conflicts: z
          .array(
            z.strictObject({
              ticketId: z.string().min(1).max(128),
              scannedAtUnixSec: z.number().int().positive(),
              reason: z.string().regex(/^[A-Z_0-9]{1,80}$/)
            })
          )
          .max(500)
      })
      .parse(await c.req.json());
    const result = await db.transaction(async (tx) => {
      const [assignment] = await tx
        .select()
        .from(gateAssignments)
        .where(
          and(
            eq(gateAssignments.id, assignmentId),
            eq(gateAssignments.staffId, staff.id),
            isNotNull(gateAssignments.acceptedAt),
            isNull(gateAssignments.revokedAt)
          )
        )
        .for("update");
      if (!assignment) return null;
      const [prev] = await tx
        .select()
        .from(gateReports)
        .where(and(eq(gateReports.assignmentId, assignmentId), eq(gateReports.deviceId, input.deviceId)))
        .for("update");
      if (prev?.retiredAt) return null;
      const same =
        prev &&
        prev.conflicts.length === input.conflicts.length &&
        prev.conflicts.every((row, i) => {
          const item = input.conflicts[i]!;
          return (
            row.ticketId === item.ticketId &&
            row.scannedAtUnixSec === item.scannedAtUnixSec &&
            row.reason === item.reason
          );
        });
      const reviewed = !!same && prev.reviewed;
      const data = {
        ...input,
        assignmentId,
        lastSeen: new Date(),
        reviewed,
        revision: (prev?.revision ?? 0) + (same ? 0 : 1)
      };
      if (prev) await tx.update(gateReports).set(data).where(eq(gateReports.id, prev.id));
      else await tx.insert(gateReports).values({ id: randomUUID(), ...data });
      return { reviewed };
    });
    return result ? c.json(result) : c.json({ error: "Assignment unavailable." }, 403);
  });
  app.post("/api/staff/assignments/:id/retire", async (c) => {
    const staff = await requireRole(c, ["GATE_STAFF"]);
    const { deviceId } = z.strictObject({ deviceId: z.string().uuid() }).parse(await c.req.json());
    const result = await retireScanner(db, c.req.param("id"), staff.id, deviceId);
    if (result === "denied") return c.json({ error: "Assignment unavailable." }, 403);
    if (result === "pending") return c.json({ error: "Sync and report an empty queue first." }, 409);
    return c.json({ retired: true });
  });
  app.post("/api/organizer/reports/:id/review", async (c) => {
    const actor = await supervisor(c);
    const { revision } = z.strictObject({ revision: z.number().int().positive() }).parse(await c.req.json());
    const reviewed = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(gateReports)
        .set({ reviewed: true })
        .where(
          and(
            eq(gateReports.id, c.req.param("id")),
            eq(gateReports.revision, revision),
            eq(gateReports.reviewed, false)
          )
        )
        .returning();
      if (!row) return false;
      if (!row.conflicts.length) throw new Error("There are no conflicts to review.");
      const [assignment] = await tx
        .select()
        .from(gateAssignments)
        .where(eq(gateAssignments.id, row.assignmentId));
      if (!assignment) throw new Error("Assignment unavailable.");
      await tx.insert(ticketAuditEvents).values(
        row.conflicts.map((conflict) => ({
          id: randomUUID(),
          eventId: assignment.eventId,
          ticketId: conflict.ticketId,
          actorIdentityId: actor.id,
          action: "GATE_CONFLICT_REVIEWED",
          metadata: {
            assignmentId: assignment.id,
            gateId: assignment.gateId,
            reason: conflict.reason,
            scannedAtUnixSec: conflict.scannedAtUnixSec,
            deviceId: row.deviceId
          }
        }))
      );
      return true;
    });
    return reviewed
      ? c.json({ reviewed })
      : c.json({ error: "This report changed. Refresh before reviewing." }, 409);
  });
  app.get("/api/staff/assignments", async (c) => {
    const staff = await requireRole(c, ["GATE_STAFF"]);
    return c.json({ assignments: await listAssignments(db, staff.id) });
  });
  app.post("/api/staff/assignments/:id/accept", async (c) => {
    const staff = await requireRole(c, ["GATE_STAFF"]);
    const updated = await acceptAssignment(db, c.req.param("id"), staff.id);
    return updated ? c.json(updated) : c.json({ error: "Invitation expired or unavailable." }, 409);
  });
}
