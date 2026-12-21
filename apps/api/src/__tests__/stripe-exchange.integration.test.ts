import { randomUUID } from "node:crypto";
import type Stripe from "stripe";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POLICY_PRESETS } from "@ihatestubhub/core";
import { createApp } from "../app.js";
import { StripePaymentAdapter } from "../adapters/payment.js";
import { StripeCheckout } from "../adapters/stripe-checkout.js";
import { DefaultIdentityAdapter } from "../adapters/identity.js";
import { createDatabase, type DatabaseHandle } from "../db/client.js";
import {
  exchangeListings,
  exchangePayments,
  orders,
  pendingSettlements,
  tickets,
  waitlistEntries
} from "../db/schema.js";
import { provisionOperator } from "../services/staff.service.js";
import { readWallet } from "../services/wallet.js";
import { signStripeWebhookPayload } from "../services/webhook.service.js";

let store: DatabaseHandle;
afterEach(async () => {
  await store?.close();
});

function provider() {
  const sessions = new Map<string, Record<string, any>>();
  const refunds = new Map<string, Record<string, any>>();
  let intent: Record<string, any> = {};
  const behavior = { confirm: "succeeded", expire: true, refund: "succeeded", loseConfirm: false };
  const create = vi.fn(async (body: Stripe.Checkout.SessionCreateParams) => {
    const id = "cs_" + body.client_reference_id;
    if (!sessions.has(id))
      sessions.set(id, {
        ...body,
        id,
        url: "https://checkout.example.invalid/" + id,
        status: "open",
        payment_status: "unpaid",
        amount_total: body.line_items?.[0]?.price_data?.unit_amount,
        currency: "usd"
      });
    return { id };
  });
  const expire = vi.fn(async (id: string) => {
    const session = sessions.get(id)!;
    if (!behavior.expire || session.status !== "open") throw new Error("Expiry lost race");
    session.status = "expired";
  });
  const confirm = vi.fn(async (id: string) => {
    expect(id).toBe(intent.id);
    intent.status = behavior.confirm;
    intent.amount_received = intent.amount;
    if (behavior.loseConfirm) throw new Error("Connection lost");
  });
  const charge = vi.fn(async (body: Stripe.PaymentIntentCreateParams) => {
    intent = { ...body, id: "pi_" + randomUUID(), status: "requires_confirmation" };
    return intent;
  });
  const refund = vi.fn(async (body: Stripe.RefundCreateParams, options: Stripe.RequestOptions) => {
    const key = options.idempotencyKey!;
    if (!refunds.has(key))
      refunds.set(key, { ...body, currency: "usd", id: "re_" + randomUUID(), status: behavior.refund });
    return refunds.get(key);
  });
  const retrieveRefund = vi.fn(async (id: string) => [...refunds.values()].find((r) => r.id === id));
  const client = {
    customers: { create: async () => ({ id: "customer" }) },
    checkout: { sessions: { create, retrieve: async (id: string) => sessions.get(id), expire } },
    setupIntents: {
      retrieve: async (id: string) =>
        [...sessions.values()].find((s) => s.setup_intent?.id === id)?.setup_intent
    },
    paymentIntents: {
      create: charge,
      retrieve: async () => intent,
      confirm,
      cancel: async () => {
        intent.status = "canceled";
      }
    },
    refunds: { create: refund, retrieve: retrieveRefund }
  } as unknown as Stripe;
  const adapter = new StripePaymentAdapter(randomUUID(), "https://example.invalid");
  Object.assign(adapter, {
    stripe: client,
    hostedCheckout: new StripeCheckout(client, "https://example.invalid")
  });
  function complete(id: string) {
    const session = sessions.get("cs_" + id)!;
    session.status = "complete";
    if (session.mode === "setup") {
      session.setup_intent = {
        id: "seti_" + id,
        status: "succeeded",
        customer: "customer",
        payment_method: "pm",
        usage: "off_session",
        metadata: session.setup_intent_data.metadata
      };
    } else {
      session.payment_status = "paid";
      session.payment_intent = {
        id: "pi_" + id,
        status: "succeeded",
        amount_received: session.amount_total,
        currency: "usd",
        metadata: session.payment_intent_data.metadata
      };
    }
    return session;
  }
  return {
    adapter,
    complete,
    behavior,
    sessions,
    create,
    expire,
    charge,
    confirm,
    refund,
    refunds,
    retrieveRefund,
    update: (status: string) => {
      intent.status = status;
    }
  };
}

async function setup(deferred = false) {
  store = await createDatabase();
  const { db } = store;
  const stripe = provider();
  const secret = randomUUID();
  const { services, app } = createApp({
    db,
    paymentAdapter: stripe.adapter,
    identityAdapter: new DefaultIdentityAdapter(randomUUID()),
    webhookSecret: secret
  });
  const { ticketing, auth, exchange } = services;
  async function account(n: number) {
    const identity = await ticketing.registerIdentity({
      email: randomUUID() + "@example.invalid",
      displayName: "Fan",
      phoneNumber: "+1415882000" + n
    });
    const token = (await auth.mintSession(identity.id)).sessionToken;
    const post = (path: string, data: object = {}) =>
      app.request("/api/" + path, {
        method: "POST",
        headers: { authorization: "Bearer " + token },
        body: JSON.stringify(data)
      });
    return { ...identity, post, status: (id: string) => post("checkout/" + id + "/status") };
  }
  const seller = await account(1),
    buyer = await account(2),
    other = await account(3);
  const { event, tiers } = await ticketing.createEvent({
    name: "Test show",
    slug: "test",
    city: "Atlanta",
    venueName: "Hall",
    startsAt: new Date(Date.now() + 86400000),
    policyConfig: { ...POLICY_PRESETS.STRICT_FACE_VALUE, delaySellerRefundUntilEventComplete: deferred },
    currency: "USD",
    tiers: [{ name: "GA", faceValueCents: 5000, totalCapacity: 1 }]
  });
  const tierId = tiers[0]!.id;
  const lottery = await ticketing.enterLottery({
    identityId: seller.id,
    eventId: event.id,
    tierId,
    requestedQuantity: 1
  });
  await ticketing.runLotteryDraw({ eventId: event.id, publicBeacon: "public-draw" });
  const { checkoutId } = await (await seller.post("lottery/" + lottery.id + "/claim")).json();
  stripe.complete(checkoutId);
  expect((await seller.status(checkoutId)).status).toBe(200);
  const ticket = (await db.select().from(tickets))[0]!;
  const webhook = (id: string, kind = "completed") => {
    const body = JSON.stringify({
      id: randomUUID(),
      type: "checkout.session." + kind,
      data: { object: { id: "cs_" + id, client_reference_id: id } }
    });
    return app.request("/webhooks/stripe", {
      method: "POST",
      body,
      headers: { "stripe-signature": signStripeWebhookPayload(body, secret) }
    });
  };
  const refundEvent = (refund: Record<string, any>, key = secret) => {
    const body = JSON.stringify({ id: randomUUID(), type: "refund.updated", data: { object: refund } });
    return app.request("/webhooks/stripe", {
      method: "POST",
      body,
      headers: { "stripe-signature": signStripeWebhookPayload(body, key) }
    });
  };
  const join = (actor = buyer, extra: object = {}) =>
    actor.post("events/" + event.id + "/waitlist", { tierId, ...extra });
  const list = () => seller.post("exchange/listings", { ticketId: ticket.id, requestedPriceCents: 4500 });
  const auto = async () => {
    const res = await join(buyer, { autoBuy: true, autoBuyMaxCents: 5000 });
    expect(res.status).toBe(202);
    return (await res.json()).checkoutId as string;
  };
  const manual = async () => {
    const { waitlistEntry } = await (await join()).json();
    expect((await list()).status).toBe(201);
    const path = "waitlist/" + waitlistEntry.id + "/claim";
    expect((await other.post(path)).ok).toBe(false);
    const checkout = await buyer.post(path);
    expect(checkout.status).toBe(202);
    return { id: (await checkout.json()).checkoutId as string, path };
  };
  async function admin() {
    const operator = await provisionOperator(db, "admin@example.invalid", "ORGANIZER_ADMIN");
    const headers = { authorization: "Bearer " + (await auth.mintSession(operator.id)).sessionToken };
    const base = "/api/organizer/payments";
    return {
      list: async (view = "open") => (await app.request(base + "?view=" + view, { headers })).json(),
      check: (kind: string, id: string) =>
        app.request(base + "/" + kind + "/" + id + "/recheck", { headers, method: "POST" })
    };
  }
  const later = (minutes: number) => new Date(Date.now() + minutes * 60000);
  return {
    db,
    stripe,
    services,
    exchange,
    seller,
    buyer,
    other,
    ticket,
    webhook,
    refundEvent,
    join,
    list,
    auto,
    manual,
    admin,
    later
  };
}

describe("Stripe exchange", () => {
  it("only inspects existing automatic intents and never confirms, cancels or activates consent", async () => {
    const { admin, auto, stripe, list, webhook, db } = await setup();
    const dashboard = await admin();
    const setupId = await auto();
    await list();
    stripe.complete(setupId);
    expect((await dashboard.check("SETUP", setupId)).status).toBe(409);
    expect(stripe.charge).not.toHaveBeenCalled();
    stripe.behavior.confirm = "processing";
    await webhook(setupId);
    const { items } = await dashboard.list();
    expect(items).toMatchObject([{ kind: "AUTO", status: "PENDING", canRecheck: true }]);
    const check = () => dashboard.check("AUTO", items[0].id);
    for (const state of ["requires_confirmation", "requires_action", "requires_payment_method"]) {
      stripe.update(state);
      expect(await (await check()).json()).toEqual({ outcome: "CHECKED", after: "PENDING" });
    }
    stripe.update("succeeded");
    expect(await (await check()).json()).toEqual({ outcome: "CHECKED", after: "PAID" });
    expect(stripe.charge).toHaveBeenCalledTimes(1);
    expect(stripe.confirm).toHaveBeenCalledTimes(1);
    expect(await db.select().from(orders)).toHaveLength(2);
    expect(stripe.refund).not.toHaveBeenCalled();
  });

  it("retries failed ticket reissue and only reads refunds already bound to a provider ID", async () => {
    const { admin, manual, stripe, db, exchange, later } = await setup();
    const dashboard = await admin();
    const { id } = await manual();
    stripe.complete(id);
    await db.update(tickets).set({ status: "ACTIVE" });
    expect(await (await dashboard.check("MANUAL", id)).json()).toEqual({
      outcome: "ERROR",
      after: "FULFILLMENT_FAILED"
    });
    expect((await dashboard.list("fulfillment")).items).toMatchObject([{ kind: "MANUAL", id }]);
    await db.update(tickets).set({ status: "MATCHING_LOCKED" });
    expect(await (await dashboard.check("MANUAL", id)).json()).toEqual({ outcome: "CHECKED", after: "PAID" });
    expect(stripe.expire).not.toHaveBeenCalled();
    expect(stripe.refund).not.toHaveBeenCalled();
    const [refund] = (await dashboard.list("refunds")).items;
    const check = () => dashboard.check("REFUND", refund.id);
    expect(refund).toMatchObject({ status: "REFUND_PENDING", canRecheck: false });
    expect((await check()).status).toBe(409);
    stripe.behavior.refund = "failed";
    await exchange.processDueSettlements(later(1));
    expect((await dashboard.list("refunds")).items).toMatchObject([
      { status: "REFUND_REVIEW", canRecheck: true }
    ]);
    const record = [...stripe.refunds.values()][0]!;
    record.status = "succeeded";
    record.amount = 1;
    expect(await (await check()).json()).toEqual({ outcome: "ERROR", after: "REFUND_REVIEW" });
    record.amount = 4500;
    expect(await (await check()).json()).toEqual({ outcome: "CHECKED", after: "RELEASED" });
    expect((await check()).status).toBe(409);
    expect((await dashboard.list()).items).toEqual([]);
    expect(stripe.refund).toHaveBeenCalledTimes(1);
    expect(stripe.retrieveRefund).toHaveBeenCalledTimes(2);
    expect(await db.select().from(orders)).toHaveLength(2);
  });

  it("reserves one seat until verified, swaps once, and recovers a pending refund without a second create", async () => {
    const { db, stripe, buyer, other, seller, manual, webhook, exchange, later } = await setup();
    const { id, path } = await manual();
    expect((await (await buyer.post(path)).json()).checkoutId).toBe(id);
    expect((await other.status(id)).ok).toBe(false);
    expect((await readWallet(db, buyer)).exchange).toMatchObject([{ amount: 4500, status: "PENDING" }]);
    expect((await webhook(id)).status).toBe(200);
    expect(await db.select().from(orders)).toHaveLength(1);
    expect(await db.select().from(tickets)).toMatchObject([{ status: "MATCHING_LOCKED" }]);
    expect(stripe.refund).not.toHaveBeenCalled();
    const session = stripe.complete(id);
    session.amount_total = 1;
    expect((await buyer.status(id)).ok).toBe(false);
    session.amount_total = 4500;
    const responses = await Promise.all([buyer.status(id), webhook(id), webhook(id)]);
    expect(responses.map((r) => r.status)).toEqual([200, 200, 200]);
    expect((await readWallet(db, buyer)).tickets).toMatchObject([{ status: "ACTIVE" }]);
    expect((await readWallet(db, seller)).tickets).toMatchObject([{ status: "TRANSFERRED_OUT" }]);
    expect(await db.select().from(orders)).toHaveLength(2);
    expect(await db.select().from(pendingSettlements)).toMatchObject([{ status: "HELD", amountCents: 4500 }]);
    stripe.behavior.refund = "pending";
    await Promise.all([exchange.processDueSettlements(later(1)), exchange.processDueSettlements(later(1))]);
    expect(stripe.refund).toHaveBeenCalledTimes(1);
    const refund = [...stripe.refunds.values()][0]!;
    expect(refund.amount).toBe(4500);
    expect(refund.payment_intent).toBe(
      (await db.select().from(orders)).find((row) => row.orderType === "PRIMARY")!.paymentIntentId
    );
    expect((await readWallet(db, seller)).refunds[0]?.status).toBe("HELD");
    refund.status = "succeeded";
    expect(await exchange.processDueSettlements(later(3))).toEqual({ releasedCount: 1 });
    await exchange.processDueSettlements(later(6));
    expect(stripe.refund).toHaveBeenCalledTimes(1);
    expect(stripe.retrieveRefund).toHaveBeenCalledTimes(1);
    expect((await readWallet(db, seller)).refunds[0]?.status).toBe("RELEASED");
  });

  it("separates scheduled refunds and prevents rechecks on a disputed refund with a provider ID", async () => {
    const { db, admin, manual, stripe, buyer, exchange, later } = await setup(true);
    const dashboard = await admin();
    const { id } = await manual();
    stripe.complete(id);
    await buyer.status(id);
    expect((await dashboard.list("refunds")).items).toEqual([]);
    expect((await dashboard.list("all")).items).toContainEqual(
      expect.objectContaining({ kind: "REFUND", status: "SCHEDULED", canRecheck: false })
    );
    stripe.behavior.refund = "pending";
    await exchange.processDueSettlements(later(3 * 1440));
    await db.update(pendingSettlements).set({ status: "FROZEN_DISPUTE" });
    const [frozen] = (await dashboard.list("refunds")).items;
    expect(frozen).toMatchObject({ status: "FROZEN_DISPUTE", canRecheck: false });
    expect((await dashboard.check("REFUND", frozen.id)).status).toBe(409);
    expect(stripe.refund).toHaveBeenCalledTimes(1);
    expect(stripe.retrieveRefund).not.toHaveBeenCalled();
  });

  it("recovers a lost refund response through signed events and stops blind retries after 23 hours", async () => {
    const { db, stripe, manual, buyer, exchange, later, refundEvent, admin } = await setup();
    const { id } = await manual();
    stripe.complete(id);
    await buyer.status(id);
    const create = stripe.refund.getMockImplementation()!;
    stripe.refund.mockImplementationOnce(async (body, options) => {
      await create(body, options);
      throw new Error("Lost refund response");
    });
    await exchange.processDueSettlements(later(1));
    const refund = [...stripe.refunds.values()][0]!;
    expect(await db.select().from(pendingSettlements)).toMatchObject([
      { status: "HELD", settlementRefId: null }
    ]);
    await exchange.processDueSettlements(later(24 * 60));
    expect(await db.select().from(pendingSettlements)).toMatchObject([{ status: "REFUND_REVIEW" }]);
    const dashboard = await admin();
    const [review] = (await dashboard.list("refunds")).items;
    expect(review).toMatchObject({ status: "REFUND_REVIEW", canRecheck: false });
    expect((await dashboard.check("REFUND", review.id)).status).toBe(409);
    expect(stripe.retrieveRefund).not.toHaveBeenCalled();
    expect((await refundEvent(refund, randomUUID())).ok).toBe(false);
    refund.amount = 1;
    expect((await refundEvent(refund)).ok).toBe(false);
    refund.amount = 4500;
    expect((await refundEvent(refund)).ok).toBe(true);
    expect((await refundEvent(refund)).ok).toBe(true);
    expect(await db.select().from(pendingSettlements)).toMatchObject([
      { status: "RELEASED", settlementRefId: refund.id }
    ]);
    expect(stripe.refund).toHaveBeenCalledTimes(1);
  });

  it("releases an unbound hold after an outage without opening a new checkout", async () => {
    const { db, stripe, exchange, buyer, other, join, list, later } = await setup();
    const { waitlistEntry } = await (await join()).json();
    await join(other);
    await list();
    stripe.create.mockRejectedValueOnce(new Error("unavailable"));
    expect((await buyer.post("waitlist/" + waitlistEntry.id + "/claim")).ok).toBe(false);
    expect((await readWallet(db, other)).offers).toHaveLength(0);
    const before = stripe.create.mock.calls.length;
    await exchange.expireStaleOffers(later(16));
    expect(stripe.create).toHaveBeenCalledTimes(before);
    expect((await readWallet(db, other)).offers).toHaveLength(1);
    expect(await db.select().from(orders)).toHaveLength(1);
  });

  it("waits for provider expiry before rematching, and ignores callbacks for a previous buyer", async () => {
    const { db, stripe, exchange, other, join, manual, later, webhook } = await setup();
    const { id } = await manual();
    await join(other);
    stripe.behavior.expire = false;
    await exchange.expireStaleOffers(later(16));
    expect(stripe.expire).toHaveBeenCalled();
    expect((await readWallet(db, other)).offers).toHaveLength(0);
    stripe.behavior.expire = true;
    const result = await exchange.expireStaleOffers(later(17));
    expect(result).toMatchObject({ expiredCount: 1, rematchedCount: 1 });
    expect((await readWallet(db, other)).offers).toHaveLength(1);
    await webhook(id);
    expect(await db.select().from(orders)).toHaveLength(1);
  });

  it("honors money received during expiry and moves a failed refund to review", async () => {
    const { db, stripe, exchange, manual, later } = await setup();
    const { id } = await manual();
    stripe.complete(id);
    await exchange.expireStaleOffers(later(16));
    expect(await db.select().from(exchangeListings)).toMatchObject([{ status: "SOLD" }]);
    stripe.behavior.refund = "failed";
    await exchange.processDueSettlements(later(17));
    await exchange.processDueSettlements(later(20));
    expect(stripe.refund).toHaveBeenCalledTimes(1);
    expect(await db.select().from(pendingSettlements)).toMatchObject([{ status: "REFUND_REVIEW" }]);
  });

  it("requires a price cap, validates setup, and allows only the owner to cancel before matching", async () => {
    const { db, stripe, buyer, other, join, auto, list, webhook } = await setup();
    expect((await join(buyer, { autoBuy: true })).ok).toBe(false);
    expect((await join(buyer, { autoBuy: true, autoBuyMaxCents: 1 })).ok).toBe(false);
    const id = await auto();
    expect(await auto()).toBe(id);
    const session = stripe.complete(id);
    session.setup_intent.customer = "other";
    expect((await webhook(id)).ok).toBe(false);
    expect(await db.select().from(waitlistEntries)).toMatchObject([{ status: "SETUP_PENDING" }]);
    session.setup_intent.customer = "customer";
    expect((await (await buyer.status(id)).json()).status).toBe("READY");
    const entry = (await readWallet(db, buyer)).exchange[0]!;
    const cancel = "waitlist/" + entry.waitlistId + "/cancel";
    expect((await other.post(cancel)).ok).toBe(false);
    expect((await buyer.post(cancel)).ok).toBe(true);
    await webhook(id);
    expect((await list()).ok).toBe(true);
    expect(stripe.charge).not.toHaveBeenCalled();
    expect(await db.select().from(exchangeListings)).toMatchObject([{ status: "OPEN" }]);
  });

  it("confirms one stored payment even after a lost response and a delayed result", async () => {
    const { db, stripe, exchange, auto, list, later, webhook, buyer } = await setup(true);
    const setupId = await auto();
    await list();
    expect(stripe.charge).not.toHaveBeenCalled();
    stripe.complete(setupId);
    stripe.behavior.confirm = "processing";
    stripe.behavior.loseConfirm = true;
    expect((await webhook(setupId)).ok).toBe(true);
    expect(stripe.charge).toHaveBeenCalledTimes(1);
    expect(stripe.charge.mock.calls[0]![0]).toMatchObject({
      amount: 4500,
      currency: "usd",
      payment_method: "pm",
      customer: "customer"
    });
    expect(stripe.confirm).toHaveBeenCalledTimes(1);
    expect(await db.select().from(exchangeListings)).toMatchObject([{ status: "CHECKOUT" }]);
    const active = (await readWallet(db, buyer)).exchange[0]!;
    expect((await buyer.post("waitlist/" + active.waitlistId + "/cancel")).ok).toBe(false);
    await exchange.expireStaleOffers(later(20));
    expect(await db.select().from(tickets)).toHaveLength(1);
    stripe.update("succeeded");
    await Promise.all([exchange.expireStaleOffers(later(21)), buyer.status(active.id)]);
    expect(stripe.confirm).toHaveBeenCalledTimes(1);
    expect(await db.select().from(exchangePayments)).toHaveLength(2);
    expect(await db.select().from(orders)).toHaveLength(2);
    expect((await readWallet(db, buyer)).tickets).toHaveLength(1);
    expect((await exchange.processDueSettlements(later(22))).releasedCount).toBe(0);
    expect((await exchange.processDueSettlements(later(3 * 1440))).releasedCount).toBe(1);
  });

  it("does not retry a never-confirmed automatic charge after the hold deadline", async () => {
    const { db, stripe, exchange, auto, list, later, webhook } = await setup();
    const setupId = await auto();
    stripe.complete(setupId);
    await webhook(setupId);
    stripe.behavior.confirm = "requires_confirmation";
    await list();
    expect(stripe.confirm).toHaveBeenCalledTimes(1);
    await exchange.expireStaleOffers(later(16));
    expect(stripe.confirm).toHaveBeenCalledTimes(1);
    expect(await db.select().from(orders)).toHaveLength(1);
    expect(await db.select().from(exchangeListings)).toMatchObject([{ status: "OPEN" }]);
  });

  it("cancels a declined automatic intent before the next fan receives an offer", async () => {
    const { db, stripe, exchange, auto, list, later, webhook, join, other } = await setup();
    const setupId = await auto();
    stripe.complete(setupId);
    await webhook(setupId);
    await join(other);
    stripe.behavior.confirm = "requires_action";
    await list();
    await exchange.expireStaleOffers(later(1));
    expect(await db.select().from(orders)).toHaveLength(1);
    expect((await readWallet(db, other)).offers).toHaveLength(1);
    expect(stripe.refund).not.toHaveBeenCalled();
  });
});
