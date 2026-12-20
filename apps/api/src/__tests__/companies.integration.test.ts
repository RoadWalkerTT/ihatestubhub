import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { POLICY_PRESETS, parseSiteConfig } from "@ihatestubhub/core";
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

async function install(id: string) {
  const db = await createDatabase({ companyId: id });
  handles.push(db);
  const webhookSecret = crypto.randomUUID();
  const { app, services } = createApp({
    db: db.db,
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
  return { app, services, event, tier: tiers[0]!, fan, admin, buyer, staff, call, webhookSecret };
}

describe("company-scoped installations", () => {
  it("keeps sessions, orders, passes, gate data, audit and webhook processing in their own company", async () => {
    const a = await install("alpha");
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
