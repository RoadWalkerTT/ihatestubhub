import { randomUUID } from "node:crypto";
import type Stripe from "stripe";
import { afterEach, expect, it, vi } from "vitest";
import { POLICY_PRESETS } from "@ihatestubhub/core";
import { createApp } from "../app.js";
import { deliveryFromEnvironment } from "../adapters/code-delivery.js";
import { DefaultIdentityAdapter } from "../adapters/identity.js";
import { StripePaymentAdapter } from "../adapters/payment.js";
import { createDatabase, type DatabaseHandle } from "../db/client.js";
import { orders, pendingSettlements, tickets } from "../db/schema.js";
import { signStripeWebhookPayload } from "../services/webhook.service.js";

const handles: DatabaseHandle[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await Promise.all(handles.splice(0).map((handle) => handle.close()));
});

function account(company: string) {
  const origin = "https://" + company + ".example.invalid";
  const sessions = new Map<string, Stripe.Checkout.SessionCreateParams>();
  const paid = new Set<string>();
  const sessionId = (id: string) => "cs_" + company + "_" + id;
  const intentId = (id: string) => "pi_" + company + "_" + id;
  const create = vi.fn(async (body: Stripe.Checkout.SessionCreateParams) => {
    const id = sessionId(body.client_reference_id!);
    sessions.set(id, body);
    return { id };
  });
  const retrieve = vi.fn(async (id: string) => {
    const session = sessions.get(id)!;
    const price = session.line_items![0]!.price_data!;
    return {
      ...session,
      id,
      amount_total: price.unit_amount,
      currency: price.currency,
      url: "https://checkout.example.invalid/" + id,
      status: paid.has(id) ? "complete" : "open",
      payment_status: paid.has(id) ? "paid" : "unpaid",
      payment_intent: paid.has(id) ? {
        id: intentId(session.client_reference_id!),
        status: "succeeded",
        amount_received: price.unit_amount,
        currency: price.currency,
        metadata: session.payment_intent_data?.metadata
      } : null
    };
  });
  let receipt: (Stripe.RefundCreateParams & { id: string; status: string; currency: string }) | undefined;
  const refund = vi.fn(async (body: Stripe.RefundCreateParams) => {
    receipt = { ...body, id: "re_" + company + "_" + randomUUID(), status: "pending", currency: "usd" };
    return receipt;
  });
  const readRefund = vi.fn(async (id: string) => {
    if (!receipt || receipt.id !== id) throw new Error("Unknown account refund.");
    return receipt;
  });
  function completeRefund() {
    if (!receipt) throw new Error("No pending refund.");
    receipt.status = "succeeded";
    return receipt;
  }
  const client = {
    checkout: { sessions: { create, retrieve } },
    refunds: { create: refund, retrieve: readRefund }
  } as unknown as Stripe;
  function complete(checkoutId: string) {
    const id = sessionId(checkoutId);
    expect(sessions.get(id)?.success_url).toBe(origin + "/?checkout=" + checkoutId);
    paid.add(id);
    return { id, client_reference_id: checkoutId };
  }
  return {
    adapter: new StripePaymentAdapter(client, origin),
    complete, completeRefund, intentId, create, retrieve, refund, readRefund
  };
}

async function install(companyId: string, price: number) {
  const handle = await createDatabase({ companyId });
  handles.push(handle);
  const { db } = handle;
  const stripe = account(companyId);
  const webhookSecret = randomUUID();
  const endpoint = "https://mail.example.invalid/" + companyId;
  const relayToken = randomUUID();
  const inbox = new Map<string, string>();
  const { app, services } = createApp({
    db,
    webhookSecret,
    paymentAdapter: stripe.adapter,
    identityAdapter: new DefaultIdentityAdapter(randomUUID()),
    deliverCode: deliveryFromEnvironment({ OTP_DELIVERY_URL: endpoint, OTP_DELIVERY_TOKEN: relayToken })
  });
  const base = "/companies/" + companyId;
  const post = (path: string, data: object, token?: string) =>
    app.request(base + "/api/" + path, {
      method: "POST", body: JSON.stringify(data), headers: token ? { authorization: "Bearer " + token } : {}
    });
  const receive = (body: string, key = webhookSecret) =>
    app.request(base + "/webhooks/stripe", {
      method: "POST", body, headers: { "stripe-signature": signStripeWebhookPayload(body, key) }
    });
  const { event, tiers } = await services.ticketing.createEvent({
    name: companyId + " final", slug: "final", city: "London", venueName: "Stadium",
    startsAt: new Date(Date.now() + 86400000), allocation: "DIRECT", currency: "USD",
    policyConfig: {
      ...POLICY_PRESETS.STRICT_FACE_VALUE,
      identityVerificationLevel: "EMAIL_ONLY",
      delaySellerRefundUntilEventComplete: false
    },
    tiers: [{ name: "Stand", totalCapacity: 1, faceValueCents: price }]
  });
  return {
    db, stripe, webhookSecret, endpoint, relayToken, inbox, post, receive, price,
    eventId: event.id, tierId: tiers[0]!.id, exchange: services.exchange
  };
}

type Company = Awaited<ReturnType<typeof install>>;

async function login(site: Company, other: Company) {
  const email = randomUUID() + "@example.invalid";
  const response = await site.post("auth/fan/request", { email });
  expect(response.status).toBe(201);
  const challenge = await response.json() as { challengeId: string };
  expect(challenge).not.toHaveProperty("devPreviewCode");
  expect(other.inbox.has(email)).toBe(false);
  const input = { challengeId: challenge.challengeId, code: site.inbox.get(email) };
  expect((await other.post("auth/otp/verify", input)).status).toBe(400);
  const verified = await site.post("auth/otp/verify", input);
  expect(verified.status).toBe(200);
  const { sessionToken } = await verified.json() as { sessionToken: string };
  return sessionToken;
}

async function deliver(site: Company, other: Company, type: string, object: object) {
  const body = JSON.stringify({ id: randomUUID(), type, livemode: false, data: { object } });
  const snapshot = async (company: Company) => ({
    payments: await company.db.select().from(orders),
    settlements: await company.db.select().from(pendingSettlements),
    reads: company.stripe.retrieve.mock.calls.length,
    refundReads: company.stripe.readRefund.mock.calls.length
  });
  const before = await snapshot(site);
  const otherBefore = await snapshot(other);
  // A misrouted delivery fails signature validation. An unrelated event signed for
  // the receiving endpoint is acknowledged without consulting that account.
  expect((await site.receive(body, other.webhookSecret)).status).toBe(400);
  expect((await other.receive(body, site.webhookSecret)).status).toBe(400);
  expect((await other.receive(body)).status).toBe(200);
  expect(await snapshot(site)).toEqual(before);
  expect((await site.receive(body)).status).toBe(200);
  expect((await site.receive(body)).status).toBe(200);
  expect(await snapshot(other)).toEqual(otherBefore);
}

it("keeps sign-in mail, Stripe checkouts and seller refunds separate across company sites", async () => {
  vi.stubEnv("NODE_ENV", "production");
  const north = await install("north", 5000);
  const south = await install("south", 7000);
  const sites = [north, south];
  const relay = vi.fn(async (url: URL, init: RequestInit) => {
    const site = sites.find((s) => s.endpoint === url.href);
    if (!site || new Headers(init.headers).get("authorization") !== "Bearer " + site.relayToken)
      return new Response(null, { status: 403 });
    const { email, code } = JSON.parse(String(init.body));
    site.inbox.set(email, code);
    return new Response(null, { status: 202 });
  });
  vi.stubGlobal("fetch", relay);

  const requestId = randomUUID();
  const sales = await Promise.all(sites.map(async (site, i) => {
    const other = sites[1 - i]!;
    const seller = await login(site, other);
    const buyer = await login(site, other);
    const purchase = await site.post("events/" + site.eventId + "/purchase", {
      tierId: site.tierId, quantity: 1, currency: "USD", amountCents: site.price, requestId
    }, seller);
    expect(purchase.status).toBe(202);
    const { checkoutId } = await purchase.json() as { checkoutId: string };
    return { site, other, seller, buyer, checkoutId, session: site.stripe.complete(checkoutId) };
  }));
  expect(relay).toHaveBeenCalledTimes(4);
  for (const site of sites) expect(site.inbox.size).toBe(2);

  for (const { site, other, checkoutId, session } of sales) {
    expect(await site.db.select().from(orders)).toHaveLength(0);
    await deliver(site, other, "checkout.session.completed", session);
    expect(await site.db.select().from(orders)).toMatchObject([{
      eventId: site.eventId, totalChargedCents: site.price, paymentIntentId: site.stripe.intentId(checkoutId)
    }]);
  }

  for (const { site, other, seller, buyer, checkoutId } of sales) {
    const issued = await site.db.select().from(tickets);
    expect(issued).toMatchObject([{ eventId: site.eventId, status: "ACTIVE" }]);
    const join = await site.post("events/" + site.eventId + "/waitlist", { tierId: site.tierId }, buyer);
    expect(join.ok).toBe(true);
    const { waitlistEntry } = await join.json() as { waitlistEntry: { id: string } };
    const listed = await site.post("exchange/listings", { ticketId: issued[0]!.id }, seller);
    expect(listed.status).toBe(201);
    const claim = await site.post("waitlist/" + waitlistEntry.id + "/claim", {}, buyer);
    expect(claim.status).toBe(202);
    const claimBody = await claim.json() as { checkoutId: string };
    const session = site.stripe.complete(claimBody.checkoutId);
    await deliver(site, other, "checkout.session.completed", session);
    await site.exchange.processDueSettlements(new Date(Date.now() + 60000));
    expect(site.stripe.refund).toHaveBeenCalledTimes(1);
    expect(site.stripe.refund).toHaveBeenCalledWith(
      expect.objectContaining({ amount: site.price, payment_intent: site.stripe.intentId(checkoutId) }),
      expect.objectContaining({ idempotencyKey: expect.stringMatching(/^exchange-refund:/) })
    );
    expect(await site.db.select().from(pendingSettlements)).toMatchObject([
      { eventId: site.eventId, status: "HELD", settlementRefId: expect.stringMatching(/^re_/) }
    ]);
  }

  for (const { site, other } of sales) {
    const receipt = site.stripe.completeRefund();
    await deliver(site, other, "refund.updated", receipt);
    expect(site.stripe.readRefund).toHaveBeenCalledWith(receipt.id);
    expect(await site.db.select().from(pendingSettlements)).toMatchObject([
      { status: "RELEASED", amountCents: site.price, settlementRefId: receipt.id }
    ]);
    expect(site.stripe.create).toHaveBeenCalledTimes(2);
    expect(site.stripe.refund).toHaveBeenCalledTimes(1);
    expect(await site.db.select().from(orders)).toHaveLength(2);
    const issued = await site.db.select().from(tickets);
    expect(issued).toHaveLength(2);
    expect(issued.filter((ticket) => ticket.status === "ACTIVE")).toHaveLength(1);
  }
}, 30000);
