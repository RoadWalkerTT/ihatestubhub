import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changeMember } from "../services/members.service.js";
import { randomUUID } from "node:crypto";
import type Stripe from "stripe";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POLICY_PRESETS } from "@ihatestubhub/core";
import { createApp } from "../app.js";
import { DefaultIdentityAdapter } from "../adapters/identity.js";
import { MockPaymentAdapter, StripePaymentAdapter } from "../adapters/payment.js";
import { AdyenPaymentAdapter } from "../adapters/adyen.js";
import { TapPayPaymentAdapter } from "../adapters/tappay.js";
import { createDatabase, type DatabaseHandle } from "../db/client.js";
import {
  directSales,
  authChallenges,
  events,
  hostedCheckouts,
  identities,
  lotteryEntries,
  orders,
  tickets,
  ticketTransfers,
  waitlistEntries
} from "../db/schema.js";
import { provisionOperator } from "../services/staff.service.js";
import { signStripeWebhookPayload } from "../services/webhook.service.js";

const handles: DatabaseHandle[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  while (handles.length) await handles.pop()!.close();
});

async function venue(company = "venue", pgliteDataDir?: string) {
  const handle = await createDatabase({ companyId: company, pgliteDataDir });
  handles.push(handle);
  vi.stubEnv("NODE_ENV", "production");
  const { db } = handle;
  const inbox = new Map<string, string>();
  const webhookSecret = randomUUID();
  const changes: Record<string, unknown> = {};
  const create = vi.fn(async (body: Stripe.Checkout.SessionCreateParams, options: Stripe.RequestOptions) => {
    expect(options.idempotencyKey).toBe("checkout:" + body.client_reference_id);
    expect(body.success_url).toBe("https://tickets.example.invalid/?checkout=" + body.client_reference_id);
    expect(body.line_items?.[0]?.price_data).toMatchObject({ unit_amount: 17600, currency: "jpy" });
    return { id: "cs_" + body.client_reference_id };
  });
  const retrieve = vi.fn(async (id: string) => {
    const checkoutId = id.slice(3);
    return {
      id,
      client_reference_id: checkoutId,
      mode: "payment",
      metadata: { checkoutId },
      amount_total: 17600,
      currency: "jpy",
      url: "https://checkout.example.invalid/" + id,
      status: "open",
      payment_status: "unpaid",
      ...changes
    };
  });
  const expire = vi.fn(async () => { if (changes.status === "open" || !changes.status) changes.status = "expired"; });
  const paymentAdapter = new StripePaymentAdapter(
    { checkout: { sessions: { create, retrieve, expire } } } as unknown as Stripe,
    "https://tickets.example.invalid"
  );
  const { app, services } = createApp({
    db,
    webhookSecret,
    paymentAdapter,
    identityAdapter: new DefaultIdentityAdapter(randomUUID()),
    deliverCode: async (email, code) => {
      inbox.set(email, code);
    }
  });
  const post = async (path: string, data: unknown = {}, token?: string) =>
    app.request("/companies/" + company + "/api/" + path, {
      method: "POST",
      body: JSON.stringify(data),
      headers: token ? { authorization: "Bearer " + token } : {}
    });
  const request = async (email: string) => {
    const res = await post("auth/fan/request", { email });
    expect(res.status).toBe(201);
    const challenge = await res.json();
    expect(challenge).not.toHaveProperty("devPreviewCode");
    return { challengeId: challenge.challengeId, code: inbox.get(email.toLowerCase())! };
  };
  const login = async (email: string) => {
    const res = await post("auth/otp/verify", await request(email));
    expect(res.status).toBe(200);
    return res.json();
  };
  const webhook = (checkoutId: string, kind = "completed", key = webhookSecret) => {
    const body = JSON.stringify({
      id: randomUUID(),
      type: "checkout.session." + kind,
      data: { object: { id: "cs_" + checkoutId, client_reference_id: checkoutId, payment_status: "paid" } }
    });
    return app.request("/companies/" + company + "/webhooks/stripe", {
      method: "POST",
      body,
      headers: { "stripe-signature": signStripeWebhookPayload(body, key) }
    });
  };
  async function draw(price = 8800, slug = "event") {
    const { identity, sessionToken } = await login(randomUUID() + "@example.invalid");
    const { event, tiers } = await services.ticketing.createEvent({
      name: "Test",
      slug,
      city: "Tokyo",
      venueName: "Hall",
      startsAt: new Date(Date.now() + 86400000),
      policyConfig: { ...POLICY_PRESETS.JP_ANTI_SCALP_ACT, identityVerificationLevel: "EMAIL_ONLY" },
      currency: "JPY",
      tiers: [{ name: "Seats", totalCapacity: 2, faceValueCents: price }]
    });
    const entry = await services.ticketing.enterLottery({
      eventId: event.id,
      tierId: tiers[0]!.id,
      identityId: identity.id,
      requestedQuantity: 2
    });
    await services.ticketing.runLotteryDraw({ eventId: event.id, publicBeacon: "test" });
    const claim = (token = sessionToken) =>
      post("lottery/" + entry.id + "/claim", { amount: 1, paid: true }, token);
    const status = (id: string, token = sessionToken) =>
      post("checkout/" + id + "/status", { paid: true }, token);
    return { identity, claim, status, sessionToken };
  }
  function paid(checkoutId: string) {
    const intent = {
      id: "pi_" + checkoutId,
      status: "succeeded",
      amount_received: 17600,
      currency: "jpy",
      metadata: { checkoutId }
    };
    Object.assign(changes, { status: "complete", payment_status: "paid", payment_intent: intent });
    return intent;
  }
  return {
    app,
    post,
    db,
    request,
    login,
    draw,
    changes,
    paid,
    create,
    expire,
    retrieve,
    webhook,
    services,
    paymentAdapter
  };
}

describe("Hosted lottery cutoff", () => {
  it("blocks new checkouts after start and closes a previously opened session without issuing tickets", async () => {
    const v = await venue();
    const first = await v.draw();
    const second = await v.draw(8800, "second");
    const { checkoutId } = await (await first.claim()).json() as { checkoutId: string };
    await v.db.update(events).set({ startsAt: new Date(Date.now() - 1) });
    expect((await second.claim()).status).toBe(400);
    await v.services.expireOffers();
    expect(v.expire).toHaveBeenCalledTimes(1);
    expect(await (await first.status(checkoutId)).json()).toEqual({ checkoutId, status: "EXPIRED" });
    expect((await first.claim()).status).toBe(400);
    expect(v.create).toHaveBeenCalledTimes(1);
    expect(await v.db.select().from(hostedCheckouts)).toMatchObject([{ status: "EXPIRED" }]);
    expect(await v.db.select().from(tickets)).toEqual([]);
  });

  it("settles a payment confirmed before kickoff once when its callback arrives late", async () => {
    const v = await venue();
    const fan = await v.draw();
    const { checkoutId } = await (await fan.claim()).json() as { checkoutId: string };
    v.paid(checkoutId);
    await v.db.update(events).set({ startsAt: new Date(Date.now() - 1) });
    expect((await v.webhook(checkoutId)).ok).toBe(true);
    expect((await v.webhook(checkoutId)).ok).toBe(true);
    await v.services.expireOffers();
    expect(await (await fan.status(checkoutId)).json()).toEqual({ checkoutId, status: "PAID" });
    expect(v.create).toHaveBeenCalledTimes(1);
    expect(await v.db.select().from(orders)).toHaveLength(1);
    expect(await v.db.select().from(tickets)).toHaveLength(2);
  });

  it("expires an unbound attempt without opening another session, then accepts a verified late callback", async () => {
    const v = await venue();
    const fan = await v.draw();
    v.create.mockRejectedValueOnce(new Error("Lost response"));
    expect((await fan.claim()).ok).toBe(false);
    const id = v.create.mock.calls[0]![0].client_reference_id!;
    await v.db.update(events).set({ startsAt: new Date(Date.now() - 1) });
    expect((await fan.claim()).status).toBe(400);
    await v.services.expireOffers();
    expect(await (await fan.status(id)).json()).toMatchObject({ status: "EXPIRED" });
    expect(v.create).toHaveBeenCalledTimes(1);
    expect(v.expire).not.toHaveBeenCalled();
    v.paid(id);
    expect((await v.webhook(id)).ok).toBe(true);
    expect((await v.webhook(id)).ok).toBe(true);
    expect(await (await fan.status(id)).json()).toMatchObject({ status: "PAID" });
    expect(await v.db.select().from(orders)).toHaveLength(1);
  });
});

describe("Company payment dashboard", () => {
  it("limits reads to finance and admin, checks revocation and isolates company references", async () => {
    const [a, b] = await Promise.all([venue("alpha"), venue("beta")]);
    const fan = await a.draw();
    const { checkoutId } = await (await fan.claim()).json();
    const admin = await provisionOperator(a.db, "admin@example.invalid", "ORGANIZER_ADMIN");
    const member = await changeMember(a.db, admin.id, { email: "finance@example.invalid", role: "FINANCE" });
    const finance = (await a.services.auth.mintSession(member!.id)).sessionToken;
    const list = (token: string, query = "") =>
      a.app.request("/companies/alpha/api/organizer/payments" + query, {
        headers: { authorization: "Bearer " + token }
      });
    const action = "organizer/payments/PRIMARY/" + checkoutId + "/recheck";
    expect((await list(fan.sessionToken)).status).toBe(403);
    expect((await a.post(action, {}, fan.sessionToken)).status).toBe(403);
    expect((await a.post(action, {}, finance)).status).toBe(403);
    expect((await list(finance, "?page=0")).status).toBe(400);
    const dashboard = await (await list(finance, "?q=teST")).json();
    expect(dashboard).toMatchObject({
      counts: { open: 1, fulfillment: 0, refunds: 0, all: 1 },
      items: [
        {
          id: checkoutId,
          kind: "PRIMARY",
          status: "PENDING",
          eventName: "Test",
          amountCents: 17600,
          currency: "JPY",
          canRecheck: false,
          checks: []
        }
      ]
    });
    expect(JSON.stringify(dashboard)).not.toMatch(/example|checkoutUrl|cs_|identityId/);
    expect((await (await list(finance, "?q=%25")).json()).items).toEqual([]);
    const other = await provisionOperator(b.db, "admin@example.invalid", "ORGANIZER_ADMIN");
    const token = (await b.services.auth.mintSession(other.id)).sessionToken;
    expect((await b.post(action, {}, token)).status).toBe(404);
    expect((await b.post(action, {}, finance)).status).toBe(401);
    await changeMember(a.db, admin.id, { id: member!.id, revision: member!.revision, role: "INACTIVE" });
    expect((await list(finance)).status).toBe(401);
    expect(a.retrieve).toHaveBeenCalledTimes(1);
    expect(b.retrieve).not.toHaveBeenCalled();
  }, 15000);

  it("pages matching references without repeating or skipping an attempt", async () => {
    const { app, db, services, draw } = await venue();
    const admin = await provisionOperator(db, "admin@example.invalid", "ORGANIZER_ADMIN");
    const token = (await services.auth.mintSession(admin.id)).sessionToken;
    const ids = [];
    for (let n = 0; n < 11; n++) {
      const { claim } = await draw(8800, "concert-" + n);
      ids.push((await (await claim()).json()).checkoutId);
    }
    const list = async (page: number) =>
      (
        await app.request("/companies/venue/api/organizer/payments?q=test&page=" + page, {
          headers: { authorization: "Bearer " + token }
        })
      ).json();
    const first = await list(1);
    const last = await list(2);
    expect(first).toMatchObject({ page: 1, pages: 2, counts: { open: 11, all: 11 } });
    expect(first.items).toHaveLength(10);
    expect(last.items).toHaveLength(1);
    expect([...first.items, ...last.items].map((row) => row.id).sort()).toEqual(ids.sort());
  });

  it("persists an outage and failed issuance across restart and rechecks without another charge", async () => {
    const dir = await mkdtemp(join(tmpdir(), "payment-restart-"));
    try {
      const a = await venue("venue", dir);
      const admin = await provisionOperator(a.db, "admin@example.invalid", "ORGANIZER_ADMIN");
      const token = (await a.services.auth.mintSession(admin.id)).sessionToken;
      const fan = await a.draw();
      const { checkoutId } = await (await fan.claim()).json();
      const action = "organizer/payments/PRIMARY/" + checkoutId + "/recheck";
      a.retrieve.mockRejectedValueOnce(new Error("private diagnostic"));
      expect(await (await a.post(action, {}, token)).json()).toEqual({ outcome: "ERROR", after: "PENDING" });
      a.paid(checkoutId);
      await a.db.update(lotteryEntries).set({ allocatedQuantity: 0 });
      expect((await fan.status(checkoutId)).ok).toBe(false);
      // A contradictory result must never reopen the paid reservation for a new charge.
      Object.assign(a.changes, { status: "expired", payment_status: "unpaid" });
      expect((await fan.status(checkoutId)).ok).toBe(false);
      expect(await a.db.select().from(orders)).toHaveLength(0);
      await handles.pop()!.close();

      const b = await venue("venue", dir);
      b.paid(checkoutId);
      const list = async (query = "") =>
        (
          await b.app.request("/companies/venue/api/organizer/payments" + query, {
            headers: { authorization: "Bearer " + token }
          })
        ).json();
      const failed = await list("?view=fulfillment");
      expect(failed).toMatchObject({
        counts: { open: 1, fulfillment: 1 },
        items: [
          {
            id: checkoutId,
            status: "FULFILLMENT_FAILED",
            canRecheck: true,
            checks: [{ operatorId: admin.id, outcome: "ERROR", before: "PENDING", after: "PENDING" }]
          }
        ]
      });
      expect(JSON.stringify(failed)).not.toContain("private diagnostic");
      await b.db.update(lotteryEntries).set({ allocatedQuantity: 2 });
      // Interleave a webhook while the operator's provider read is in flight.
      const retrieve = b.retrieve.getMockImplementation()!;
      b.retrieve.mockImplementationOnce(async (session) => {
        const callback = await b.webhook(checkoutId);
        expect(callback.ok).toBe(true);
        return retrieve(session);
      });
      const recheck = await b.post(action, {}, token);
      expect(b.retrieve).toHaveBeenCalledTimes(2);
      expect(await recheck.json()).toMatchObject({ outcome: "CHECKED", after: "PAID" });
      expect((await b.post(action, {}, token)).status).toBe(409);
      expect((await list()).items).toEqual([]);
      const all = await list("?view=all&page=10&q=" + checkoutId);
      expect(all).toMatchObject({
        page: 1,
        pages: 1,
        items: [
          {
            status: "PAID",
            canRecheck: false,
            checks: [
              { operatorId: admin.id, outcome: "CHECKED", before: "FULFILLMENT_FAILED", after: "PAID" },
              { outcome: "ERROR" }
            ]
          }
        ]
      });
      expect(a.create).toHaveBeenCalledTimes(1);
      expect(b.create).not.toHaveBeenCalled();
      expect(await b.db.select().from(orders)).toHaveLength(1);
      expect(await b.db.select().from(tickets)).toHaveLength(2);
    } finally {
      while (handles.length) await handles.pop()!.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("Private customer enrollment", () => {
  it("creates only verified email accounts, limits guesses and rejects replay and self-asserted identity checks", async () => {
    const { request, post, db, login } = await venue();
    const email = "Guest@example.invalid";
    const exhausted = await request(email);
    for (let i = 0; i < 5; i++)
      expect((await post("auth/otp/verify", { ...exhausted, code: "000000" })).ok).toBe(false);
    expect((await post("auth/otp/verify", exhausted)).ok).toBe(false);
    expect(
      (await post("identities", { email, govIdToken: "unverified", passkeyRegistered: true })).status
    ).toBe(403);
    expect(await db.select().from(identities)).toHaveLength(0);
    const auth = await request(email);
    const successes = await Promise.all([post("auth/otp/verify", auth), post("auth/otp/verify", auth)]);
    expect(successes.filter((r) => r.ok)).toHaveLength(1);
    const { identity } = await successes.find((r) => r.ok)!.json();
    expect(identity).toMatchObject({
      email: email.toLowerCase(),
      role: "FAN",
      verificationLevel: "EMAIL_ONLY",
      passkeyRegistered: false
    });
    expect((await login(email)).identity.id).toBe(identity.id);
    expect(await db.select().from(identities)).toHaveLength(1);
    const challenges = await db.select().from(authChallenges);
    expect(challenges.find((c) => c.id === auth.challengeId)?.signupEmail).toBeNull();
  });

  it("does not convert a pending enrollment into staff access after an invitation", async () => {
    const { request, post, db } = await venue();
    const email = randomUUID() + "@example.invalid";
    const auth = await request(email);
    await provisionOperator(db, email, "GATE_STAFF");
    expect((await post("auth/otp/verify", auth)).ok).toBe(false);
    expect((await post("auth/fan/request", { email })).ok).toBe(false);
  });
});

describe("Pilot identity checks", () => {
  it("checks the stored verification level for lottery entry and the hosted waitlist", async () => {
    const { db, services, login, post, create } = await venue();
    const { identity, sessionToken } = await login(randomUUID() + "@example.invalid");
    expect(identity.verificationLevel).toBe("EMAIL_ONLY");
    const levels = ["EMAIL_ONLY", "SMS_CARRIER_VERIFIED", "GOV_ID_KYC"] as const;
    // Represent independently verified accounts only in the disposable fixture.
    for (const [rank, actual] of levels.entries()) {
      await db.update(identities).set({ verificationLevel: actual }).where(eq(identities.id, identity.id));
      for (const [threshold, required] of levels.entries()) {
        const { event, tiers } = await services.ticketing.createEvent({
          slug: "policy-" + rank + "-" + threshold,
          name: "Policy test",
          venueName: "Hall",
          city: "Tokyo",
          startsAt: new Date(Date.now() + 86400000),
          currency: "JPY",
          policyConfig: { ...POLICY_PRESETS.JP_ANTI_SCALP_ACT, identityVerificationLevel: required },
          tiers: [{ name: "GA", totalCapacity: 3, faceValueCents: 8800 }]
        });
        const fields = {
          tierId: tiers[0]!.id,
          requestedQuantity: 1,
          verificationLevel: "GOV_ID_KYC",
          govIdToken: randomUUID()
        };
        const prefix = "events/" + event.id;
        const entry = await post(prefix + "/lottery/entries", fields, sessionToken);
        expect(entry.status).toBe(rank >= threshold ? 201 : 400);
        await services.ticketing.runLotteryDraw({ eventId: event.id, publicBeacon: "public-test" });
        const wait = await post(prefix + "/waitlist", fields, sessionToken);
        expect(wait.status).toBe(rank >= threshold ? 201 : 400);
      }
    }
    expect(await db.select().from(lotteryEntries)).toHaveLength(6);
    expect(await db.select().from(waitlistEntries)).toHaveLength(6);
    expect(create).not.toHaveBeenCalled();
  });

  it("rechecks eligibility before opening checkout for a winner whose verification changed", async () => {
    const { db, services, login, post, create } = await venue();
    const { identity, sessionToken } = await login(randomUUID() + "@example.invalid");
    const { event, tiers } = await services.ticketing.createEvent({
      slug: "strict-claim",
      name: "Strict claim",
      venueName: "Hall",
      city: "Tokyo",
      startsAt: new Date(Date.now() + 86400000),
      currency: "JPY",
      policyConfig: POLICY_PRESETS.JP_ANTI_SCALP_ACT,
      tiers: [{ name: "GA", totalCapacity: 2, faceValueCents: 8800 }]
    });
    await db
      .update(identities)
      .set({ verificationLevel: "SMS_CARRIER_VERIFIED" })
      .where(eq(identities.id, identity.id));
    const entry = await services.ticketing.enterLottery({
      eventId: event.id,
      tierId: tiers[0]!.id,
      identityId: identity.id,
      requestedQuantity: 2
    });
    await services.ticketing.runLotteryDraw({ eventId: event.id, publicBeacon: "draw" });
    await db
      .update(identities)
      .set({ verificationLevel: "EMAIL_ONLY" })
      .where(eq(identities.id, identity.id));
    expect((await post("lottery/" + entry.id + "/claim", {}, sessionToken)).ok).toBe(false);
    expect(create).not.toHaveBeenCalled();
    expect(await db.select().from(orders)).toHaveLength(0);
  });

  it("keeps a direct transfer pending until the recipient meets the event policy", async () => {
    const { db, services, login, post } = await venue();
    const sender = await login(randomUUID() + "@example.invalid");
    const recipient = await login(randomUUID() + "@example.invalid");
    const { event, tiers } = await services.ticketing.createEvent({
      slug: "strict-transfer",
      name: "Strict transfer",
      venueName: "Hall",
      city: "New York",
      startsAt: new Date(Date.now() + 86400000),
      currency: "USD",
      policyConfig: POLICY_PRESETS.US_TRANSFER_COMPLIANT,
      tiers: [{ name: "GA", totalCapacity: 2, faceValueCents: 0 }]
    });
    await db
      .update(identities)
      .set({ verificationLevel: "SMS_CARRIER_VERIFIED" })
      .where(eq(identities.id, sender.identity.id));
    const primary = await services.ticketing.issuePrimaryOrder({
      eventId: event.id,
      tierId: tiers[0]!.id,
      identityId: sender.identity.id,
      quantity: 1
    });
    const transfer = await services.exchange.initiateControlledTransfer({
      ticketId: primary.tickets[0]!.id,
      fromIdentityId: sender.identity.id,
      toEmail: recipient.identity.email
    });
    const accept = () =>
      post(
        "transfers/" + transfer.id + "/accept",
        { verificationLevel: "GOV_ID_KYC" },
        recipient.sessionToken
      );
    expect((await accept()).ok).toBe(false);
    expect(await db.select().from(ticketTransfers)).toMatchObject([{ status: "PENDING" }]);
    expect(await db.select().from(tickets)).toMatchObject([
      { ownerIdentityId: sender.identity.id, status: "TRANSFER_PENDING" }
    ]);
    await db
      .update(identities)
      .set({ verificationLevel: "SMS_CARRIER_VERIFIED" })
      .where(eq(identities.id, recipient.identity.id));
    const results = await Promise.all([accept(), accept()]);
    expect(results.filter((response) => response.ok)).toHaveLength(1);
    expect(
      await db.select().from(tickets).where(eq(tickets.ownerIdentityId, recipient.identity.id))
    ).toHaveLength(1);
  });
});

describe("Hosted primary checkout", () => {
  it("resumes cancelled checkout, then recovers a paid replacement from a lost create response", async () => {
    const { draw, changes, paid, db, create, webhook } = await venue();
    const { claim, status } = await draw();
    const first = await (await claim()).json();
    expect(create.mock.calls[0]![0].cancel_url).toBe(
      "https://tickets.example.invalid/?checkout=" + first.checkoutId + "&cancelled=1"
    );
    expect(await (await status(first.checkoutId)).json()).toMatchObject({ status: "PENDING" });
    expect(await (await claim()).json()).toEqual(first);
    expect(create).toHaveBeenCalledTimes(1);
    expect(await db.select().from(tickets)).toHaveLength(0);
    changes.status = "expired";
    expect((await webhook(first.checkoutId, "expired")).ok).toBe(true);
    create.mockRejectedValueOnce(new Error("Reply lost after session creation"));
    expect((await claim()).ok).toBe(false);
    const replacement = create.mock.calls[1]![0].client_reference_id!;
    expect(replacement).not.toBe(first.checkoutId);
    paid(replacement);
    expect((await webhook(first.checkoutId, "async_payment_failed")).ok).toBe(true);
    expect(await db.select().from(orders)).toHaveLength(0);
    const result = await Promise.all([webhook(replacement), webhook(replacement, "async_payment_succeeded")]);
    expect(result.every((response) => response.ok)).toBe(true);
    expect(await (await status(replacement)).json()).toMatchObject({ status: "PAID" });
    expect(create).toHaveBeenCalledTimes(2);
    expect(await db.select().from(orders)).toMatchObject([{ paymentIntentId: "pi_" + replacement }]);
    expect(await db.select().from(tickets)).toHaveLength(2);
  });

  it("requires an operator-controlled HTTPS origin without a path for Stripe returns", () => {
    for (const value of ["", "http://tickets.example.invalid", "https://tickets.example.invalid/path"]) {
      expect(() => new StripePaymentAdapter(randomUUID(), value)).toThrow(/WEB_ORIGIN/);
    }
  });
  it("rejects unresolved or unreferenced authorizations from other adapters", async () => {
    const charge = {
      amountCents: 1000,
      currency: "USD",
      identityId: "buyer",
      eventId: "event",
      idempotencyKey: randomUUID()
    };
    const response = (data: object) => async () => Response.json(data);
    for (const result of [
      { pspReference: "reference", resultCode: "Pending" },
      { resultCode: "Authorised" }
    ]) {
      const adyen = new AdyenPaymentAdapter({
        apiKey: randomUUID(),
        merchantAccount: "test",
        fetchImpl: response(result)
      });
      await expect(adyen.createPrimaryCharge(charge)).rejects.toThrow(/not confirmed/);
    }
    for (const result of [
      { status: 0 },
      { status: 0, rec_trade_id: "reference", payment_url: "https://example.invalid" }
    ]) {
      const tappay = new TapPayPaymentAdapter({
        partnerKey: randomUUID(),
        merchantId: "test",
        fetchImpl: response(result)
      });
      await expect(tappay.createPrimaryCharge(charge)).rejects.toThrow(/not confirmed/);
    }
  });

  it("disallows simulated charges on production sites outside the disposable sandbox", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DEMO_SANDBOX_MODE", "false");
    const payment = new MockPaymentAdapter();
    const input = {
      amountCents: 800,
      currency: "USD",
      identityId: "buyer",
      eventId: "show",
      idempotencyKey: randomUUID()
    };
    await expect(payment.createPrimaryCharge(input)).rejects.toThrow(/Simulated charges/);
    await expect(payment.chargeOffSession({ ...input, setupIntentId: "setup" })).rejects.toThrow(
      /Simulated charges/
    );
    expect(payment.charges.size).toBe(0);
  });

  it("requires confirmed funds, enforces ownership and issues once across concurrent signed callbacks and returns", async () => {
    const { draw, login, db, paid, webhook, changes, services, create, retrieve } = await venue();
    const { claim, status, identity } = await draw();
    const other = await login(randomUUID() + "@example.invalid");
    expect((await claim(other.sessionToken)).ok).toBe(false);
    expect(create).not.toHaveBeenCalled();
    const started = await claim();
    expect(started.status).toBe(202);
    const { checkoutId, checkoutUrl } = await started.json();
    expect(checkoutUrl).toContain(checkoutId);
    expect((await (await claim()).json()).checkoutId).toBe(checkoutId);
    expect(create).toHaveBeenCalledTimes(1);
    expect((await status(checkoutId, other.sessionToken)).ok).toBe(false);
    expect((await webhook(checkoutId, "completed", randomUUID())).ok).toBe(false);
    expect(retrieve).toHaveBeenCalledTimes(2);
    changes.status = "complete";
    await webhook(checkoutId);
    expect(await (await status(checkoutId)).json()).toEqual({ status: "PENDING", checkoutId });
    await expect(services.privacy.eraseIdentityGdpr({ identityId: identity.id })).rejects.toThrow(/pending/);
    const intent = paid(checkoutId);
    for (const bad of [
      { currency: "usd" },
      { amount_total: 1 },
      { client_reference_id: randomUUID() },
      { metadata: {} },
      { payment_intent: { ...intent, status: "processing" } },
      { payment_intent: { ...intent, amount_received: 1 } },
      { payment_intent: { ...intent, metadata: {} } }
    ]) {
      const previous = { ...changes };
      Object.assign(changes, bad);
      expect((await status(checkoutId)).ok).toBe(false);
      Object.keys(bad).forEach((key) => delete changes[key]);
      Object.assign(changes, previous);
    }
    expect(await db.select().from(orders)).toHaveLength(0);
    expect(await db.select().from(tickets)).toHaveLength(0);
    const results = await Promise.all([
      status(checkoutId),
      webhook(checkoutId, "async_payment_succeeded"),
      webhook(checkoutId)
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    changes.status = "expired";
    expect((await webhook(checkoutId, "expired")).ok).toBe(true);
    expect((await (await status(checkoutId)).json()).status).toBe("PAID");
    expect(await db.select().from(orders)).toMatchObject([
      { paymentIntentId: intent.id, totalChargedCents: 17600, status: "PAID" }
    ]);
    const issued = await db.select().from(tickets);
    expect(issued).toMatchObject([{ status: "ACTIVE" }, { status: "ACTIVE" }]);
    const ticket = issued[0]!;
    const listed = await services.exchange.listTicketInPool({
      ticketId: ticket.id,
      sellerIdentityId: identity.id
    });
    await services.exchange.withdrawListing({ listingId: listed.listing.id, sellerIdentityId: identity.id });
    const now = new Date(Date.now() + 86400000);
    const pass = await services.gate.issueLiveFairPass({
      ticketId: ticket.id,
      ownerIdentityId: identity.id,
      now
    });
    const scan = { token: pass.token, eventId: ticket.eventId, gateId: "Main", now };
    expect((await services.gate.checkInAtGate(scan)).admitted).toBe(true);
    expect(await services.gate.checkInAtGate(scan)).toMatchObject({
      admitted: false,
      reasonCode: "DUPLICATE_SCAN"
    });
  });

  it("reuses an interrupted creation, releases expired and failed sessions, and ignores stale or foreign callbacks", async () => {
    const { draw, db, create, changes, webhook, paid } = await venue();
    const { claim, status } = await draw();
    create.mockRejectedValueOnce(new Error("interrupted"));
    expect((await claim()).ok).toBe(false);
    const first = (await (await claim()).json()).checkoutId;
    expect(create.mock.calls[0]![1]).toEqual(create.mock.calls[1]![1]);
    changes.status = "expired";
    expect((await (await status(first)).json()).status).toBe("EXPIRED");
    changes.status = "open";
    const second = (await (await claim()).json()).checkoutId;
    expect(second).not.toBe(first);
    changes.status = "complete";
    await webhook(second, "async_payment_failed");
    expect((await (await status(second)).json()).status).toBe("FAILED");
    changes.status = "open";
    const third = (await (await claim()).json()).checkoutId;
    paid(second);
    await webhook(second);
    const foreign = await venue("other");
    await foreign.webhook(third);
    expect(foreign.retrieve).not.toHaveBeenCalled();
    expect(await db.select().from(tickets)).toHaveLength(0);
    paid(third);
    expect((await webhook(third)).ok).toBe(true);
    expect(await db.select().from(tickets)).toHaveLength(2);
  });

  it("issues a free allocation without a provider call and refuses a direct Stripe charge", async () => {
    const { draw, create, paymentAdapter } = await venue();
    const { claim } = await draw(0);
    expect((await claim()).status).toBe(201);
    expect(create).not.toHaveBeenCalled();
    await expect(paymentAdapter.createPrimaryCharge()).rejects.toThrow(/hosted checkout/);
  });
});

async function directVenue(price = 17600, maxTicketsPerIdentity = 1, fieldPrice = price) {
  const v = await venue();
  const { event, tiers } = await v.services.ticketing.createEvent({
    name: "Cup final", slug: "final", city: "Tokyo", venueName: "Stadium", allocation: "DIRECT",
    startsAt: new Date(Date.now() + 86400000), timeZone: "Asia/Tokyo", currency: "JPY",
    policyConfig: { ...POLICY_PRESETS.JP_ANTI_SCALP_ACT, maxTicketsPerIdentity, identityVerificationLevel: "EMAIL_ONLY" },
    tiers: [{ name: "Stand", totalCapacity: 1, faceValueCents: price }, { name: "Field", totalCapacity: 3, faceValueCents: fieldPrice }]
  });
  const login = () => v.login(randomUUID() + "@example.invalid");
  const one = await login(), two = await login();
  const body = { tierId: tiers[0]!.id, quantity: 1, currency: "JPY", amountCents: price, requestId: randomUUID() };
  const purchase = (token = one.sessionToken, overrides = {}) =>
    v.post("events/" + event.id + "/purchase", { ...body, ...overrides }, token);
  return { ...v, one, two, event, body, tiers, purchase };
}

describe("Direct admission", () => {
  it("reserves the requested quantity on one tier without blocking another buyer on a different tier", async () => {
    // Two field seats and one stand seat each match the simulated Checkout total.
    const v = await directVenue(17600, 3, 8800);
    const pair = { tierId: v.tiers[1]!.id, quantity: 2, amountCents: 2 * v.tiers[1]!.faceValueCents };
    expect((await v.purchase(undefined, pair)).status).toBe(202);
    const refused = await v.purchase(v.two.sessionToken, pair);
    expect(await refused.json()).toMatchObject({ error: expect.stringContaining("Not enough tickets") });
    expect((await v.purchase(v.two.sessionToken)).status).toBe(202);
    const [listing] = await v.services.ticketing.listEvents();
    expect(listing!.tiers.map(tier => tier.heldCount)).toEqual([1, 2]);
  });

  it("checks a buyer's unresolved payment across tiers even after the seat hold expires", async () => {
    const v = await directVenue();
    await v.purchase();
    await v.db.update(directSales).set({ expiresAt: new Date(Date.now() - 1000) });
    const retry = await v.purchase(undefined, { tierId: v.tiers[1]!.id, requestId: randomUUID() });
    expect(await retry.json()).toMatchObject({ error: "Check the existing payment in your wallet first." });
    expect((await v.purchase(v.two.sessionToken)).status).toBe(202);
  });

  it("polls pending sessions without a write transaction and sees a payment committed during the read", async () => {
    const v = await directVenue();
    const { checkoutId } = await (await v.purchase()).json();
    const poll = () => v.services.direct.status(checkoutId, v.one.identity.id);
    const transactions = vi.spyOn(v.db, "transaction");
    expect(await poll()).toMatchObject({ status: "PENDING", checkoutUrl: expect.any(String) });
    expect(transactions).not.toHaveBeenCalled();
    const retrieve = v.retrieve.getMockImplementation()!;
    v.retrieve.mockImplementationOnce(async session => {
      const stale = await retrieve(session);
      v.paid(checkoutId);
      expect((await v.webhook(checkoutId)).ok).toBe(true);
      return stale;
    });
    const updated = await poll();
    expect(updated).toMatchObject({ status: "PAID", orderId: expect.any(String) });
    expect(updated?.checkoutUrl).toBeUndefined();
  });

  it("binds a pending webhook after a lost create response without creating a second session", async () => {
    const v = await directVenue();
    v.create.mockRejectedValueOnce(new Error("Connection lost"));
    expect((await v.purchase()).ok).toBe(false);
    const [hold] = await v.db.select().from(directSales);
    expect(hold!.sessionId).toBeNull();
    expect((await v.webhook(hold!.id)).ok).toBe(true);
    expect(await v.db.select().from(directSales)).toMatchObject([{ sessionId: "cs_" + hold!.id }]);
    expect((await v.purchase()).status).toBe(202);
    expect(v.create).toHaveBeenCalledTimes(1);
  });

  it.each(["PAID", "REFUNDED"])("verifies racing requests separately but settles once for %s", async status => {
    const v = await directVenue();
    const { checkoutId } = await (await v.purchase()).json();
    const expired = status === "REFUNDED";
    if (expired) await v.db.update(directSales).set({ expiresAt: new Date(Date.now() - 1000) });
    const refund = vi.spyOn(v.paymentAdapter, "refundOriginalCharge")
      .mockResolvedValue({ status: "SUCCEEDED", refundId: randomUUID(), amountCents: 17600 });
    v.paid(checkoutId);
    const retrieve = v.retrieve.getMockImplementation()!;
    const transactions = vi.spyOn(v.db, "transaction");
    // Hold responses until all three requests have independently contacted the provider.
    let release!: () => void;
    const ready = new Promise<void>(resolve => { release = resolve; });
    v.retrieve.mockClear().mockImplementation(async session => {
      await ready;
      return retrieve(session);
    });
    const requests = Promise.all([
      v.services.direct.status(checkoutId, v.one.identity.id),
      v.webhook(checkoutId), v.webhook(checkoutId)
    ]);
    try {
      await vi.waitFor(() => expect(v.retrieve).toHaveBeenCalledTimes(3));
    } finally {
      release();
    }
    const [sale, first, replay] = await requests;
    expect(sale?.status).toBe(status);
    expect(first.ok && replay.ok).toBe(true);
    expect(transactions).toHaveBeenCalledTimes(1);
    expect(refund).toHaveBeenCalledTimes(expired ? 1 : 0);
    expect(await v.db.select().from(orders)).toHaveLength(expired ? 0 : 1);
    expect(await v.db.select().from(tickets)).toHaveLength(expired ? 0 : 1);
  });

  it("retries a lost refund response with the same key and never issues a late ticket", async () => {
    const v = await directVenue();
    const { checkoutId } = await (await v.purchase()).json();
    await v.db.update(directSales).set({ expiresAt: new Date(Date.now() - 1000) });
    v.paid(checkoutId);
    const refund = vi.spyOn(v.paymentAdapter, "refundOriginalCharge")
      .mockRejectedValueOnce(new Error("Lost response"))
      .mockResolvedValueOnce({ status: "SUCCEEDED", refundId: randomUUID(), amountCents: 17600 });
    const poll = () => v.services.direct.status(checkoutId, v.one.identity.id);
    await expect(poll()).rejects.toThrow("Lost response");
    expect(await poll()).toMatchObject({ status: "REFUNDED" });
    expect(refund).toHaveBeenCalledTimes(2);
    expect(refund.mock.calls[1]).toEqual(refund.mock.calls[0]);
    expect(await v.db.select().from(tickets)).toHaveLength(0);
  });

  it("locks the last ticket, rejects stale prices and lottery bypass, and replays a paid request exactly once", async () => {
    const v = await directVenue();
    const { purchase, one, two, body, tiers, event } = v;
    expect((await purchase(undefined, { amountCents: 1 })).ok).toBe(false);
    expect((await purchase(undefined, { quantity: 2 })).ok).toBe(false);
    expect((await v.post("events/" + event.id + "/lottery/entries",
      { tierId: body.tierId, requestedQuantity: 1 }, one.sessionToken)).ok).toBe(false);
    await expect(v.services.ticketing.runLotteryDraw({ eventId: event.id, publicBeacon: "beacon" })).rejects.toThrow();
    const attempts = await Promise.all([purchase(), purchase(two.sessionToken)]);
    expect(attempts.filter(r => r.ok)).toHaveLength(1);
    const first = attempts.findIndex(r => r.ok);
    const buyer = [one, two][first]!, other = [two, one][first]!;
    const { checkoutId } = await attempts[first]!.json();
    expect(checkoutId).toBeTruthy();
    expect((await v.services.ticketing.listEvents())[0]!.tiers[0]).toMatchObject({ heldCount: 1 });
    expect((await v.post("checkout/" + checkoutId + "/cancel", {}, other.sessionToken)).ok).toBe(false);
    expect((await purchase(buyer.sessionToken, { tierId: tiers[1]!.id })).ok).toBe(false);
    expect(await (await purchase(buyer.sessionToken)).json()).toMatchObject({ checkoutId, status: "PENDING" });
    expect(v.create).toHaveBeenCalledTimes(1);
    const join = () => v.post("events/" + event.id + "/waitlist", { tierId: body.tierId }, other.sessionToken);
    expect((await join()).ok).toBe(false);
    v.paid(checkoutId);
    const results = await Promise.all([v.webhook(checkoutId), v.webhook(checkoutId), purchase(buyer.sessionToken)]);
    expect(results.every(r => r.ok)).toBe(true);
    expect((await join()).ok).toBe(true);
    expect((await purchase(buyer.sessionToken, { requestId: randomUUID(), tierId: tiers[1]!.id })).ok).toBe(false);
    expect(await v.db.select().from(orders)).toHaveLength(1);
    expect(await v.db.select().from(tickets)).toHaveLength(1);
    const catalog = await v.services.ticketing.listEvents();
    expect(catalog[0]!.tiers.map(t => t.id)).toEqual(tiers.map(t => t.id));
  });

  it("releases cancelled and failed checkouts, expires inventory before the worker runs and refunds a late charge", async () => {
    const v = await directVenue();
    const { checkoutId } = await (await v.purchase()).json();
    const cancel = await v.post("checkout/" + checkoutId + "/cancel", {}, v.one.sessionToken);
    expect(await cancel.json()).toMatchObject({ status: "CANCELLED" });
    v.changes.status = "open";
    const failure = await (await v.purchase(undefined, { requestId: randomUUID() })).json();
    v.changes.status = "complete";
    expect((await v.webhook(failure.checkoutId, "async_payment_failed")).ok).toBe(true);
    v.changes.status = "open";
    const late = await (await v.purchase(undefined, { requestId: randomUUID() })).json();
    await v.db.update(directSales).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(directSales.id, late.checkoutId));
    const next = await (await v.purchase(v.two.sessionToken)).json();
    expect(next.status).toBe("PENDING");
    const refund = vi.spyOn(v.paymentAdapter, "refundOriginalCharge")
      .mockResolvedValueOnce({ status: "PENDING", refundId: randomUUID(), amountCents: 17600 })
      .mockResolvedValue({ status: "SUCCEEDED", refundId: randomUUID(), amountCents: 17600 });
    v.paid(late.checkoutId);
    expect((await v.webhook(late.checkoutId)).ok).toBe(true);
    expect(await v.db.select().from(tickets)).toHaveLength(0);
    await v.services.direct.sweep();
    await v.webhook(late.checkoutId);
    expect(refund).toHaveBeenCalledTimes(2);
    expect(refund.mock.calls[1]![0].existingRefundId).toBeTruthy();
    expect(await v.services.direct.status(late.checkoutId, v.one.identity.id)).toMatchObject({ status: "REFUNDED" });
    v.paid(next.checkoutId);
    expect((await v.webhook(next.checkoutId)).ok).toBe(true);
    expect(await v.db.select().from(tickets)).toMatchObject([{ ownerIdentityId: v.two.identity.id }]);
  });

  it("recovers an unbound session, expires it in the worker and accepts a fresh attempt by the same buyer", async () => {
    const v = await directVenue();
    v.create.mockRejectedValueOnce(new Error("Connection lost"));
    expect((await v.purchase()).ok).toBe(false);
    const [hold] = await v.db.select().from(directSales);
    expect(hold?.sessionId).toBeNull();
    const retry = await (await v.purchase()).json();
    expect(retry.checkoutId).toBe(hold?.id);
    await v.db.update(directSales).set({ expiresAt: new Date(Date.now() - 1000) });
    await v.services.direct.sweep();
    expect(await (await v.purchase()).json()).toMatchObject({ status: "EXPIRED" });
    v.changes.status = "open";
    const fresh = await (await v.purchase(undefined, { requestId: randomUUID() })).json();
    expect(fresh.status).toBe("PENDING");
    expect(fresh.checkoutId).not.toBe(hold?.id);
    expect(await v.db.select().from(tickets)).toHaveLength(0);
  });

  it("rechecks fan eligibility after checkout and flags an unsuccessful refund for review", async () => {
    const v = await directVenue();
    const { checkoutId } = await (await v.purchase()).json();
    await v.db.update(identities).set({ isBanned: true }).where(eq(identities.id, v.one.identity.id));
    const refund = vi.spyOn(v.paymentAdapter, "refundOriginalCharge")
      .mockResolvedValue({ status: "FAILED", amountCents: 17600, refundId: randomUUID() });
    v.paid(checkoutId);
    expect((await v.webhook(checkoutId)).ok).toBe(true);
    expect((await v.webhook(checkoutId)).ok).toBe(true);
    expect(refund).toHaveBeenCalledTimes(1);
    expect(await v.db.select().from(directSales)).toMatchObject([{ status: "REFUND_REVIEW" }]);
    expect(await v.db.select().from(tickets)).toHaveLength(0);
  });

  it("issues a free ticket once without contacting a provider", async () => {
    const v = await directVenue(0);
    const a = await (await v.purchase()).json();
    expect(a).toMatchObject({ status: "PAID", orderId: expect.any(String) });
    expect(await (await v.purchase()).json()).toEqual(a);
    expect(v.create).not.toHaveBeenCalled();
    expect(await v.db.select().from(tickets)).toHaveLength(1);
  });
});
