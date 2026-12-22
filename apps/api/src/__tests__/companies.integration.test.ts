import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { POLICY_PRESETS, hostingMonth, parseSiteConfig, type HostingAccount } from "@ihatestubhub/core";
import { createApp } from "../app.js";
import { createDatabase, type DatabaseHandle } from "../db/client.js";
import { DefaultIdentityAdapter } from "../adapters/identity.js";
import { MockPaymentAdapter } from "../adapters/payment.js";
import { provisionOperator } from "../services/staff.service.js";
import { signStripeWebhookPayload } from "../services/webhook.service.js";

const handles: DatabaseHandle[] = [];
afterEach(async () => {
  await Promise.all(handles.splice(0).map((db) => db.close()));
});

async function hostingFixture(company: string, cleanup: (fn: () => Promise<void>) => void) {
  const dir = await mkdtemp(join(tmpdir(), "hosting-"));
  cleanup(() => rm(dir, { recursive: true, force: true }));
  const source = { file: join(dir, "account.json"), project: "fairfirst-" + "a".repeat(24) };
  const account: HostingAccount = { version: 1, project: source.project, company, changes: [], invoices: [] };
  const save = () => writeFile(source.file, JSON.stringify(account));
  await save();
  async function subscribe() {
    const now = Date.now();
    const period = hostingMonth(now);
    const plan = {
      code: "local",
      currency: "EUR" as const,
      monthlyEvents: 2,
      amountMinor: 1900,
      termsDays: 0
    };
    account.changes.push({ effective: period, recordedAt: now, plan });
    account.invoices.push({
      id: crypto.randomUUID(),
      period,
      plan,
      issuedAt: now,
      dueAt: now,
      resolution: null
    });
    await save();
  }
  return { source, account, subscribe, save };
}

const newEvent = (slug: string) => ({
  name: "Next show",
  slug,
  city: "London",
  venueName: "Hall",
  startsAt: new Date(Date.now() + 3600000).toISOString(),
  policyConfig: POLICY_PRESETS.STRICT_FACE_VALUE,
  tiers: [{ name: "General", faceValueCents: 0, totalCapacity: 10 }]
});

async function install(id: string, hosting?: { project: string; file: string }) {
  const db = await createDatabase({ companyId: id });
  handles.push(db);
  const webhookSecret = crypto.randomUUID();
  const { app, services } = createApp({
    db: db.db,
    hosting,
    identityAdapter: new DefaultIdentityAdapter(crypto.randomUUID()),
    paymentAdapter: new MockPaymentAdapter(),
    siteDefaults: parseSiteConfig(JSON.stringify({ site: { title: id } })),
    webhookSecret
  });
  const login = async (identity: string) => (await services.auth.mintSession(identity)).sessionToken;
  const admin = await login((await provisionOperator(db.db, "admin@example.invalid", "ORGANIZER_ADMIN")).id);
  const fan = await services.ticketing.registerIdentity({
    email: "guest@example.invalid",
    displayName: "Guest",
    phoneNumber: "+14155550017"
  });
  const buyer = await login(fan.id);
  const { event, tiers } = await services.ticketing.createEvent({
    name: id + " show",
    slug: "show",
    city: "London",
    venueName: "Hall",
    startsAt: new Date(Date.now() + 3600000),
    policyConfig: POLICY_PRESETS.STRICT_FACE_VALUE,
    tiers: [{ name: "General", faceValueCents: 1000, totalCapacity: 50 }]
  });
  const path = "/companies/" + id;
  const call = (suffix: string, token: string, body?: unknown) =>
    app.request(path + "/api/" + suffix, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  const staff = await login((await provisionOperator(db.db, "gate@example.invalid", "GATE_STAFF")).id);
  return { app, db: db.db, services, login, event, tier: tiers[0]!, fan, admin, buyer, staff, call, webhookSecret };
}

describe("company-scoped installations", () => {
  it("coalesces simultaneous public reads per company and retries a failed query", async () => {
    const a = await install("alpha");
    const b = await install("beta");
    const list = vi.spyOn(a.services.ticketing, "listEvents");
    list.mockRejectedValueOnce(new Error("Temporary outage"));
    expect((await a.call("events", a.buyer)).status).toBe(400);
    const burst = (site: typeof a) => Promise.all(Array.from({ length: 12 }, async () => {
      const result = await site.call("events", site.buyer);
      expect(await result.json()).toMatchObject({ events: [{ id: site.event.id }] });
    }));
    await Promise.all([burst(a), burst(b)]);
    expect(list).toHaveBeenCalledTimes(2);
    expect((await a.call("events", a.buyer)).status).toBe(200);
    expect(list).toHaveBeenCalledTimes(3);
  }, 15000);

  it("authenticates each lottery write against current session state in one statement", async () => {
    const { db, call, buyer, login, event, tier, fan, services } = await install("venue");
    const submit = (token: string) => call("events/" + event.id + "/lottery/entries", token, {
      tierId: tier.id, requestedQuantity: 1, identityId: "ignored"
    });
    const queries = vi.spyOn(db, "execute");
    const resolve = vi.spyOn(services.auth, "resolveSession");
    expect((await submit("unknown")).status).toBe(401);
    await services.auth.revokeSession(buyer);
    expect((await submit(buyer)).status).toBe(401);
    const stale = await login(fan.id);
    await db.execute(sql`UPDATE identities SET access_revision = access_revision + 1 WHERE id = ${fan.id}`);
    expect((await submit(stale)).status).toBe(401);
    const expired = await login(fan.id);
    await db.execute(sql`UPDATE auth_sessions SET expires_at = now() - interval '1 second' WHERE identity_id = ${fan.id}`);
    expect((await submit(expired)).status).toBe(401);
    const fresh = await login(fan.id);
    await db.execute(sql`UPDATE identities SET is_banned = true WHERE id = ${fan.id}`);
    expect((await submit(fresh)).status).toBe(401);
    await db.execute(sql`UPDATE identities SET is_banned = false WHERE id = ${fan.id}`);
    expect(await services.ticketing.listLotteryEntries(event.id)).toHaveLength(0);
    queries.mockClear();
    const result = await submit(fresh);
    expect(result.status).toBe(201);
    expect(await result.json()).toMatchObject({ entry: { identityId: fan.id } });
    expect(queries).toHaveBeenCalledTimes(1);
    expect(resolve).not.toHaveBeenCalled();
  });

  it("checks eligibility and quota in the registration statement and admits a racing fan once", async () => {
    const { db, event, tier, fan, services } = await install("venue");
    const request = { eventId: event.id, tierId: tier.id, identityId: fan.id, requestedQuantity: 2 };
    const enter = (overrides = {}) => services.ticketing.enterLottery({ ...request, ...overrides });
    await expect(enter({ identityId: "missing" })).rejects.toThrow("Identity not found");
    await expect(enter({ tierId: "missing" })).rejects.toThrow("Ticket tier not found");
    for (const requestedQuantity of [0, 6, 2 ** 32]) {
      await expect(enter({ requestedQuantity })).rejects.toThrow("between 1 and 5");
    }
    await db.execute(sql`UPDATE identities SET is_banned = true WHERE id = ${fan.id}`);
    await expect(enter()).rejects.toThrow(/suspended/);
    await db.execute(sql`UPDATE identities SET is_banned = false, role = 'GATE_STAFF' WHERE id = ${fan.id}`);
    await expect(enter()).rejects.toThrow(/Event requires/);
    await db.execute(sql`UPDATE identities SET role = 'FAN', verification_expires_at = now() WHERE id = ${fan.id}`);
    await expect(enter()).rejects.toThrow(/identity has EMAIL_ONLY/);
    await db.execute(sql`UPDATE identities SET verification_level = 'GOV_ID_KYC', verification_expires_at = NULL
      WHERE id = ${fan.id}`);
    expect(await services.ticketing.listLotteryEntries(event.id)).toHaveLength(0);

    const queries = vi.spyOn(db, "execute");
    const attempts = await Promise.allSettled([enter(), enter()]);
    expect(queries).toHaveBeenCalledTimes(2);
    expect(attempts.filter(a => a.status === "fulfilled")).toHaveLength(1);
    const success = attempts.find(a => a.status === "fulfilled")!;
    expect(success.value).toMatchObject({ ...request, createdAt: expect.any(Date), status: "PENDING", allocatedQuantity: 0 });
    expect(attempts.find(a => a.status === "rejected")!.reason.message).toMatch(/already entered/);
    expect(await services.ticketing.listLotteryEntries(event.id)).toEqual([success.value]);
  });

  it("issues a batch atomically with its inventory and per-seat audits after an interrupted write", async () => {
    const { db, event, tier, fan, services } = await install("venue");
    const issue = (quantity: number) => services.ticketing.issuePrimaryOrder({
      eventId: event.id, tierId: tier.id, identityId: fan.id, quantity
    });
    await db.execute(sql`ALTER TABLE ticket_audit_events ADD CONSTRAINT fail_issue
      CHECK (action <> 'TICKET_ISSUED_PRIMARY')`);
    await expect(issue(2)).rejects.toThrow();
    expect((await db.execute(sql`SELECT 1 FROM orders`)).rows).toHaveLength(0);
    expect((await db.execute(sql`SELECT 1 FROM tickets`)).rows).toHaveLength(0);
    expect((await db.execute(sql`SELECT allocated_count FROM ticket_tiers`)).rows).toEqual([{ allocated_count: 0 }]);
    await db.execute(sql`ALTER TABLE ticket_audit_events DROP CONSTRAINT fail_issue`);
    const issued = [...(await issue(2)).tickets, ...(await issue(1)).tickets];
    expect(issued.map(t => t.seatLabel).sort()).toEqual(["GEN-R1-S1", "GEN-R1-S2", "GEN-R1-S3"]);
    expect((await db.execute(sql`SELECT allocated_count FROM ticket_tiers`)).rows).toEqual([{ allocated_count: 3 }]);
    const audit = await db.execute(sql`SELECT ticket_id FROM ticket_audit_events WHERE action = 'TICKET_ISSUED_PRIMARY'`);
    expect(audit.rows.map(a => a.ticket_id).sort()).toEqual(issued.map(t => t.id).sort());
  });

  it("rolls back a failed draw and accepts only one draw racing the last registration", async () => {
    const { db, event, tier, fan, services } = await install("venue");
    const second = await services.ticketing.registerIdentity({
      email: "second@example.invalid", displayName: "Guest", phoneNumber: "+14155550018"
    });
    const enter = (identityId: string) => services.ticketing.enterLottery({
      eventId: event.id, tierId: tier.id, identityId, requestedQuantity: 1
    });
    const draw = () => services.ticketing.runLotteryDraw({ eventId: event.id, publicBeacon: "beacon" });
    await enter(fan.id);
    // Fail the final write after allocation. No partial results may be visible on retry.
    await db.execute(sql`ALTER TABLE ticket_audit_events ADD CONSTRAINT fail_draw CHECK (action <> 'LOTTERY_DRAWN')`);
    await expect(draw()).rejects.toThrow();
    expect((await db.execute(sql`SELECT lottery_status FROM events`)).rows).toEqual([{ lottery_status: "OPEN" }]);
    expect((await db.execute(sql`SELECT allocated_count FROM ticket_tiers`)).rows).toEqual([{ allocated_count: 0 }]);
    expect((await db.execute(sql`SELECT status FROM lottery_entries`)).rows).toEqual([{ status: "PENDING" }]);
    await db.execute(sql`ALTER TABLE ticket_audit_events DROP CONSTRAINT fail_draw`);
    const [one, late, two] = await Promise.allSettled([draw(), enter(second.id), draw()]);
    expect([one.status, two.status].sort()).toEqual(["fulfilled", "rejected"]);
    if (late.status === "rejected") expect(late.reason.message).toMatch(/already closed/);
    const accepted = late.status === "fulfilled" ? 2 : 1;
    const rows = (await db.execute(sql`SELECT status FROM lottery_entries`)).rows;
    expect(rows).toHaveLength(accepted);
    expect(rows.every((row) => row.status === "WON")).toBe(true);
    expect((await db.execute(sql`SELECT allocated_count FROM ticket_tiers`)).rows).toEqual([{ allocated_count: accepted }]);
    expect((await db.execute(sql`SELECT 1 FROM ticket_audit_events WHERE action = 'LOTTERY_DRAWN'`)).rows).toHaveLength(1);
  }, 15000);

  it("scopes invoices and serializes the last available event slot across creators", async ({
    onTestFinished
  }) => {
    const { source, account, subscribe, save } = await hostingFixture("alpha", onTestFinished);
    const a = await install("alpha", source);
    await subscribe();
    async function delegate(role: "FINANCE" | "EVENT_MANAGER" | "SITE_DESIGNER" | "GATE_SUPERVISOR") {
      const member = await a.call("organizer/members", a.admin, {
        role,
        email: role.toLowerCase() + "@example.invalid"
      });
      return a.login(((await member.json()) as { id: string }).id);
    }
    const finance = await delegate("FINANCE");
    const manager = await delegate("EVENT_MANAGER");
    const designer = await delegate("SITE_DESIGNER");
    const supervisor = await delegate("GATE_SUPERVISOR");
    const path = "organizer/hosting";
    for (const token of [a.buyer, a.staff, manager, supervisor]) {
      expect((await a.call(path, token)).status).toBe(403);
      expect((await a.call("organizer/site", token)).status).toBe(403);
    }
    expect((await a.call(path, designer)).status).toBe(403);
    expect((await a.call("organizer/site", designer)).status).toBe(200);
    expect((await a.call("organizer/site", finance)).status).toBe(403);
    const response = await a.call(path, finance);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const detail = await response.json();
    expect(detail).toMatchObject({
      hosting: { eventsUsed: 1, status: "past_due", invoices: [{ amountMinor: 1900 }] }
    });
    expect(JSON.stringify(detail)).not.toContain(source.project);
    expect((await a.call(path, a.admin, { status: "paid" })).status).toBe(404);
    expect((await a.call("events", finance, newEvent("forbidden"))).status).toBe(403);
    account.invoices[0]!.resolution = { kind: "paid", at: Date.now() };
    await save();
    // A failed tier insert must not leave an event that consumes the last slot.
    const invalid = newEvent("bad-tier");
    invalid.tiers[0]!.totalCapacity = 2 ** 31;
    expect((await a.call("events", manager, invalid)).status).toBe(400);
    expect(await (await a.call(path, a.admin)).json()).toMatchObject({ hosting: { eventsUsed: 1 } });
    const result = await Promise.all([
      a.call("events", a.admin, newEvent("admin-show")),
      a.call("events", manager, newEvent("manager-show"))
    ]);
    expect(result.map((row) => row.status).sort()).toEqual([201, 409]);
    expect(await result.find((row) => row.status === 409)!.json()).toEqual({
      error: "Monthly hosting event limit reached."
    });
    expect(await (await a.call(path, a.admin)).json()).toMatchObject({
      hosting: { eventsUsed: 2, status: "active" }
    });
    // Last month's final millisecond is outside the allowance, even for a future show.
    const start = hostingMonth(Date.now()) + "-01T00:00:00Z";
    await a.db.execute(sql`update events set created_at = ${start}::timestamptz - interval '1 millisecond'
      where id = ${a.event.id}`);
    expect(await (await a.call(path, finance)).json()).toMatchObject({ hosting: { eventsUsed: 1 } });
    expect((await a.call("events", manager, newEvent("last-slot"))).status).toBe(201);
    const previous = new Date();
    previous.setUTCDate(1);
    previous.setUTCMonth(previous.getUTCMonth() - 1);
    const before = previous.getTime();
    account.changes[0]!.recordedAt = before;
    account.changes[0]!.effective = hostingMonth(before);
    account.invoices[0]!.period = hostingMonth(before);
    account.invoices[0]!.issuedAt = before;
    account.invoices[0]!.dueAt = before;
    account.changes.push({ effective: hostingMonth(Date.now()), recordedAt: before, plan: null });
    await save();
    expect(await (await a.call(path, finance)).json()).toMatchObject({ hosting: { status: "canceled" } });
    expect(await (await a.call("events", a.admin, newEvent("paused"))).json()).toMatchObject({
      error: "Hosting plan requires attention."
    });
    expect((await a.call("organizer/finance", finance)).status).toBe(200);
    for (const bad of [
      { ...account, company: "beta" },
      { ...account, project: "fairfirst-" + "b".repeat(24) },
      null
    ]) {
      await writeFile(source.file, JSON.stringify(bad));
      expect((await a.call(path, a.admin)).status).toBe(503);
      expect((await a.call("events", manager, newEvent("blocked"))).status).toBe(503);
      expect((await a.call("events", a.buyer)).status).toBe(200);
      expect((await a.call("organizer/finance", a.admin)).status).toBe(200);
    }
  }, 15000);

  it("keeps sessions, orders, passes, gate data, audit and webhook processing in their own company while overdue", async ({
    onTestFinished
  }) => {
    const hosting = await hostingFixture("alpha", onTestFinished);
    const a = await install("alpha", hosting.source);
    const b = await install("beta");
    expect((await a.app.request("/api/events")).status).toBe(404);
    expect((await a.app.request("/companies/beta/api/events")).status).toBe(404);
    expect((await a.app.request("/ready")).status).toBe(200);
    expect((await a.call("auth/me", a.admin)).status).toBe(200);
    for (const route of ["wallet", "organizer/site", "organizer/staff", "auth/me"]) {
      expect((await b.call(route, a.admin)).status).toBe(401);
    }
    expect(
      (await a.call("organizer/site", b.admin, { action: "save", revision: 0, config: {} })).status
    ).toBe(401);
    expect((await b.call("staff/assignments", a.staff)).status).toBe(401);
    expect((await b.call("wallet", a.buyer)).status).toBe(401);

    const order = await a.services.ticketing.issuePrimaryOrder({
      eventId: a.event.id,
      tierId: a.tier.id,
      identityId: a.fan.id,
      quantity: 1
    });
    await hosting.subscribe();
    expect((await a.call("events", a.admin, newEvent("paused"))).status).toBe(409);
    expect((await a.call("organizer/finance", a.admin)).status).toBe(200);
    expect(await (await b.call("organizer/hosting", b.admin)).json()).toEqual({ hosting: null });
    const ticketId = order.tickets[0]!.id;
    const pass = await a.services.gate.issueLiveFairPass({
      ticketId,
      ownerIdentityId: a.fan.id,
      bypassDelayForDemo: true
    });
    expect(await (await a.call("wallet", a.buyer)).json()).toMatchObject({ tickets: [{ id: ticketId }] });
    expect(await (await b.call("wallet", b.buyer)).json()).toMatchObject({ tickets: [] });
    expect((await b.call("tickets/" + ticketId + "/fairpass", b.buyer, {})).status).toBe(400);
    const gate = "events/" + a.event.id + "/gate/";
    expect((await b.call(gate + "bundle", b.admin)).status).toBe(400);
    expect((await b.call("events/" + a.event.id + "/telemetry", b.admin)).status).toBe(400);
    const scan = {
      gateId: "WEST",
      token: pass.token,
      scannedAtUnixSec: pass.payload.iat,
      scanId: crypto.randomUUID()
    };
    const wrong = "events/" + b.event.id + "/gate/";
    expect((await b.call(wrong + "checkin", b.admin, scan)).status).toBe(409);
    expect(await (await b.call(wrong + "sync-batch", b.admin, { scans: [scan] })).json()).toMatchObject({
      syncedCount: 0,
      rejectedCount: 1
    });
    expect((await a.call(gate + "checkin", a.admin, scan)).status).toBe(200);
    expect(await (await a.call(gate + "sync-batch", a.admin, { scans: [scan] })).json()).toMatchObject({
      conflictCount: 1
    });
    const offline = await a.services.ticketing.issuePrimaryOrder({
      eventId: a.event.id,
      tierId: a.tier.id,
      identityId: a.fan.id,
      quantity: 1
    });
    const offlinePass = await a.services.gate.issueLiveFairPass({
      ticketId: offline.tickets[0]!.id,
      ownerIdentityId: a.fan.id,
      bypassDelayForDemo: true
    });
    const scans = [
      {
        ...scan,
        token: offlinePass.token,
        scannedAtUnixSec: offlinePass.payload.iat,
        scanId: crypto.randomUUID()
      }
    ];
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await (await a.call(gate + "sync-batch", a.admin, { scans })).json()).toMatchObject({
        syncedCount: 1,
        conflictCount: 0
      });
    }
    expect(await (await b.call(wrong + "bundle", b.admin)).json()).toMatchObject({ checkedInTicketIds: [] });

    const invite = await a.call("organizer/staff", a.admin, {
      email: "gate@example.invalid",
      eventId: a.event.id,
      gateId: "WEST"
    });
    expect(invite.status).toBe(201);
    const { id } = (await invite.json()) as { id: string };
    const record = "staff/assignments/" + id;
    expect((await b.call(record + "/accept", b.staff, {})).status).toBe(409);
    expect((await a.call(record + "/accept", a.staff, {})).status).toBe(200);
    expect((await a.call(gate + "bundle", a.staff)).status).toBe(200);
    expect((await b.call(gate + "bundle", b.staff)).status).toBe(403);
    const report = { deviceId: crypto.randomUUID(), pending: 1, conflicts: [] };
    expect((await a.call(record + "/report", a.staff, report)).status).toBe(200);
    expect((await b.call(record + "/report", b.staff, report)).status).toBe(403);
    expect(await (await b.call("organizer/staff", b.admin)).json()).toEqual({ assignments: [], reports: [] });
    expect((await b.call("organizer/staff/" + id + "/revoke", b.admin, {})).status).toBe(404);

    // Unlike the public demo, private gate bundles require a current assignment.
    const device = { deviceId: report.deviceId };
    expect((await b.call(record + "/retire", b.staff, device)).status).toBe(403);
    expect((await a.call(record + "/retire", a.staff, device)).status).toBe(409);
    expect((await a.call(gate + "bundle", a.staff)).status).toBe(200);
    expect((await a.call(record + "/report", a.staff, { ...report, pending: 0 })).status).toBe(200);
    expect((await a.call(record + "/retire", a.staff, device)).status).toBe(200);
    expect((await a.call(gate + "bundle", a.staff)).status).toBe(403);
    expect((await a.call(record + "/report", a.staff, report)).status).toBe(403);
    expect(await (await b.call("organizer/staff", b.admin)).json()).toEqual({ assignments: [], reports: [] });

    const body = JSON.stringify({ id: "test-notification", type: "ignored", data: { object: {} } });
    const headers = { "stripe-signature": signStripeWebhookPayload(body, a.webhookSecret) };
    const webhook = { method: "POST", headers, body };
    expect((await a.app.request("/companies/alpha/webhooks/stripe", webhook)).status).toBe(200);
    expect((await b.app.request("/companies/beta/webhooks/stripe", webhook)).status).toBe(400);
  }, 15000);

  it("persists database ownership across restarts and rejects a missing or changed company ID", async () => {
    const pgliteDataDir = await mkdtemp(join(tmpdir(), "bound-ticketing-"));
    try {
      const open = (companyId?: string) => createDatabase({ pgliteDataDir, companyId });
      await (await open("alpha")).close();
      await expect(open("beta")).rejects.toThrow(/does not match/);
      await expect(open()).rejects.toThrow(/does not match/);
      await (await open("alpha")).close();
    } finally {
      await rm(pgliteDataDir, { recursive: true, force: true });
    }
  }, 15000);

  it("does not silently claim an existing standalone database during an upgrade", async () => {
    const pgliteDataDir = await mkdtemp(join(tmpdir(), "legacy-ticketing-"));
    try {
      const db = await createDatabase({ pgliteDataDir });
      await provisionOperator(db.db, "owner@example.invalid", "ORGANIZER_ADMIN");
      await db.db.execute(sql`DROP TABLE installation_scope`);
      await db.close();
      await expect(createDatabase({ pgliteDataDir, companyId: "beta" })).rejects.toThrow(/does not match/);
      await (await createDatabase({ pgliteDataDir })).close();
    } finally {
      await rm(pgliteDataDir, { recursive: true, force: true });
    }
  }, 15000);
});
