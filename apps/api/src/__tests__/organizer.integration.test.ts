import { afterEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { DefaultIdentityAdapter } from "../adapters/identity.js";
import { MockPaymentAdapter } from "../adapters/payment.js";
import { deliveryFromEnvironment, type DeliverCode } from "../adapters/code-delivery.js";
import { createApp } from "../app.js";
import { createDatabase, type DatabaseHandle } from "../db/client.js";
import { gateAssignments, gateReports, ticketAuditEvents } from "../db/schema.js";
import { seedDemoData } from "../seed.js";
import { provisionOperator } from "../services/staff.service.js";

describe("organizer and assigned gate access", () => {
  let handle: DatabaseHandle;
  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await handle?.close();
  });

  async function setup(deliverCode?: DeliverCode) {
    handle = await createDatabase();
    const { app, services } = createApp({
      db: handle.db,
      identityAdapter: new DefaultIdentityAdapter("organizer-tests"),
      paymentAdapter: new MockPaymentAdapter(),
      webhookSecret: crypto.randomUUID(),
      deliverCode
    });
    const admin = await provisionOperator(handle.db, "office@example.invalid", "ORGANIZER_ADMIN");
    const session = async (id: string) => (await services.auth.mintSession(id)).sessionToken;
    const adminToken = await session(admin.id);
    const call = (url: string, token?: string, body?: unknown) =>
      app.request("/api/" + url, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: "Bearer " + token } : {})
        },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
    return { app, call, admin, adminToken, services, session };
  }

  it("isolates drafts, rejects stale edits, and rolls back one published snapshot", async () => {
    const { app, call, adminToken, session } = await setup();
    const employee = await provisionOperator(handle.db, "entry@example.invalid", "GATE_STAFF");
    const staff = await session(employee.id);
    const save = (revision: number, title: string) => ({
      revision,
      action: "save",
      config: { site: { title } }
    });
    const page = "organizer/site";
    expect((await call(page)).status).toBe(401);
    expect((await call(page, staff)).status).toBe(403);
    expect((await call(page, staff, save(0, "denied"))).status).toBe(403);
    expect(
      (
        await app.request("/api/organizer/site", {
          method: "POST",
          headers: { origin: "https://unrelated.invalid", authorization: "Bearer " + adminToken },
          body: JSON.stringify(save(0, "denied"))
        })
      ).status
    ).toBe(403);
    expect(
      (
        await call(page, adminToken, {
          action: "save",
          revision: 0,
          config: { home: { sections: ["hero", "hero", "trust"] } }
        })
      ).status
    ).toBe(400);
    expect(
      (
        await call("organizer/images", adminToken, {
          data: Buffer.from("<svg>no upload</svg>").toString("base64")
        })
      ).status
    ).toBe(400);
    const writers = await Promise.all([
      call(page, adminToken, save(0, "First")),
      call(page, adminToken, save(0, "First"))
    ]);
    expect(writers.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await (await call("site")).json()).toEqual({ published: null });
    expect((await call(page, adminToken, { action: "publish", revision: 1 })).status).toBe(200);
    await call(page, adminToken, save(2, "Second"));
    expect(await (await call("site")).json()).toMatchObject({ published: { site: { title: "First" } } });
    await call(page, adminToken, { action: "publish", revision: 3 });
    expect(await (await call("site")).json()).toMatchObject({ published: { site: { title: "Second" } } });
    await call(page, adminToken, { action: "rollback", revision: 4 });
    expect(await (await call("site")).json()).toMatchObject({ published: { site: { title: "First" } } });
    expect((await call(page, adminToken, { action: "rollback", revision: 5 })).status).toBe(400);
  });

  it("requires accepted, current assignments for event bundles, online checks and every item in a batch", async () => {
    const { call, adminToken, session, services } = await setup();
    await seedDemoData(services);
    const [event, other] = await services.ticketing.listEvents();
    const email = "north@example.invalid";
    const create = { email, eventId: event!.id, gateId: "NORTH-03" };
    const invite = await call("organizer/staff", adminToken, create);
    expect(invite.status).toBe(201);
    const { id } = (await invite.json()) as { id: string };
    const operator = await provisionOperator(handle.db, email, "GATE_STAFF");
    const staff = await session(operator.id);
    const colleague = await session(
      (await provisionOperator(handle.db, "second@example.invalid", "GATE_STAFF")).id
    );
    const accept = "staff/assignments/" + id + "/accept";
    const gate = "events/" + event!.id + "/gate/";
    const scan = {
      token: "FP1.invalid.sample",
      gateId: create.gateId,
      scannedAtUnixSec: Math.floor(Date.now() / 1000)
    };
    expect((await call("organizer/staff", staff, create)).status).toBe(403);
    expect((await call("organizer/staff", adminToken, create)).status).toBe(400);
    expect((await call(gate + "bundle", staff)).status).toBe(403);
    expect((await call(accept, colleague, {})).status).toBe(409);
    expect((await call(accept, staff, {})).status).toBe(200);
    expect((await call(accept, staff, {})).status).toBe(409);
    expect((await call(gate + "bundle", staff)).status).toBe(200);
    expect((await call("events/" + event!.id + "/telemetry", staff)).status).toBe(403);
    expect((await call("events/" + other!.id + "/gate/bundle", staff)).status).toBe(403);
    expect((await call("events/" + other!.id + "/gate/checkin", staff, scan)).status).toBe(403);
    expect((await call(gate + "checkin", staff, { ...scan, gateId: "WEST" })).status).toBe(403);
    expect(
      (await call(gate + "sync-batch", staff, { scans: [scan, { ...scan, gateId: "WEST" }] })).status
    ).toBe(403);
    expect((await call(gate + "sync-batch", staff, { scans: [scan] })).status).toBe(200);
    // An administrator signing into the same browser must not unknowingly
    // submit a stale operator's queue, even with independent access to the gate.
    const context = { expectedOperatorId: operator.id, assignmentId: id };
    for (const [path, body] of [["checkin", scan], ["sync-batch", { scans: [scan] }]] as const) {
      expect((await call(gate + path, adminToken, { ...body, expectedOperatorId: operator.id })).status).toBe(403);
      expect((await call(gate + path, staff, { ...body, ...context, assignmentId: "old" })).status).toBe(403);
    }
    expect((await call(gate + "sync-batch", staff, { ...context, scans: [scan] })).status).toBe(200);
    const reportPath = "staff/assignments/" + id + "/report";
    const report = {
      deviceId: crypto.randomUUID(),
      pending: 1,
      conflicts: [{ ticketId: "sample", reason: "DUPLICATE_SCAN", scannedAtUnixSec: scan.scannedAtUnixSec }]
    };
    expect((await call(reportPath, colleague, report)).status).toBe(403);
    expect((await call(reportPath, staff, { ...report, token: "private" })).status).toBe(400);
    expect(await (await call(reportPath, staff, report)).json()).toEqual({ reviewed: false });
    const retirePath = "staff/assignments/" + id + "/retire";
    const first = { deviceId: report.deviceId };
    expect((await call(retirePath, colleague, first)).status).toBe(403);
    expect((await call(retirePath, adminToken, first)).status).toBe(403);
    expect((await call(retirePath, staff, first)).status).toBe(409);
    const team = (await (await call("organizer/staff", adminToken)).json()) as {
      reports: { id: string; revision: number }[];
    };
    const review = "organizer/reports/" + team.reports[0]!.id + "/review";
    const revision = team.reports[0]!.revision;
    expect((await call(review, staff, { revision })).status).toBe(403);
    expect((await call(review, adminToken, { revision: revision + 1 })).status).toBe(409);
    expect((await call(review, adminToken, { revision })).status).toBe(200);
    expect(await (await call(reportPath, staff, report)).json()).toEqual({ reviewed: true });
    expect((await call(retirePath, staff, first)).status).toBe(409);
    report.conflicts[0]!.ticketId = "another";
    expect(await (await call(reportPath, staff, report)).json()).toEqual({ reviewed: false });
    expect((await call("organizer/staff/" + id + "/revoke", adminToken, {})).status).toBe(200);
    expect((await call(reportPath, staff, report)).status).toBe(403);
    for (const action of ["checkin", "sync-batch"]) {
      expect((await call(gate + action, staff, action === "checkin" ? scan : { scans: [scan] })).status).toBe(
        403
      );
    }
    expect((await call(gate + "bundle", staff)).status).toBe(403);
    // Recover a revoked scanner on the same lane. A second device keeps the lane open.
    const replacement = (await (await call("organizer/staff", adminToken, create)).json()) as { id: string };
    const path = "staff/assignments/" + replacement.id;
    expect((await call(path + "/accept", staff, {})).status).toBe(200);
    const second = { deviceId: crypto.randomUUID() };
    expect((await call(path + "/retire", staff, second)).status).toBe(409);
    for (const device of [first, second]) {
      expect((await call(path + "/report", staff, { ...device, pending: 0, conflicts: [] })).status).toBe(
        200
      );
    }
    expect((await call(path + "/retire", staff, first)).status).toBe(409);
    expect((await call(review, adminToken, { revision: revision + 1 })).status).toBe(200);
    await handle.db
      .update(gateReports)
      .set({ lastSeen: new Date(0) })
      .where(eq(gateReports.assignmentId, replacement.id));
    expect((await call(path + "/retire", staff, first)).status).toBe(409);
    for (const device of [first, second]) {
      expect((await call(path + "/report", staff, { ...device, pending: 0, conflicts: [] })).status).toBe(
        200
      );
    }
    expect((await call(path + "/retire", staff, first)).status).toBe(200);
    expect((await call(path + "/report", staff, report)).status).toBe(403);
    expect((await call(gate + "bundle", staff)).status).toBe(200);
    for (let i = 0; i < 2; i++) expect((await call(path + "/retire", staff, second)).status).toBe(200);
    expect((await call(gate + "bundle", staff)).status).toBe(403);
    expect(
      await handle.db.select().from(ticketAuditEvents).where(eq(ticketAuditEvents.action, "SCANNER_RETIRED"))
    ).toHaveLength(3);
    const next = (await (await call("organizer/staff", adminToken, create)).json()) as { id: string };
    await handle.db
      .update(gateAssignments)
      .set({ expiresAt: new Date(0) })
      .where(eq(gateAssignments.id, next.id));
    expect((await call("staff/assignments/" + next.id + "/accept", staff, {})).status).toBe(409);
    expect((await call("organizer/staff", adminToken, create)).status).toBe(201);
    await expect(provisionOperator(handle.db, email, "ORGANIZER_ADMIN")).rejects.toThrow(
      /separate work address/
    );
  });

  it("delivers codes privately, allows one redemption and caps guesses", async () => {
    vi.stubEnv("NODE_ENV", "production");
    let last = "";
    const token = crypto.randomUUID();
    vi.stubEnv("OTP_DELIVERY_URL", "https://mail.example.invalid/otp");
    vi.stubEnv("OTP_DELIVERY_TOKEN", token);
    const relay = vi.fn(async (url: URL, init: RequestInit) => {
      expect(url.href).toBe("https://mail.example.invalid/otp");
      expect(init).toMatchObject({
        method: "POST",
        redirect: "error",
        headers: { authorization: "Bearer " + token, "content-type": "application/json" }
      });
      const message = JSON.parse(String(init.body));
      expect(message.email).toBe("office@example.invalid");
      expect(Date.parse(message.expiresAt)).toBeGreaterThan(Date.now());
      last = message.code;
      return new Response(null, { status: 202 });
    });
    vi.stubGlobal("fetch", relay);
    const { admin, services, call } = await setup(deliveryFromEnvironment());
    const challenge = (await (await call("auth/otp/request", undefined, { email: admin.email })).json()) as {
      challengeId: string;
    };
    expect(challenge).not.toHaveProperty("devPreviewCode");
    expect(relay).toHaveBeenCalledTimes(1);
    expect(last).toMatch(/^\d{6}$/);
    const redeem = () => services.auth.verifyOtp({ ...challenge, code: last });
    const results = await Promise.allSettled([redeem(), redeem()]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const next = await services.auth.requestOtp(admin.email);
    const wrong = last === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++)
      await expect(services.auth.verifyOtp({ ...next, code: wrong })).rejects.toThrow();
    await expect(services.auth.verifyOtp({ ...next, code: last })).rejects.toThrow();
  });

  it("keeps provider errors private, refuses redirects and requires HTTPS", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("OTP_DELIVERY_URL", "http://mail.example.invalid");
    vi.stubEnv("OTP_DELIVERY_TOKEN", "test-only");
    expect(deliveryFromEnvironment).toThrow(/HTTPS/);
    vi.stubEnv("OTP_DELIVERY_URL", "https://mail.example.invalid");
    const send = vi.fn(
      async (_url: URL, _request: RequestInit) => new Response("relay detail", { status: 502 })
    );
    vi.stubGlobal("fetch", send);
    const { admin, services } = await setup(deliveryFromEnvironment());
    await expect(services.auth.requestOtp(admin.email)).rejects.toThrow(
      "Sign-in code delivery is unavailable"
    );
    expect(send.mock.calls[0]?.[1]).toMatchObject({ method: "POST", redirect: "error" });
  });
});
