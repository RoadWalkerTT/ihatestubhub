import { afterEach, describe, expect, it } from "vitest";
import { ed25519 } from "@noble/curves/ed25519";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";
import { POLICY_PRESETS, type SupportedCurrency } from "@ihatestubhub/core";
import { createApp } from "../app.js";
import { WebhookExternalIssuerAdapter } from "../adapters/external-issuer.js";
import { DefaultIdentityAdapter } from "../adapters/identity.js";
import { MockPaymentAdapter } from "../adapters/payment.js";
import { createDatabase, type DatabaseHandle } from "../db/client.js";
import { seedDemoData } from "../seed.js";
import { signStripeWebhookPayload, WebhookService } from "../services/webhook.service.js";

describe("Phase 2 Production Hardening Suite (Auth/RBAC, Expiry Worker, Webhooks, Offline Gate Sync)", () => {
  const handles: DatabaseHandle[] = [];

  afterEach(async () => {
    while (handles.length > 0) {
      await handles.pop()!.close();
    }
  });

  async function setup(webhookSecret = "whsec_test_secret", defaultCurrency?: SupportedCurrency) {
    const dbHandle = await createDatabase();
    handles.push(dbHandle);
    const paymentAdapter = new MockPaymentAdapter();
    const identityAdapter = new DefaultIdentityAdapter("phase2-pepper");
    const { app, services } = createApp({
      db: dbHandle.db,
      paymentAdapter,
      identityAdapter,
      webhookSecret,
      defaultCurrency
    });
    return { app, services, paymentAdapter, webhookSecret, db: dbHandle.db };
  }

  it("checks both dependencies and keeps readiness failures private", async () => {
    const dbHandle = await createDatabase();
    handles.push(dbHandle);
    let available = true;
    const { app } = createApp({
      db: dbHandle.db,
      paymentAdapter: new MockPaymentAdapter(),
      identityAdapter: new DefaultIdentityAdapter("phase2-pepper"),
      pingCoordinator: async () => {
        if (!available) throw new Error("private connection details");
      }
    });
    expect((await app.request("/ready")).status).toBe(200);
    available = false;
    const failed = await app.request("/ready");
    expect(failed.status).toBe(503);
    expect(await failed.json()).toEqual({ status: "unavailable" });
    expect((await app.request("/health")).status).toBe(200);
    available = true;
    await handles.pop()!.close();
    expect((await app.request("/ready")).status).toBe(503);
  });

  async function loginViaOtp(
    app: ReturnType<typeof createApp>["app"],
    email: string
  ): Promise<string> {
    const reqRes = await app.request("/api/auth/otp/request", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email })
    });
    expect(reqRes.status).toBe(201);
    const { challengeId, devPreviewCode } = (await reqRes.json()) as {
      challengeId: string;
      devPreviewCode: string;
    };

    const verRes = await app.request("/api/auth/otp/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ challengeId, code: devPreviewCode })
    });
    expect(verRes.status).toBe(200);
    const { sessionToken } = (await verRes.json()) as { sessionToken: string };
    return sessionToken;
  }

  it("uses the site currency only when the organizer omits the event currency", async () => {
    const { app, services } = await setup(undefined, "EUR");
    const email = "box-office@example.invalid";
    await services.ticketing.registerIdentity({
      email, displayName: "Box Office", phoneNumber: "+14155550112", role: "ORGANIZER_ADMIN"
    });
    const token = await loginViaOtp(app, email);
    for (const currency of [undefined, "JPY"]) {
      const response = await app.request("/api/events", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({
          slug: `show-${currency ?? "default"}`, name: "Show", venueName: "The Hall", city: "Paris",
          startsAt: new Date(Date.now() + 86400000).toISOString(), currency,
          policyConfig: POLICY_PRESETS.EU_FRANCE_STRICT,
          tiers: [{ name: "Floor", totalCapacity: 5, faceValueCents: 1500 }]
        })
      });
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({ event: { currency: currency ?? "EUR" } });
    }
  });

  it("enforces OTP/Passkey sessions and strict RBAC across FAN, GATE_STAFF, and ORGANIZER_ADMIN", async () => {
    const { app, services } = await setup();
    await seedDemoData({ ticketing: services.ticketing, exchange: services.exchange });

    const eventsRes = await app.request("/api/events");
    const { events } = (await eventsRes.json()) as { events: Array<{ id: string; slug: string }> };
    const taipei = events.find((e) => e.slug === "taipei-dome-fair-concert-2026")!;
    expect(taipei).toMatchObject({ lotteryEntryCount: 0 });
    expect(events.find(e => e.slug === "banana-ball-savannah-2026")).toMatchObject({ lotteryEntryCount: 4 });

    // 1. Unauthenticated request blocked with 401
    const unauthRes = await app.request(`/api/events/${taipei.id}/lottery/draw`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ publicBeacon: "beacon-1" })
    });
    expect(unauthRes.status).toBe(401);

    // 2. FAN signs in via OTP -> blocked from admin draw (403) and gate check-in (403)
    const fanToken = await loginViaOtp(app, "alice.chen@fans.example");
    const fanDrawRes = await app.request(`/api/events/${taipei.id}/lottery/draw`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${fanToken}`
      },
      body: JSON.stringify({ publicBeacon: "beacon-1" })
    });
    expect(fanDrawRes.status).toBe(403);

    const fanGateRes = await app.request(`/api/events/${taipei.id}/gate/checkin`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${fanToken}`
      },
      body: JSON.stringify({ token: "FP1.invalid.token", gateId: "GATE-1" })
    });
    expect(fanGateRes.status).toBe(403);

    // 3. FAN registers a cryptographic Ed25519 Passkey and logs in via Passkey signature
    const pkPriv = ed25519.utils.randomPrivateKey();
    const pkPubHex = bytesToHex(ed25519.getPublicKey(pkPriv));

    const regRes = await app.request("/api/auth/passkey/register", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${fanToken}`
      },
      body: JSON.stringify({ publicKeyHex: pkPubHex })
    });
    expect(regRes.status).toBe(200);

    const pkChalRes = await app.request("/api/auth/passkey/challenge", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "alice.chen@fans.example" })
    });
    expect(pkChalRes.status).toBe(201);
    const { challengeId, challengeHex } = (await pkChalRes.json()) as {
      challengeId: string;
      challengeHex: string;
    };

    const sigHex = bytesToHex(ed25519.sign(hexToBytes(challengeHex), pkPriv));
    const pkVerRes = await app.request("/api/auth/passkey/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ challengeId, signatureHex: sigHex })
    });
    expect(pkVerRes.status).toBe(200);
    const pkSession = (await pkVerRes.json()) as { sessionToken: string };

    const meRes = await app.request("/api/auth/me", {
      headers: { authorization: `Bearer ${pkSession.sessionToken}` }
    });
    expect(meRes.status).toBe(200);

    // 4. ORGANIZER_ADMIN succeeds on lottery draw
    const adminToken = await loginViaOtp(app, "organizer@bananas.example");
    const adminDrawRes = await app.request(`/api/events/${taipei.id}/lottery/draw`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${adminToken}`
      },
      body: JSON.stringify({ publicBeacon: "drand-taipei-2026" })
    });
    expect(adminDrawRes.status).toBe(200);
  });

  it("recycles expired 15-min manual waitlist holds and auto-matches the next fan in FIFO queue", async () => {
    const { services } = await setup();

    const seller = await services.ticketing.registerIdentity({
      email: "seller-exp@example.invalid",
      displayName: "Seller",
      phoneNumber: "+14157770001"
    });
    const slowBuyer = await services.ticketing.registerIdentity({
      email: "slow@example.invalid",
      displayName: "Slow Manual Fan",
      phoneNumber: "+14157770002"
    });
    const fastBuyer = await services.ticketing.registerIdentity({
      email: "fast@example.invalid",
      displayName: "AutoBuy Fan #2",
      phoneNumber: "+14157770003"
    });

    const t0 = new Date("2026-12-20T12:00:00Z");
    const ev = await services.ticketing.createEvent({
      slug: "expiry-worker-test",
      name: "Expiry Worker Show",
      venueName: "Arena",
      city: "Savannah, GA",
      startsAt: new Date("2026-12-23T19:00:00Z"),
      policyConfig: POLICY_PRESETS.STRICT_FACE_VALUE,
      tiers: [{ name: "Floor", faceValueCents: 5000, totalCapacity: 5 }]
    });

    const primary = await services.ticketing.issuePrimaryOrder({
      eventId: ev.event.id,
      tierId: ev.tiers[0]!.id,
      identityId: seller.id,
      quantity: 1
    });

    // Fan #1 joins MANUAL waitlist; Fan #2 joins AUTO-BUY waitlist
    await services.exchange.joinWaitlist({
      eventId: ev.event.id,
      tierId: ev.tiers[0]!.id,
      identityId: slowBuyer.id,
      autoBuy: false,
      now: t0
    });
    await services.exchange.joinWaitlist({
      eventId: ev.event.id,
      tierId: ev.tiers[0]!.id,
      identityId: fastBuyer.id,
      autoBuy: true,
      now: t0
    });

    // Seller lists -> locked for slowBuyer (15 min TTL)
    const listed = await services.exchange.listTicketInPool({
      ticketId: primary.tickets[0]!.id,
      sellerIdentityId: seller.id,
      now: t0
    });
    expect(listed.matchOutcome.mode).toBe("MANUAL_OFFER_LOCKED");

    // 16 minutes later -> worker recycles stale hold and immediately auto-settles with fastBuyer!
    const t16m = new Date(t0.getTime() + 16 * 60 * 1000);
    const workerRes = await services.exchange.expireStaleOffers(t16m);
    expect(workerRes.expiredCount).toBe(1);
    expect(workerRes.rematchedCount).toBe(1);

    const fastTickets = await services.ticketing.listTickets({ ownerIdentityId: fastBuyer.id });
    expect(fastTickets).toHaveLength(1);
    expect(fastTickets[0]!.status).toBe("ACTIVE");
  });

  it("defers seller refunds until post-event, freezes settlement on Stripe dispute webhook with gate proof, and releases undisputed refunds", async () => {
    const { app, services, paymentAdapter, webhookSecret } = await setup();

    const seller = await services.ticketing.registerIdentity({
      email: "seller-def@example.invalid",
      displayName: "Deferred Seller",
      phoneNumber: "+14156660001"
    });
    const fraudBuyer = await services.ticketing.registerIdentity({
      email: "fraud@example.invalid",
      displayName: "Disputing Buyer",
      phoneNumber: "+14156660002"
    });
    const honestBuyer = await services.ticketing.registerIdentity({
      email: "honest@example.invalid",
      displayName: "Honest Buyer",
      phoneNumber: "+14156660003"
    });

    const startsAt = new Date(Date.now() + 2 * 3600_000); // 2h from now (within 4h reveal window)
    const ev = await services.ticketing.createEvent({
      slug: "deferred-refund-defense",
      name: "High-Risk Championship",
      venueName: "Stadium",
      city: "Savannah, GA",
      startsAt,
      policyConfig: {
        ...POLICY_PRESETS.STRICT_FACE_VALUE,
        delaySellerRefundUntilEventComplete: true
      },
      tiers: [{ name: "Club", faceValueCents: 8000, totalCapacity: 5 }]
    });

    const primary = await services.ticketing.issuePrimaryOrder({
      eventId: ev.event.id,
      tierId: ev.tiers[0]!.id,
      identityId: seller.id,
      quantity: 2
    });

    await services.exchange.joinWaitlist({
      eventId: ev.event.id,
      tierId: ev.tiers[0]!.id,
      identityId: fraudBuyer.id,
      autoBuy: true
    });
    await services.exchange.joinWaitlist({
      eventId: ev.event.id,
      tierId: ev.tiers[0]!.id,
      identityId: honestBuyer.id,
      autoBuy: true
    });

    // Both tickets resell -> settlements DEFERRED (0 immediate refunds)
    const sale1 = await services.exchange.listTicketInPool({
      ticketId: primary.tickets[0]!.id,
      sellerIdentityId: seller.id
    });
    const sale2 = await services.exchange.listTicketInPool({
      ticketId: primary.tickets[1]!.id,
      sellerIdentityId: seller.id
    });
    expect(paymentAdapter.refunds).toHaveLength(0);

    // fraudBuyer enters stadium -> generates signed GateCheckInReceipt
    const pass = await services.gate.issueLiveFairPass({
      ticketId: sale1.matchOutcome.newTicketId!,
      ownerIdentityId: fraudBuyer.id
    });
    const checkin = await services.gate.checkInAtGate({
      eventId: ev.event.id,
      token: pass.token,
      gateId: "GATE-VIP-1"
    });
    expect(checkin.admitted).toBe(true);

    // Find fraudBuyer's PaymentIntent ID from mock charges (2nd charge after primary)
    const chargeIds = [...paymentAdapter.charges.keys()];
    const fraudPi = chargeIds[1]!;

    // Forged Stripe webhook signature MUST be rejected
    const payload = JSON.stringify({
      id: "evt_dispute_001",
      type: "charge.dispute.created",
      data: { object: { payment_intent: fraudPi, reason: "fraudulent" } }
    });
    const badWebhook = await app.request("/webhooks/stripe", {
      method: "POST",
      headers: { "stripe-signature": "t=123,v1=deadbeef" },
      body: payload
    });
    expect(badWebhook.status).toBe(400);

    // Valid signed Stripe webhook freezes sale1's settlement and captures gate receipt proof
    const validSig = signStripeWebhookPayload(payload, webhookSecret);
    const okWebhook = await app.request("/webhooks/stripe", {
      method: "POST",
      headers: { "stripe-signature": validSig },
      body: payload
    });
    expect(okWebhook.status).toBe(200);
    const webhookJson = (await okWebhook.json()) as {
      frozenSettlementCount: number;
      representmentEvidenceCount: number;
    };
    expect(webhookJson.frozenSettlementCount).toBe(1);
    expect(webhookJson.representmentEvidenceCount).toBe(1);
    const repeated = await app.request("/webhooks/stripe", {
      method:"POST",headers:{"stripe-signature":validSig},body:payload
    });
    expect(await repeated.json()).toMatchObject({action:"DISPUTE_ALREADY_RECORDED"});

    // 25 hours after event starts -> ONLY honestBuyer's undisputed settlement releases!
    const postEvent = new Date(startsAt.getTime() + 25 * 3600_000);
    // Simulate overlapping maintenance runs from two revisions.
    const results = await Promise.all([
      services.exchange.processDueSettlements(postEvent),
      services.exchange.processDueSettlements(postEvent)
    ]);
    expect(results.map(result => result.releasedCount).sort()).toEqual([0, 1]);
    expect(paymentAdapter.refunds).toHaveLength(1);
    expect(sale2.matchOutcome.matched).toBe(true);
  });

  it("accepts one receipt when two gates check in the same pass concurrently", async () => {
    const { services } = await setup();
    await seedDemoData({ ticketing: services.ticketing, exchange: services.exchange });
    const [event] = await services.ticketing.listEvents();
    const ticket = (await services.ticketing.listTickets({ eventId: event!.id })).find(t => t.status === "ACTIVE")!;
    const pass = await services.gate.issueLiveFairPass({
      ticketId: ticket.id, ownerIdentityId: ticket.ownerIdentityId, bypassDelayForDemo: true
    });
    const results = await Promise.all(["NORTH", "SOUTH"].map(gateId =>
      services.gate.checkInAtGate({ eventId: event!.id, token: pass.token, gateId })
    ));
    expect(results.filter(result => result.admitted)).toHaveLength(1);
    expect(results.find(result => !result.admitted)).toMatchObject({ reasonCode: "DUPLICATE_SCAN" });
    const offline = await services.gate.syncOfflineCheckInBatch({
      eventId: event!.id, scans: [{ gateId: "EAST", token: pass.token, scannedAtUnixSec: pass.payload.iat }]
    });
    expect(offline).toMatchObject({ syncedCount: 0, conflictCount: 1 });
  });

  it("reconciles offline multi-gate check-in batches and flags cross-gate duplicate collisions", async () => {
    const { services } = await setup();

    const fan = await services.ticketing.registerIdentity({
      email: "gate-fan@example.invalid",
      displayName: "Gate Fan",
      phoneNumber: "+14155559999"
    });

    const ev = await services.ticketing.createEvent({
      slug: "offline-sync-event",
      name: "Offline Stadium Night",
      venueName: "Dome",
      city: "Taipei, TW",
      startsAt: new Date(Date.now() + 3600_000),
      policyConfig: POLICY_PRESETS.STRICT_FACE_VALUE,
      tiers: [{ name: "Main", faceValueCents: 5000, totalCapacity: 5 }]
    });

    const primary = await services.ticketing.issuePrimaryOrder({
      eventId: ev.event.id,
      tierId: ev.tiers[0]!.id,
      identityId: fan.id,
      quantity: 1
    });

    const nowSec = Math.floor(Date.now() / 1000);
    const pass = await services.gate.issueLiveFairPass({
      ticketId: primary.tickets[0]!.id,
      ownerIdentityId: fan.id
    });

    // Two offline gates both scanned the same FairPass during a venue network outage
    const original = {
      token: pass.token,
      gateId: "GATE-NORTH-1",
      scannedAtUnixSec: nowSec + 5,
      scanId: crypto.randomUUID()
    };
    const syncRes = await services.gate.syncOfflineCheckInBatch({
      eventId: ev.event.id,
      staffId: "operator-a",
      scans: [
        original,
        { token: pass.token, gateId: "GATE-SOUTH-2", scannedAtUnixSec: nowSec + 20 }
      ]
    });

    expect(syncRes.syncedCount).toBe(1);
    expect(syncRes.conflictCount).toBe(1);
    expect(syncRes.rejectedCount).toBe(0);
    const retry = await services.gate.syncOfflineCheckInBatch({
      eventId: ev.event.id,
      staffId: "operator-a",
      scans: [
        original,
        { ...original, gateId: "GATE-SOUTH-2" },
        { ...original, scanId: crypto.randomUUID() },
        { ...original, scannedAtUnixSec: original.scannedAtUnixSec + 1 }
      ]
    });
    expect(retry.results[0]).toEqual(syncRes.results[0]);
    expect(retry.results.map((r) => r.status)).toEqual([
      "SYNCED", "CONFLICT_DUPLICATE", "CONFLICT_DUPLICATE", "CONFLICT_DUPLICATE"
    ]);
    const other = await services.gate.syncOfflineCheckInBatch({
      eventId: ev.event.id,
      staffId: "operator-b",
      scans: [original]
    });
    expect(other.conflictCount).toBe(1);
  });

  it("enforces production fail-fast for missing secrets and never leaks identity hashes over HTTP", async () => {
    const { app, db } = await setup();

    // Verify HTTP registration & /api/auth/me never leak internal phoneHash or identityDedupHash
    const regRes = await app.request("/api/identities", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "privacy-check@fans.test",
        displayName: "Privacy Fan",
        phoneNumber: "+14158891234"
      })
    });
    expect(regRes.status).toBe(201);
    const regJson = (await regRes.json()) as { identity: Record<string, unknown> };
    expect(regJson.identity.phoneHash).toBeUndefined();
    expect(regJson.identity.identityDedupHash).toBeUndefined();

    const token = await loginViaOtp(app, "privacy-check@fans.test");
    const meRes = await app.request("/api/auth/me", {
      headers: { authorization: `Bearer ${token}` }
    });
    const meJson = (await meRes.json()) as { identity: Record<string, unknown> };
    expect(meJson.identity.phoneHash).toBeUndefined();
    expect(meJson.identity.identityDedupHash).toBeUndefined();

    // Verify fail-fast in NODE_ENV=production when secret env vars are absent
    const prevEnv = process.env.NODE_ENV;
    const prevPepper = process.env.IDENTITY_PEPPER;
    const prevWh = process.env.STRIPE_WEBHOOK_SECRET;
    const prevExt = process.env.EXTERNAL_ISSUER_WEBHOOK_SECRET;
    try {
      process.env.NODE_ENV = "production";
      delete process.env.IDENTITY_PEPPER;
      delete process.env.STRIPE_WEBHOOK_SECRET;
      delete process.env.EXTERNAL_ISSUER_WEBHOOK_SECRET;

      expect(() => new DefaultIdentityAdapter()).toThrow(/IDENTITY_PEPPER/);
      expect(() => new WebhookExternalIssuerAdapter()).toThrow(/EXTERNAL_ISSUER_WEBHOOK_SECRET/);
      expect(() => new WebhookService(db)).toThrow(/STRIPE_WEBHOOK_SECRET/);
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevPepper !== undefined) process.env.IDENTITY_PEPPER = prevPepper;
      if (prevWh !== undefined) process.env.STRIPE_WEBHOOK_SECRET = prevWh;
      if (prevExt !== undefined) process.env.EXTERNAL_ISSUER_WEBHOOK_SECRET = prevExt;
    }
  });
});
