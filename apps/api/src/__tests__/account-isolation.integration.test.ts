import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POLICY_PRESETS } from "@ihatestubhub/core";
import { createApp } from "../app.js";
import { DefaultIdentityAdapter } from "../adapters/identity.js";
import { MockPaymentAdapter } from "../adapters/payment.js";
import { createDatabase, type DatabaseHandle } from "../db/client.js";
import { DEMO_PERSONAS } from "../seed.js";
import { ticketTransfers, waitlistEntries } from "../db/schema.js";

let handle: DatabaseHandle;
afterEach(async () => {
  vi.unstubAllEnvs();
  await handle?.close();
});

type Headers = Record<string, string>;

async function setup(demo = false) {
  handle = await createDatabase({ sandbox: demo });
  const paymentAdapter = new MockPaymentAdapter();
  const { app, services } = createApp({
    db: handle.db, paymentAdapter, demoSandboxMode: demo,
    identityAdapter: new DefaultIdentityAdapter(randomUUID()), webhookSecret: randomUUID()
  });
  const { auth, ticketing } = services;
  const register = (n: number, email = "fan" + n + "@arena.example") => ticketing.registerIdentity({
    email, phoneNumber: "+1212555010" + n, displayName: "Fan " + n,
    role: n === 3 ? "ORGANIZER_ADMIN" : "FAN"
  });
  const owner = await register(1);
  const buyer = await register(2);
  const admin = await register(3);
  const { event, tiers } = await ticketing.createEvent({
    slug: "test-show", name: "Test Show", city: "New York", venueName: "Arena",
    startsAt: new Date(Date.now() + 72 * 3600_000), policyConfig: POLICY_PRESETS.US_TRANSFER_COMPLIANT,
    tiers: [{ name: "Floor", faceValueCents: 6000, totalCapacity: 10 }]
  });
  const session = async (id: string) => ({ authorization: "Bearer " + (await auth.mintSession(id)).sessionToken });
  const post = (path: string, headers: Headers, body = {}) => app.request("/api/" + path, {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body)
  });
  const get = (path: string, headers?: Headers) => app.request("/api/" + path, { headers });
  return {
    ...services, owner, buyer, admin, session, post, get, register, paymentAdapter,
    tier: { eventId: event.id, tierId: tiers[0]!.id }, path: "events/" + event.id
  };
}

describe("HTTP account isolation", () => {
  it("consumes each code once, rotates the browser session and rejects stale tabs and logout", async () => {
    const { owner, buyer, post, get, auth, session } = await setup(true);
    const verify = async (email: string, headers: Headers = {}) => {
      const { challengeId, devPreviewCode } = await auth.requestOtp(email);
      return post("auth/otp/verify", { "x-session-mode": "cookie", ...headers }, { challengeId, code: devPreviewCode });
    };
    const cookie = (res: Response) => ({ cookie: res.headers.get("set-cookie")!.split(";")[0]! });
    const first = await verify(owner.email);
    expect(first.headers.get("set-cookie")?.includes("HttpOnly")).toBe(true);
    expect(Object.keys(await first.json())).not.toContain("sessionToken");
    const a = cookie(first);
    expect(await (await get("auth/session", a)).json()).toMatchObject({ identity: { id: owner.id } });
    const { challengeId, devPreviewCode } = await auth.requestOtp(buyer.email);
    const switchAccount = () => post("auth/otp/verify", { ...a, "x-expected-identity-id": owner.id },
      { challengeId, code: devPreviewCode });
    const concurrent = await Promise.all([switchAccount(), switchAccount()]);
    expect(concurrent.filter(res => res.ok)).toHaveLength(1);
    const b = cookie(concurrent.find(res => res.ok)!);
    expect((await get("wallet", a)).status).toBe(401);
    expect(await (await get("auth/session", b)).json()).toMatchObject({ identity: { id: buyer.id } });
    const stale = { ...b, "x-expected-identity-id": owner.id };
    expect((await get("wallet", stale)).status).toBe(401);
    expect((await post("privacy/gdpr-erase", stale)).status).toBe(401);
    expect((await verify(owner.email, stale)).status).toBe(401);
    expect((await post("auth/logout", stale)).status).toBe(401);
    expect((await get("wallet", { ...b, ...await session(owner.id) })).status).toBe(401);
    expect((await get("wallet", b)).status).toBe(200);
    expect((await post("auth/logout", b)).status).toBe(200);
    expect(await (await get("auth/session", b)).json()).toEqual({ identity: null });
    expect((await get("wallet", b)).status).toBe(401);

    const next = cookie(await verify(owner.email));
    expect(await (await get("auth/session", next)).json()).toMatchObject({ identity: { id: owner.id } });
    expect((await get("wallet", b)).status).toBe(401);
    const expired = await auth.mintSession(owner.id);
    expect(await auth.resolveSession(expired.sessionToken, expired.expiresAt)).toBeNull();

    const once = await auth.requestOtp(owner.email);
    const use = () => auth.verifyOtp({ challengeId: once.challengeId, code: once.devPreviewCode! });
    expect((await Promise.allSettled([use(), use()])).filter(r => r.status === "fulfilled")).toHaveLength(1);
  });

  it("previews staff login and lists only canned personas in isolated demo storage", async () => {
    const { get, ticketing, auth } = await setup(true);
    await ticketing.registerIdentity({
      email: DEMO_PERSONAS.gate, phoneNumber: "+12125550104", displayName: "Gate", role: "GATE_STAFF"
    });
    const { identities } = await (await get("identities")).json();
    expect(identities).toHaveLength(1);
    expect(identities[0].email).toBe(DEMO_PERSONAS.gate);
    expect(identities[0]).not.toHaveProperty("storeCreditCents");
    expect((await auth.requestOtp(DEMO_PERSONAS.gate)).devPreviewCode !== undefined).toBe(true);
    const { services } = createApp({
      db: handle.db, paymentAdapter: new MockPaymentAdapter(),
      identityAdapter: new DefaultIdentityAdapter(randomUUID()), demoSandboxMode: false
    });
    expect((await services.auth.requestOtp(DEMO_PERSONAS.gate)).devPreviewCode === undefined).toBe(true);
  });

  it("blocks unassigned fans from venue data even in the disposable demo", async () => {
    const { get, post, path, owner, admin, session } = await setup(true);
    const fan = await session(owner.id);
    const organizer = await session(admin.id);
    for (const route of ["/gate/bundle", "/telemetry"]) {
      expect((await get(path + route, fan)).status).toBe(403);
      expect((await get(path + route, organizer)).status).toBe(200);
    }
    const scan = { gateId: "EAST", token: "FP1.invalid.token", scannedAtUnixSec: 1 };
    expect((await post(path + "/gate/checkin", fan, scan)).status).toBe(403);
    expect((await post(path + "/gate/sync-batch", fan, { scans: [scan] })).status).toBe(403);
    expect((await post("admin/jobs/release-settlements", fan)).status).toBe(403);
  });

  it("reports an ambiguous payment without exposing provider errors or issuing the ticket", async () => {
    const { ticketing, paymentAdapter, tier, post, get, owner, session } = await setup(true);
    const entry = await ticketing.enterLottery({ ...tier, identityId: owner.id, requestedQuantity: 1 });
    await ticketing.runLotteryDraw({ eventId: tier.eventId, publicBeacon: "test-beacon" });
    vi.spyOn(paymentAdapter, "createPrimaryCharge").mockRejectedValueOnce(new Error("provider detail"));
    const headers = await session(owner.id);
    const response = await post("lottery/" + entry.id + "/claim", headers);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "Payment not confirmed. Check payment status before retrying." });
    expect(await (await get("wallet", headers)).json()).toMatchObject({ tickets: [], entries: [{ status: "WON" }] });
  });

  it("isolates tickets, lottery claims and transfers even from other privileged accounts", async () => {
    const { owner, buyer, admin, session, get, post, ticketing, tier, path, paymentAdapter } = await setup();
    const a = await session(owner.id), b = await session(buyer.id), staff = await session(admin.id);
    for (const endpoint of ["tickets", path + "/lottery", path + "/transfers", path + "/exchange",
      path + "/telemetry", path + "/gate/bundle"]) {
      expect((await get(endpoint)).status).toBe(401);
    }
    expect((await get(path + "/telemetry", a)).status).toBe(403);
    expect(await (await get("identities")).json()).toEqual({ identities: [] });
    expect(await (await post("auth/otp/request", {}, { email: owner.email })).json()).not.toHaveProperty("devPreviewCode");
    const entry = await ticketing.enterLottery({ ...tier, identityId: owner.id, requestedQuantity: 1 });
    const draw = await post(path + "/lottery/draw", staff, { publicBeacon: "test-beacon" });
    expect(draw.ok).toBe(true);
    expect(await draw.text()).not.toContain(owner.id);
    expect(await (await get(path + "/lottery", b)).json()).toEqual({ entries: [] });
    expect(await (await get(path + "/lottery", a)).json()).toMatchObject({ entries: [{ id: entry.id }] });
    const claim = "lottery/" + entry.id + "/claim";
    expect((await post(claim, staff, { identityId: owner.id })).ok).toBe(false);
    expect(paymentAdapter.charges.size).toBe(0);
    const paid = await (await post(claim, a)).json();
    expect(paid.order).not.toHaveProperty("paymentIntentId");
    const ticketId = paid.tickets[0].id;
    expect((await get("tickets?ownerIdentityId=" + owner.id, b)).status).toBe(403);
    expect(await (await get("tickets", b)).json()).toEqual({ tickets: [] });
    expect(await (await get("tickets?eventId=" + tier.eventId, a)).json()).toMatchObject({ tickets: [{ id: ticketId }] });
    const transfer = await (await post("transfers", a, { ticketId, toEmail: buyer.email })).json();
    const cancel = "transfers/" + transfer.transfer.id + "/cancel";
    const outgoing = (await (await get("wallet", a)).json()).outgoingTransfers;
    expect(outgoing).toEqual([{ id: transfer.transfer.id, ticketId }]);
    for (const headers of [b, staff]) {
      expect((await (await get("wallet", headers)).json()).outgoingTransfers).toEqual([]);
      expect((await post(cancel, headers, { fromIdentityId: owner.id })).ok).toBe(false);
    }
    const list = path + "/transfers";
    expect(await (await get(list, staff)).json()).toEqual({ transfers: [] });
    for (const headers of [a, b]) {
      const { transfers } = await (await get(list, headers)).json();
      expect(transfers).toMatchObject([{ id: transfer.transfer.id }]);
      expect(transfers[0]).not.toHaveProperty("toEmail");
    }
    const accept = "transfers/" + transfer.transfer.id + "/accept";
    expect((await post(accept, staff, { recipientIdentityId: buyer.id })).ok).toBe(false);
    const accepted = await (await post(accept, b)).json();
    expect(accepted.newTicket.ownerIdentityId).toBe(buyer.id);
    expect(accepted.newTicket.orderId).toBeNull();
    expect((await post(cancel, a)).ok).toBe(false);
    expect((await (await get("wallet", a)).json()).outgoingTransfers).toEqual([]);
    const wallet = await get("wallet", b);
    expect(wallet.headers.get("cache-control")).toContain("no-store");
    expect(await wallet.json()).toMatchObject({ transfers: [], tickets: [{ orderId: null }] });
  });

  it("keeps waitlist setup and match details out of the other party's responses", async () => {
    const { owner, buyer, session, get, post, ticketing, tier, path } = await setup();
    const a = await session(owner.id), b = await session(buyer.id);
    const { tickets } = await ticketing.issuePrimaryOrder({ ...tier, identityId: owner.id, quantity: 1 });
    const waiting = await (await post(path + "/waitlist", b,
      { tierId: tier.tierId, identityId: owner.id, autoBuy: false })).json();
    expect(waiting.waitlistEntry.identityId).toBe(buyer.id);
    expect(waiting.waitlistEntry).not.toHaveProperty("autoBuySetupIntentId");
    const sale = await (await post("exchange/listings", a, { ticketId: tickets[0]!.id })).json();
    expect(sale.matchOutcome).toEqual({ matched: true, mode: "MANUAL_OFFER_LOCKED" });
    expect(sale.listing).not.toHaveProperty("lockedByWaitlistId");
    expect(await (await get(path + "/exchange", a)).json()).toMatchObject({ waitlist: [], listings: [{ id: sale.listing.id }] });
    expect(await (await get(path + "/exchange", b)).json()).toMatchObject({ listings: [], waitlist: [{ status: "OFFERED" }] });
    expect((await post("waitlist/" + waiting.waitlistEntry.id + "/claim", a)).ok).toBe(false);
    expect((await post("privacy/gdpr-erase", b)).ok).toBe(false);
    const { outcome } = await (await post("waitlist/" + waiting.waitlistEntry.id + "/claim", b)).json();
    expect(outcome.matched).toBe(true);
    expect(outcome).not.toHaveProperty("revokedTicketId");
    expect(outcome).not.toHaveProperty("settlementRefId");
  });

  it("clears transfer addresses and queued auto-buys before an erased email can be reused", async () => {
    const { session, owner, buyer, tier, exchange, ticketing, post, get, register } = await setup();
    const { tickets } = await ticketing.issuePrimaryOrder({ ...tier, identityId: owner.id, quantity: 1 });
    const transfer = await exchange.initiateControlledTransfer({
      ticketId: tickets[0]!.id, fromIdentityId: owner.id, toEmail: buyer.email
    });
    await exchange.joinWaitlist({ ...tier, identityId: buyer.id, autoBuy: true });
    const b = await session(buyer.id);
    expect((await post("privacy/gdpr-erase", b, { identityId: owner.id })).status).toBe(200);
    expect((await get("wallet", b)).status).toBe(401);
    expect((await handle.db.select().from(ticketTransfers))[0]!.toEmail).not.toBe(buyer.email);
    expect(await handle.db.select().from(waitlistEntries)).toMatchObject([{ status: "CANCELLED", autoBuySetupIntentId: null }]);
    const next = await session((await register(4, buyer.email)).id);
    expect(await (await get("wallet", next)).json()).toMatchObject({ transfers: [], tickets: [], offers: [] });
    expect((await post("transfers/" + transfer.id + "/accept", next)).ok).toBe(false);
    expect(await (await get("tickets", await session(owner.id))).json()).toMatchObject({ tickets: [{ status: "ACTIVE" }] });
  });

  it("blocks cross-origin requests, masks database errors and refuses mock payments in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { owner, tier, session, post, get, ticketing, path } = await setup();
    const a = await session(owner.id);
    await ticketing.registerIdentity({
      email: DEMO_PERSONAS.organizer, phoneNumber: "+12125550108", displayName: "Staff", role: "ORGANIZER_ADMIN"
    });
    const otp = await post("auth/otp/request", {}, { email: DEMO_PERSONAS.organizer });
    expect(Object.keys(await otp.json())).not.toContain("devPreviewCode");
    expect(await (await get("identities")).json()).toEqual({ identities: [] });
    const denied = await get("wallet", { ...a, origin: "https://other.example" });
    expect(denied.status).toBe(403);
    expect(denied.headers.has("access-control-allow-origin")).toBe(false);
    expect((await post("auth/logout", { ...a, "sec-fetch-site": "cross-site" })).status).toBe(403);
    const duplicate = await post("identities", {}, {
      email: owner.email, displayName: "Sample", phoneNumber: "+12125550109"
    });
    expect(duplicate.status).toBe(400);
    expect(await duplicate.json()).toEqual({ error: "Request could not be completed." });
    const entry = await ticketing.enterLottery({ ...tier, identityId: owner.id, requestedQuantity: 1 });
    await ticketing.runLotteryDraw({ eventId: tier.eventId, publicBeacon: "test-beacon" });
    expect((await post("lottery/" + entry.id + "/claim", a)).status).toBe(400);
    expect((await post(path + "/waitlist", a, { tierId: tier.tierId, autoBuy: true })).status).toBe(400);
    expect(await (await get("wallet", a)).json()).toMatchObject({ tickets: [], entries: [{ status: "WON" }] });
  });
});
