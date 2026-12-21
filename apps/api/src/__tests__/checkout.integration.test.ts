import { randomUUID } from "node:crypto";
import type Stripe from "stripe";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POLICY_PRESETS } from "@ihatestubhub/core";
import { createApp } from "../app.js";
import { DefaultIdentityAdapter } from "../adapters/identity.js";
import { MockPaymentAdapter, StripePaymentAdapter } from "../adapters/payment.js";
import { AdyenPaymentAdapter } from "../adapters/adyen.js";
import { TapPayPaymentAdapter } from "../adapters/tappay.js";
import { StripeCheckout } from "../adapters/stripe-checkout.js";
import { createDatabase, type DatabaseHandle } from "../db/client.js";
import { authChallenges, identities, orders, tickets } from "../db/schema.js";
import { provisionOperator } from "../services/staff.service.js";
import { signStripeWebhookPayload } from "../services/webhook.service.js";

const handles: DatabaseHandle[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  while (handles.length) await handles.pop()!.close();
});

async function venue(company = "venue") {
  const handle = await createDatabase({ companyId: company });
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
  const paymentAdapter = Object.assign(
    new StripePaymentAdapter(randomUUID(), "https://tickets.example.invalid"),
    {
      hostedCheckout: new StripeCheckout(
        { checkout: { sessions: { create, retrieve } } } as unknown as Stripe,
        "https://tickets.example.invalid"
      )
    }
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
  async function draw(price = 8800) {
    const { identity, sessionToken } = await login(randomUUID() + "@example.invalid");
    const { event, tiers } = await services.ticketing.createEvent({
      name: "Test",
      slug: "event",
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
    post,
    db,
    request,
    login,
    draw,
    changes,
    paid,
    create,
    retrieve,
    webhook,
    services,
    paymentAdapter
  };
}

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

describe("Hosted primary checkout", () => {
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
      ticketId: ticket.id, ownerIdentityId: identity.id, now
    });
    const scan = { token: pass.token, eventId: ticket.eventId, gateId: "Main", now };
    expect((await services.gate.checkInAtGate(scan)).admitted).toBe(true);
    expect(await services.gate.checkInAtGate(scan)).toMatchObject({ admitted: false, reasonCode: "DUPLICATE_SCAN" });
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
