import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POLICY_PRESETS } from "@ihatestubhub/core";
import { createApp } from "../app.js";
import {
  verificationFromEnvironment,
  type HostedVerification,
  type VerificationConfig
} from "../adapters/hosted-identity.js";
import { DefaultIdentityAdapter } from "../adapters/identity.js";
import { MockPaymentAdapter } from "../adapters/payment.js";
import { createDatabase, type DatabaseHandle } from "../db/client.js";
import { identities, identityChecks } from "../db/schema.js";
import { provisionOperator } from "../services/staff.service.js";

const handles: DatabaseHandle[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  while (handles.length) await handles.pop()!.close();
});

async function venue(company = "hall", enabled = true) {
  const handle = await createDatabase({ companyId: company });
  handles.push(handle);
  const { db } = handle;
  const start = vi.fn(async (_check: HostedVerification) => "https://verify.example.invalid/continue");
  const verification: VerificationConfig = {
    providers: { sms: { start }, kyc: { start } },
    pepper: randomUUID()
  };
  const inbox = new Map<string, string>();
  const { app, services } = createApp({
    db,
    verification: enabled ? verification : undefined,
    deliverCode: async (email, code) => {
      inbox.set(email, code);
    },
    identityAdapter: new DefaultIdentityAdapter(randomUUID()),
    paymentAdapter: new MockPaymentAdapter(),
    webhookSecret: randomUUID()
  });
  const call = (path: string, token?: string, body?: unknown) =>
    app.request("/companies/" + company + path, {
      method: body ? "POST" : "GET",
      headers: token ? { authorization: "Bearer " + token } : {},
      body: JSON.stringify(body)
    });
  const statusPath = "/api/auth/verification";
  async function fan() {
    const email = randomUUID() + "@example.invalid";
    const challenge = await services.auth.requestFanCode(email);
    if (enabled) expect(challenge.devPreviewCode).toBeUndefined();
    const { identity, sessionToken } = await services.auth.verifyOtp({
      challengeId: challenge.challengeId,
      code: challenge.devPreviewCode ?? inbox.get(email)!
    });
    const request = (body: unknown) => call(statusPath, sessionToken, body);
    const begin = async (method = "sms") => {
      const response = await request({ method });
      expect(response.status).toBe(201);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(Object.keys(await response.json()).sort()).toEqual(["checkId", "expiresAt", "url"]);
      return start.mock.calls.at(-1)![0];
    };
    return {
      identity,
      sessionToken,
      begin,
      request,
      status: async () => (await call(statusPath, sessionToken)).json()
    };
  }
  const notify = (input: HostedVerification, data: object = {}, token = input.callbackToken) =>
    call("/webhooks/identity", token, { checkId: input.checkId, method: input.method, ...data });
  return { db, call, services, fan, notify, verification, start, statusPath };
}
function proof(subject = randomUUID()) {
  return { status: "verified", subject, validUntil: new Date(Date.now() + 86400000).toISOString() };
}

describe("Hosted identity checks", () => {
  it("keeps email-only sign-in available with no external services", async () => {
    const { fan, start } = await venue("small", false);
    const buyer = await fan();
    expect(await buyer.status()).toMatchObject({
      identity: { verificationLevel: "EMAIL_ONLY" },
      methods: [],
      check: null
    });
    expect((await buyer.request({ method: "sms" })).status).toBe(400);
    expect(start).not.toHaveBeenCalled();
  });

  it("requires a fan, accepts only a method and sends the provider no account details", async () => {
    const { db, services, call, fan, statusPath } = await venue();
    const admin = await provisionOperator(db, randomUUID() + "@example.invalid", "ORGANIZER_ADMIN");
    expect((await call(statusPath)).status).toBe(401);
    expect(
      (await call(statusPath, (await services.auth.mintSession(admin.id)).sessionToken, { method: "sms" }))
        .status
    ).toBe(403);
    const buyer = await fan();
    expect((await buyer.request({ method: "kyc", verificationLevel: "GOV_ID_KYC" })).status).toBe(400);
    expect((await call("/api/identities", buyer.sessionToken, {})).status).toBe(403);
    const check = await buyer.begin();
    expect(Object.keys(check).sort()).toEqual(["callbackToken", "checkId", "expiresAt", "method"]);
    expect(await buyer.status()).toMatchObject({
      check: { method: "sms", status: "pending" },
      identity: { verificationLevel: "EMAIL_ONLY" }
    });
    for (const source of [await buyer.status(), await db.select().from(identityChecks)])
      expect(JSON.stringify(source)).not.toContain(check.callbackToken);
  });

  it("binds the provider credential to the company, method, owner and newest challenge", async () => {
    const a = await venue();
    const b = await venue("second");
    const first = await a.fan(),
      second = await a.fan();
    const stale = await first.begin();
    const check = await first.begin("kyc");
    const other = await second.begin("kyc");
    const result = proof();
    for (const response of await Promise.all([
      a.notify(stale, result),
      a.notify(check, result, other.callbackToken),
      a.notify(check, result, first.sessionToken),
      a.notify(check, { ...result, method: "sms" }),
      a.notify(check, { ...result, identityId: second.identity.id }),
      b.notify(check, result),
      a.notify(check, { ...result, validUntil: new Date(0).toISOString() })
    ]))
      expect(response.ok).toBe(false);
    expect((await first.status()).identity.verificationLevel).toBe("EMAIL_ONLY");
    expect((await second.status()).identity.verificationLevel).toBe("EMAIL_ONLY");
    await a.db
      .update(identityChecks)
      .set({ expiresAt: new Date(0) })
      .where(eq(identityChecks.id, check.checkId));
    expect((await a.notify(check, result)).ok).toBe(false);
    expect((await first.status()).check.status).toBe("expired");
    await a.db.update(identities).set({ accessRevision: 1 }).where(eq(identities.id, second.identity.id));
    expect((await a.notify(other, result)).ok).toBe(false);
  });

  it("lets only the owner cancel and ignores a late callback after starting over", async () => {
    const { fan, notify, call, statusPath } = await venue();
    const owner = await fan(),
      other = await fan();
    const input = await owner.begin();
    const cancel = (token: string) => call(statusPath + "/cancel", token, { checkId: input.checkId });
    await cancel(other.sessionToken);
    expect((await owner.status()).check.status).toBe("pending");
    await cancel(owner.sessionToken);
    expect((await owner.status()).check).toBeNull();
    expect((await notify(input, proof())).ok).toBe(false);
    expect((await owner.status()).identity.verificationLevel).toBe("EMAIL_ONLY");
  });

  it("upgrades only with provider confirmation and honors revocation even after concurrent retries", async () => {
    const { db, fan, notify } = await venue();
    const buyer = await fan();
    const mobile = await buyer.begin();
    const result = proof();
    const responses = await Promise.all([notify(mobile, result), notify(mobile, result)]);
    expect(responses.every((r) => r.ok)).toBe(true);
    expect(await buyer.status()).toMatchObject({
      identity: { verificationLevel: "SMS_CARRIER_VERIFIED" },
      methods: ["kyc"],
      check: null
    });
    expect(JSON.stringify(await db.select().from(identities))).not.toContain(result.subject);
    expect((await buyer.request({ method: "sms" })).ok).toBe(false);
    const failed = await buyer.begin("kyc");
    await notify(failed, { status: "failed" });
    await notify(failed, proof());
    expect(await buyer.status()).toMatchObject({
      identity: { verificationLevel: "SMS_CARRIER_VERIFIED" },
      check: { status: "failed" }
    });
    const gov = await buyer.begin("kyc");
    const verified = proof();
    expect((await notify(gov, verified)).ok).toBe(true);
    expect((await notify(mobile, { status: "revoked" })).ok).toBe(false);
    expect(await buyer.status()).toMatchObject({
      identity: { verificationLevel: "GOV_ID_KYC" },
      methods: []
    });
    await Promise.all([notify(gov, { status: "revoked" }), notify(gov, verified)]);
    expect((await notify(gov, { status: "revoked" })).ok).toBe(true);
    expect((await buyer.status()).identity.verificationLevel).toBe("EMAIL_ONLY");
  });

  it("checks expiry at the ticket decision and in the current session, even after redelivery", async () => {
    const { db, fan, notify, services, call } = await venue();
    const buyer = await fan();
    const { event, tiers } = await services.ticketing.createEvent({
      name: "Show",
      slug: "show",
      city: "Atlanta",
      venueName: "Hall",
      currency: "USD",
      startsAt: new Date(Date.now() + 86400000),
      policyConfig: POLICY_PRESETS.STRICT_FACE_VALUE,
      tiers: [{ name: "GA", totalCapacity: 5, faceValueCents: 0 }]
    });
    const enter = () =>
      call("/api/events/" + event.id + "/lottery/entries", buyer.sessionToken, {
        tierId: tiers[0]!.id,
        requestedQuantity: 1
      });
    expect((await enter()).status).toBe(400);
    const check = await buyer.begin();
    const answer = proof();
    await notify(check, answer);
    await db
      .update(identities)
      .set({ verificationExpiresAt: new Date(0) })
      .where(eq(identities.id, buyer.identity.id));
    await notify(check, answer);
    expect(
      (await (await call("/api/auth/session", buyer.sessionToken)).json()).identity.verificationLevel
    ).toBe("EMAIL_ONLY");
    expect((await enter()).status).toBe(400);
    await notify(await buyer.begin(), answer);
    expect((await enter()).status).toBe(201);
  });

  it.each(["sms", "kyc"])(
    "prevents two accounts claiming the same %s subject and scrubs checks on erasure",
    async (method) => {
      const { db, fan, notify, services } = await venue();
      const buyers = await Promise.all([fan(), fan()]);
      const checks = await Promise.all(buyers.map((buyer) => buyer.begin(method)));
      const result = proof();
      const responses = await Promise.all(checks.map((check) => notify(check, result)));
      expect(responses.filter((r) => r.ok)).toHaveLength(1);
      const winner = responses.findIndex((r) => r.ok);
      expect((await buyers[1 - winner]!.status()).check.status).toBe("failed");
      const owner = buyers[winner]!.identity.id;
      await services.privacy.eraseIdentityGdpr({ identityId: owner });
      expect(await db.select().from(identityChecks).where(eq(identityChecks.identityId, owner))).toHaveLength(
        0
      );
      expect((await notify(checks[winner]!, result)).ok).toBe(false);
    }
  );

  it("redacts provider errors, rejects unsafe hosted links and clears the failed start", async () => {
    const { fan, verification, db } = await venue();
    const buyer = await fan();
    const token = randomUUID();
    const url = "https://verify.example.invalid/start";
    verification.providers = verificationFromEnvironment({
      IDENTITY_SMS_URL: url,
      IDENTITY_SMS_TOKEN: token,
      IDENTITY_PEPPER: randomUUID()
    })!.providers;
    expect((await buyer.status()).methods).toEqual(["sms"]);
    for (const bad of ["redirect", "wrongId", "echo", "foreign", "offline"]) {
      vi.stubGlobal("fetch", async (_url: URL, init: RequestInit) => {
        const input = JSON.parse(init.body as string);
        if (bad === "offline") throw new Error(token);
        if (bad === "redirect") return new Response(null, { status: 307 });
        return Response.json({
          checkId: bad === "wrongId" ? randomUUID() : input.checkId,
          url:
            bad === "foreign"
              ? "https://other.example.invalid/start"
              : url + "?session=" + (bad === "echo" ? input.callbackToken : randomUUID())
        });
      });
      const response = await buyer.request({ method: "sms" });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "Could not start verification. Try again later." });
      expect(await db.select().from(identityChecks)).toHaveLength(0);
    }
  });

  it("refuses partial credentials and insecure or credential-bearing relay endpoints", () => {
    expect(verificationFromEnvironment({})).toBeUndefined();
    const token = randomBytes(20).toString("hex");
    const env = { IDENTITY_SMS_TOKEN: token, IDENTITY_PEPPER: randomUUID() };
    for (const url of [
      "",
      "http://example.invalid",
      "https://user@example.invalid",
      "https://example.invalid/?q=x",
      "https://example.invalid/#ref"
    ]) {
      expect(() => verificationFromEnvironment({ ...env, IDENTITY_SMS_URL: url })).toThrow();
    }
    expect(() =>
      verificationFromEnvironment({ IDENTITY_KYC_URL: "https://example.invalid", IDENTITY_KYC_TOKEN: token })
    ).toThrow(/PEPPER/);
  });
});
