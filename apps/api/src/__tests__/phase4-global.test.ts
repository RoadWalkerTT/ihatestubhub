import { afterEach, describe, expect, it, vi } from "vitest";
import { POLICY_PRESETS } from "@ihatestubhub/core";
import { createApp } from "../app.js";
import { AdyenPaymentAdapter } from "../adapters/adyen.js";
import { DefaultIdentityAdapter } from "../adapters/identity.js";
import { ChargeDeclined, MockPaymentAdapter, PaymentUnconfirmed } from "../adapters/payment.js";
import { createDatabase, type DatabaseHandle } from "../db/client.js";

describe("Phase 4 Global Multi-Country Suite (Europe Adyen/PSD2, GDPR Art. 17, EUR/GBP/JPY)", () => {
  const handles: DatabaseHandle[] = [];

  afterEach(async () => {
    vi.unstubAllEnvs();
    while (handles.length > 0) {
      await handles.pop()!.close();
    }
  });

  it("rejects unverified Adyen charges before payment requests and keeps native EUR refunds", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      calls.push({
        url: String(input),
        body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      });
      return new Response(
        JSON.stringify({
          pspReference: "ADYEN_PSP_998877",
          resultCode: "Authorised"
        }),
        { status: 200 }
      );
    };

    const adyen = new AdyenPaymentAdapter({
      apiKey: "adyen-test-key",
      merchantAccount: "ParisArenaEU",
      environment: "test",
      fetchImpl: mockFetch
    });

    const input = {
      amountCents: 5500,
      currency: "EUR",
      identityId: "ident_eu_1",
      eventId: "evt_paris",
      idempotencyKey: "ord_eu_1"
    };
    await expect(adyen.createPrimaryCharge(input)).rejects.toThrow(ChargeDeclined);
    await expect(adyen.createWaitlistSetupIntent(input)).rejects.toThrow(ChargeDeclined);
    await expect(adyen.chargeOffSession({ ...input, setupIntentId: "unbound" })).rejects.toThrow(ChargeDeclined);
    await expect(adyen.issueFallbackPayout({ ...input, reason: "fixture" })).rejects.toThrow(PaymentUnconfirmed);
    expect(calls).toHaveLength(0);

    const refund = await adyen.refundOriginalCharge({
      originalPaymentIntentId: "ADYEN_PAYMENT",
      amountCents: 5500,
      currency: "EUR",
      idempotencyKey: "ref_eu_1"
    });
    expect(refund.refundId).toBe("ADYEN_PSP_998877");
    expect(calls[0]?.url).toContain("checkout-test.adyen.com/v71/payments/ADYEN_PAYMENT/refunds");
    expect(calls[0]?.body).toMatchObject({ amount: { currency: "EUR", value: 5500 }, reference: "ref_eu_1" });
  });

  it.each([
    { resultCode: "Refused", pspReference: "failed" },
    { resultCode: "Pending", pspReference: "pending" },
    { pspReference: "unknown" },
    { resultCode: "Authorised" }
  ])("rejects Adyen refusal or missing refund confirmation %#", async (body) => {
    const adyen = new AdyenPaymentAdapter({
      apiKey: "fixture",
      merchantAccount: "merchant_eu",
      fetchImpl: async () => Response.json(body)
    });
    await expect(adyen.refundOriginalCharge({
      originalPaymentIntentId: "ADYEN_PAYMENT",
      amountCents: 5500,
      currency: "EUR",
      idempotencyKey: "ref_fail"
    })).rejects.toThrow(PaymentUnconfirmed);
  });

  it("enforces GDPR Art. 17 right-to-erasure after ticket settlement while retaining immutable financial ledger", async () => {
    const dbHandle = await createDatabase({ sandbox: true });
    handles.push(dbHandle);
    const { app, services } = createApp({
      db: dbHandle.db,
      demoSandboxMode: true,
      paymentAdapter: new MockPaymentAdapter(),
      identityAdapter: new DefaultIdentityAdapter("gdpr-test-pepper")
    });

    const euSeller = await services.ticketing.registerIdentity({
      email: "claire.dubois@paris.example",
      displayName: "Claire Dubois",
      phoneNumber: "+33612340001"
    });
    const euBuyer = await services.ticketing.registerIdentity({
      email: "lukas.weber@berlin.example",
      displayName: "Lukas Weber",
      phoneNumber: "+491701234002"
    });

    const paris = await services.ticketing.createEvent({
      slug: "paris-gdpr-test",
      name: "Paris Fair Show",
      venueName: "Accor Arena",
      city: "Paris, FR",
      startsAt: new Date(Date.now() + 3 * 86400_000),
      currency: "EUR",
      policyConfig: POLICY_PRESETS.EU_FRANCE_STRICT,
      tiers: [{ name: "Fosse", faceValueCents: 5500, totalCapacity: 5 }]
    });

    const primary = await services.ticketing.issuePrimaryOrder({
      eventId: paris.event.id,
      tierId: paris.tiers[0]!.id,
      identityId: euSeller.id,
      quantity: 1
    });

    // Sign in Claire via OTP
    const otpReq = await app.request("/api/auth/otp/request", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "claire.dubois@paris.example" })
    });
    const { challengeId, devPreviewCode } = (await otpReq.json()) as {
      challengeId: string;
      devPreviewCode: string;
    };
    const otpVer = await app.request("/api/auth/otp/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ challengeId, code: devPreviewCode })
    });
    const { sessionToken } = (await otpVer.json()) as { sessionToken: string };

    // 1. GDPR erasure MUST defer while Claire still holds an unsettled ACTIVE ticket
    const blockedErase = await app.request("/api/privacy/gdpr-erase", {
      method: "POST",
      headers: { authorization: `Bearer ${sessionToken}` }
    });
    expect(blockedErase.status).toBe(400);

    // 2. Claire returns ticket to EUR Face-Value Pool -> Lukas Auto-Buys at €55.00
    await services.exchange.joinWaitlist({
      eventId: paris.event.id,
      tierId: paris.tiers[0]!.id,
      identityId: euBuyer.id,
      autoBuy: true
    });
    const resold = await services.exchange.listTicketInPool({
      ticketId: primary.tickets[0]!.id,
      sellerIdentityId: euSeller.id
    });
    expect(resold.matchOutcome.mode).toBe("AUTO_BUY_SETTLED");
    // EUR EEA fee = 1.5% of 5500 (83) + 25 = 108 cents per leg -> 216 cents total organizer subsidy
    expect(resold.matchOutcome.breakdown?.organizerNetSubsidyCents).toBe(216);

    // 3. Now GDPR Art. 17 erasure succeeds: PII scrubbed, session revoked, audit trail retained
    const okErase = await app.request("/api/privacy/gdpr-erase", {
      method: "POST",
      headers: { authorization: `Bearer ${sessionToken}` }
    });
    expect(okErase.status).toBe(200);

    // Revoked session must immediately fail authentication
    const meAfterErase = await app.request("/api/auth/me", {
      headers: { authorization: `Bearer ${sessionToken}` }
    });
    expect(meAfterErase.status).toBe(401);

    // Identity PII must be pseudonymized
    const allIdents = await services.ticketing.listIdentities();
    const erased = allIdents.find((i) => i.id === euSeller.id);
    expect(erased?.displayName).toBe("[ERASED PER GDPR ART. 17]");
    expect(erased?.email).toContain("@anonymized.invalid");

    // Financial telemetry & immutable audit trail remain intact (GDPR Art. 17(3)(b))
    const tel = await services.analytics.getEventTelemetry(paris.event.id);
    expect(tel.metrics.faceValueResalesCompleted).toBe(1);
    expect(tel.currency).toBe("EUR");
  });

  async function setupProductionApp(demoSandboxMode: boolean) {
    const dbHandle = await createDatabase({ sandbox: demoSandboxMode });
    handles.push(dbHandle);
    vi.stubEnv("NODE_ENV", "production");
    const { app, services } = createApp({
      db: dbHandle.db,
      paymentAdapter: new MockPaymentAdapter(),
      identityAdapter: new DefaultIdentityAdapter(crypto.randomUUID()),
      webhookSecret: crypto.randomUUID(),
      demoSandboxMode
    });

    const email = "strict.fan@example.com";
    await services.ticketing.registerIdentity({
      email,
      displayName: "Strict Fan",
      phoneNumber: "+14158829911"
    });
    const response = await app.request("/api/auth/otp/request", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email })
    });
    expect(response.status).toBe(201);
    return { app, otp: await response.json() };
  }

  it("hides OTP previews and refuses reset with DEMO_SANDBOX_MODE disabled", async () => {
    const { app, otp } = await setupProductionApp(false);
    expect(otp).not.toHaveProperty("devPreviewCode");
    expect(await (await app.request("/api/identities")).json()).toEqual({ identities: [] });
    for (const path of ["gate/bundle", "telemetry"]) {
      expect((await app.request(`/api/events/sample/${path}`)).status).toBe(401);
    }
    const blockedReset = await app.request("/api/demo/reset", { method: "POST" });
    expect(blockedReset.status).toBe(404);
  });

  it("returns an OTP preview and restores demo data with DEMO_SANDBOX_MODE enabled", async () => {
    const { app, otp } = await setupProductionApp(true);
    expect(otp).toHaveProperty("devPreviewCode", expect.stringMatching(/^\d{6}$/));
    const okReset = await app.request("/api/demo/reset", { method: "POST" });
    expect(okReset.status).toBe(200);
    const body = (await okReset.json()) as { reset: boolean; eventsCount: number };
    expect(body.reset).toBe(true);
    expect(body.eventsCount).toBe(6);

    const healthRes = await app.request("/health");
    const health = (await healthRes.json()) as { demoSandboxMode: boolean; dbDriver: string };
    expect(health.demoSandboxMode).toBe(true);
    expect(health.dbDriver).toBe("pglite");
  });
});
