import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { TeamMember, TeamRole } from "@ihatestubhub/core";
import { createApp } from "../app.js";
import { createDatabase, type DatabaseHandle } from "../db/client.js";
import {
  authSessions,
  exchangeListings,
  orders,
  pendingSettlements,
  ticketAuditEvents
} from "../db/schema.js";
import { DefaultIdentityAdapter } from "../adapters/identity.js";
import { WebhookExternalIssuerAdapter } from "../adapters/external-issuer.js";
import { MockPaymentAdapter } from "../adapters/payment.js";
import { provisionOperator } from "../services/staff.service.js";

const handles: DatabaseHandle[] = [];
afterEach(async () => {
  await Promise.all(handles.splice(0).map((handle) => handle.close()));
});
const members = "organizer/members";
const finance = "organizer/finance";
const site = "organizer/site";
const staff = "organizer/staff";
const show = {
  slug: "company-show",
  name: "Company Show",
  city: "London",
  venueName: "Main Hall",
  startsAt: "2090-02-01T19:00:00Z",
  currency: "GBP",
  policyConfig: {},
  tiers: [{ name: "General", totalCapacity: 20, faceValueCents: 1200 }]
};

async function install(companyId = "harbor") {
  const handle = await createDatabase({ companyId });
  handles.push(handle);
  const db = handle.db;
  const { app, services } = createApp({
    db,
    identityAdapter: new DefaultIdentityAdapter(crypto.randomUUID()),
    paymentAdapter: new MockPaymentAdapter(),
    externalIssuerAdapter: new WebhookExternalIssuerAdapter(
      crypto.randomUUID(), "https://issuer.example.invalid/bridge"
    ),
    webhookSecret: crypto.randomUUID()
  });
  const login = async (id: string) => (await services.auth.mintSession(id)).sessionToken;
  const admin = await provisionOperator(db, "office@example.invalid", "ORGANIZER_ADMIN");
  const owner = await login(admin.id);
  const call = (path: string, token?: string, body?: unknown) =>
    app.request("/companies/" + companyId + "/api/" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  async function grant(role: TeamRole, email = role.replace("_", "-").toLowerCase() + "@example.invalid") {
    const response = await call(members, owner, { email, role });
    expect(response.status).toBe(201);
    const member = (await response.json()) as TeamMember;
    expect(member).toEqual({ id: expect.any(String), email: email.trim().toLowerCase(), role, revision: 0 });
    return { ...member, token: await login(member.id) };
  }
  const guest = () =>
    services.ticketing.registerIdentity({
      email: "guest@example.invalid",
      displayName: "Guest",
      phoneNumber: "+14155550017"
    });
  return { db, services, login, admin, owner, call, grant, guest };
}

describe("company delegation", () => {
  it("limits each role's API access, including direct requests outside its workspace", async () => {
    const { db, call, grant, owner, login, guest } = await install();
    const designer = await grant("SITE_DESIGNER");
    const manager = await grant("EVENT_MANAGER");
    const supervisor = await grant("GATE_SUPERVISOR");
    const accountant = await grant("FINANCE");
    const scanner = await provisionOperator(db, "scan@example.invalid", "GATE_STAFF");
    const customer = await login((await guest()).id);
    const worker = await login(scanner.id);
    for (const path of [members, finance, site, staff]) expect((await call(path)).status).toBe(401);
    for (const token of [
      designer.token,
      manager.token,
      supervisor.token,
      accountant.token,
      customer,
      worker
    ]) {
      for (const [path, allowed] of [
        [site, designer.token],
        [finance, accountant.token],
        [staff, supervisor.token],
        [members, owner]
      ]) {
        expect((await call(path!, token)).status).toBe(token === allowed ? 200 : 403);
      }
      for (const path of [
        members,
        members + "/" + designer.id,
        "admin/jobs/release-settlements",
        "admin/jobs/expire-offers",
        "events/any/lottery/draw"
      ]) {
        expect((await call(path, token, {})).status, path).toBe(403);
      }
      if (token !== worker) {
        expect((await call("events/any/gate/checkin", token, {})).status).toBe(403);
        expect((await call("staff/assignments", token)).status).toBe(403);
        expect((await call("events/any/gate/bundle", token)).status).toBe(403);
      }
      expect((await call("events/any/telemetry", token)).status).toBe(403);
      if (token !== manager.token) expect((await call("events", token, show)).status).toBe(403);
      if (token !== supervisor.token)
        for (const path of [staff, staff + "/any/revoke", "organizer/reports/any/review"])
          expect((await call(path, token, {})).status, path).toBe(403);
      if (token !== designer.token) expect((await call("organizer/images", token, {})).status).toBe(403);
      for (const action of ["publish", "rollback"])
        expect((await call(site, token, { action, revision: 0 })).status).toBe(403);
    }
    const media = await call("organizer/images", designer.token, {
      data: Buffer.from("89504e470d0a1a0a00000000", "hex").toString("base64")
    });
    expect(media.status).toBe(201);
    const { path } = await media.json();
    expect((await call(path.slice("/api-proxy/api/".length), manager.token)).status).toBe(403);
    expect(
      (
        await call(site, designer.token, {
          action: "save",
          revision: 0,
          config: { site: { title: "New title", logo: path } }
        })
      ).status
    ).toBe(200);
    expect((await call(site, owner, { action: "publish", revision: 1 })).status).toBe(200);
    expect((await call(path.slice("/api-proxy/api/".length))).status).toBe(200);

    const integration = {
      ...show,
      slug: "partner",
      externalIssuerWebhookUrl: "https://issuer.example.invalid/bridge"
    };
    expect((await call("events", manager.token, integration)).status).toBe(403);
    expect((await call("events", owner, integration)).status).toBe(201);
    expect(await (await call("events")).text()).not.toContain(integration.externalIssuerWebhookUrl);
    const created = await call("events", manager.token, show);
    expect(created.status).toBe(201);
    const { event } = await created.json();
    const [record] = await db.select().from(ticketAuditEvents).where(eq(ticketAuditEvents.eventId, event.id));
    expect(record?.actorIdentityId).toBe(manager.id);
    const invite = await call(staff, supervisor.token, {
      eventId: event.id,
      gateId: "NORTH",
      email: scanner.email
    });
    expect(invite.status).toBe(201);
    const { id } = await invite.json();
    const assignment = "staff/assignments/" + id;
    expect((await call(assignment + "/accept", worker, {})).status).toBe(200);
    expect(
      (
        await call(assignment + "/report", worker, {
          deviceId: crypto.randomUUID(),
          pending: 0,
          conflicts: [{ ticketId: "reference", scannedAtUnixSec: 100, reason: "DUPLICATE_SCAN" }]
        })
      ).status
    ).toBe(200);
    const {
      reports: [report]
    } = await (await call(staff, supervisor.token)).json();
    expect(
      (
        await call("organizer/reports/" + report.id + "/review", supervisor.token, {
          revision: report.revision
        })
      ).status
    ).toBe(200);
    expect((await call(staff + "/" + id + "/revoke", supervisor.token, {})).status).toBe(200);
  }, 15000);

  it("keeps dedicated addresses and permissions local to their company", async () => {
    const a = await install();
    const b = await install("orchard");
    for (const actor of [
      a.admin,
      await a.guest(),
      await provisionOperator(a.db, "gate@example.invalid", "GATE_STAFF")
    ]) {
      expect(
        (await a.call(members, a.owner, { email: actor.email.toUpperCase(), role: "FINANCE" })).status
      ).toBe(409);
      expect((await a.call(members + "/" + actor.id, a.owner, { role: "FINANCE", revision: 0 })).status).toBe(
        409
      );
    }
    const email = "desk@example.invalid";
    for (const role of ["ORGANIZER_ADMIN", "GATE_STAFF", "FAN", "INACTIVE"])
      expect((await a.call(members, a.owner, { email, role })).status).toBe(400);
    expect((await a.call(members, a.owner, { email, role: "FINANCE", isBanned: false })).status).toBe(400);
    const first = await a.grant("SITE_DESIGNER", email.toUpperCase());
    const second = await b.grant("FINANCE", email);
    expect((await a.call(members, a.owner, { email, role: "FINANCE" })).status).toBe(409);
    expect(
      (await a.call(members + "/" + first.id, a.owner, { role: "ORGANIZER_ADMIN", revision: 0 })).status
    ).toBe(400);
    expect((await b.call(members + "/" + first.id, b.owner, { role: "INACTIVE", revision: 0 })).status).toBe(
      409
    );
    expect((await b.call(site, first.token)).status).toBe(401);
    expect((await a.call(finance, second.token)).status).toBe(401);
    expect((await a.call(members + "/" + first.id, a.owner, { role: "INACTIVE", revision: 0 })).status).toBe(
      200
    );
    expect((await b.call(finance, second.token)).status).toBe(200);
    expect(await (await b.call(members, b.owner)).json()).toEqual({
      members: [{ id: second.id, email, role: "FINANCE", revision: 0 }]
    });
  }, 15000);

  it("invalidates sessions, passkeys and codes on each change and rejects conflicting edits", async () => {
    const {
      grant,
      owner,
      db,
      services: { auth },
      call,
      admin
    } = await install();
    const { id, email, token } = await grant("FINANCE");
    const update = (role: string, revision: number) => call(members + "/" + id, owner, { role, revision });
    const otp = await auth.requestOtp(email);
    const other = await auth.mintSession(id);
    const publicKeyHex = "ab".repeat(32);
    await auth.registerPasskey({ identityId: id, publicKeyHex });
    await auth.requestPasskeyChallenge(email);
    const edits = await Promise.all([update("SITE_DESIGNER", 0), update("EVENT_MANAGER", 0)]);
    expect(edits.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await call(finance, token)).status).toBe(401);
    expect(await auth.resolveSession(other.sessionToken)).toBeNull();
    // Simulate an old session inserted just after the revocation transaction.
    await db.update(authSessions).set({ revokedAt: null }).where(eq(authSessions.id, other.sessionId));
    expect(await auth.resolveSession(other.sessionToken)).toBeNull();
    await expect(
      auth.verifyOtp({ challengeId: otp.challengeId, code: otp.devPreviewCode! })
    ).rejects.toThrow();
    await expect(auth.mintSession(id, new Date(), 0)).rejects.toThrow(/Access changed/);
    await expect(auth.registerPasskey({ identityId: id, publicKeyHex, accessRevision: 0 })).rejects.toThrow();
    await expect(auth.requestPasskeyChallenge(email)).rejects.toThrow();
    const fresh = await auth.requestOtp(email);
    const session = await auth.verifyOtp({ challengeId: fresh.challengeId, code: fresh.devPreviewCode! });
    expect((await call("auth/me", session.sessionToken)).status).toBe(200);
    expect((await update("INACTIVE", 1)).status).toBe(200);
    expect((await call("auth/me", session.sessionToken)).status).toBe(401);
    await expect(auth.mintSession(id)).rejects.toThrow();
    await expect(auth.requestOtp(email)).rejects.toThrow();
    expect((await update("FINANCE", 2)).status).toBe(200);
    expect((await call(finance, token)).status).toBe(401);
    expect((await call(finance, (await auth.mintSession(id)).sessionToken)).status).toBe(200);
    const logs = await db
      .select()
      .from(ticketAuditEvents)
      .where(eq(ticketAuditEvents.eventId, "COMPANY_ACCESS"));
    expect(logs).toHaveLength(4);
    expect(logs.every((r) => r.actorIdentityId === admin.id && r.metadata.memberId === id)).toBe(true);
    expect(logs.map((r) => r.metadata.revision).sort()).toEqual([0, 1, 2, 3]);
    expect(logs.map((r) => r.action)).toContain("TEAM_ACCESS_REMOVED");
    expect(JSON.stringify(logs)).not.toContain(email);
  });

  it("counts paid orders and each settlement once per event, with no buyer or payment details", async () => {
    const { call, owner, services, grant, guest, db } = await install();
    const { token } = await grant("FINANCE");
    const fan = await guest();
    const { event, tiers } = await (await call("events", owner, show)).json();
    const { event: empty } = await (
      await call("events", owner, {
        ...show,
        slug: "second",
        name: "Another Event",
        currency: "JPY",
        startsAt: "2090-03-01T19:00:00Z"
      })
    ).json();
    const purchase = () =>
      services.ticketing.issuePrimaryOrder({
        eventId: event.id,
        tierId: tiers[0].id,
        identityId: fan.id,
        quantity: 1
      });
    const first = await purchase();
    const second = await purchase();
    const unpaid = await purchase();
    await db.update(orders).set({ status: "FAILED" }).where(eq(orders.id, unpaid.order.id));
    for (const [index, sale] of [first, second, unpaid].entries()) {
      const listingId = crypto.randomUUID();
      await db.insert(exchangeListings).values({
        id: listingId,
        eventId: event.id,
        tierId: tiers[0].id,
        ticketId: sale.tickets[0]!.id,
        sellerIdentityId: fan.id,
        listedPriceCents: 1200
      });
      await db.insert(pendingSettlements).values({
        id: crypto.randomUUID(),
        listingId,
        eventId: event.id,
        sellerIdentityId: fan.id,
        buyerOrderId: sale.order.id,
        originalPaymentIntentId: sale.order.paymentIntentId,
        settlementRoute: "REFUND",
        currency: "GBP",
        amountCents: 600 + index,
        status: ["HELD", "FROZEN_DISPUTE", "RELEASED"][index],
        releaseAt: new Date()
      });
    }
    for (const session of [token, owner]) {
      expect(await (await call(finance, session)).json()).toEqual({
        events: [
          {
            id: event.id,
            name: event.name,
            currency: "GBP",
            paidOrders: 2,
            charged: first.order.totalChargedCents + second.order.totalChargedCents,
            held: 600,
            disputed: 601
          },
          { id: empty.id, name: empty.name, currency: "JPY", paidOrders: 0, charged: 0, held: 0, disputed: 0 }
        ]
      });
    }
  });
});
