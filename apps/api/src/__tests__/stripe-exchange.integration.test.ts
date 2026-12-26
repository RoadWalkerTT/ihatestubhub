import { randomUUID } from "node:crypto";
import Stripe from "stripe";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { exchangeCloseTimeMs, POLICY_PRESETS } from "@ihatestubhub/core";
import { createApp } from "../app.js";
import { StripePaymentAdapter } from "../adapters/payment.js";
import { DefaultIdentityAdapter } from "../adapters/identity.js";
import { createMemoryDatabaseFactory, type DatabaseHandle } from "../db/client.js";
import {
  exchangeListings,
  exchangePayments,
  events,
  identities,
  ticketAuditEvents,
  orders,
  pendingSettlements,
  pendingStripeDisputes,
  tickets,
  waitlistEntries
} from "../db/schema.js";
import { provisionOperator } from "../services/staff.service.js";
import { readWallet } from "../services/wallet.js";
import { signStripeWebhookPayload } from "../services/webhook.service.js";

const checkoutBody = z.object({ checkoutId: z.string().min(1) });
const waitlistBody = z.object({ waitlistEntry: z.object({ id: z.string().min(1) }) });
const paymentsBody = z.object({ items: z.array(z.unknown()) });
const paymentRow = z.object({ id: z.string().min(1) });

let store: DatabaseHandle;
let freshDatabase: Awaited<ReturnType<typeof createMemoryDatabaseFactory>>;
beforeAll(async () => { freshDatabase = await createMemoryDatabaseFactory(); });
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
  const retrieveSession = vi.fn(async (id: string) => sessions.get(id));
  const retrieveIntent = vi.fn(async () => intent);
  const client = {
    customers: { create: async () => ({ id: "customer" }) },
    checkout: { sessions: { create, retrieve: retrieveSession, expire } },
    setupIntents: {
      retrieve: async (id: string) =>
        [...sessions.values()].find((s) => s.setup_intent?.id === id)?.setup_intent
    },
    paymentIntents: {
      create: charge,
      retrieve: retrieveIntent,
      confirm,
      cancel: async () => {
        intent.status = "canceled";
      }
    },
    refunds: { create: refund, retrieve: retrieveRefund }
  } as unknown as Stripe;
  const adapter = new StripePaymentAdapter(client, "https://example.invalid");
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
    retrieveSession,
    retrieveIntent,
    update: (status: string) => {
      intent.status = status;
    }
  };
}

async function setup(deferred = false) {
  store = await freshDatabase();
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
  const { checkoutId } = checkoutBody.parse(await (await seller.post("lottery/" + lottery.id + "/claim")).json());
  stripe.complete(checkoutId);
  expect((await seller.status(checkoutId)).status).toBe(200);
  const ticket = (await db.select().from(tickets))[0]!;
  const deliver = (type: string, object: object, eventId = randomUUID(), key = secret) => {
    const body = JSON.stringify({ id: eventId, type, data: { object } });
    return app.request("/webhooks/stripe", {
      method: "POST",
      body,
      headers: { "stripe-signature": signStripeWebhookPayload(body, key) }
    });
  };
  const webhook = (id: string, kind = "completed") =>
    deliver("checkout.session." + kind, { id: "cs_" + id, client_reference_id: id });
  const refundEvent = (refund: Record<string, any>, key = secret) =>
    deliver("refund.updated", refund, randomUUID(), key);
  const join = (actor = buyer, extra: object = {}) =>
    actor.post("events/" + event.id + "/waitlist", { tierId, ...extra });
  const list = () => seller.post("exchange/listings", { ticketId: ticket.id, requestedPriceCents: 4500 });
  const auto = async () => {
    const res = await join(buyer, { autoBuy: true, autoBuyMaxCents: 5000 });
    expect(res.status).toBe(202);
    return checkoutBody.parse(await res.json()).checkoutId;
  };
  const manual = async () => {
    const { waitlistEntry } = waitlistBody.parse(await (await join()).json());
    expect((await list()).status).toBe(201);
    const path = "waitlist/" + waitlistEntry.id + "/claim";
    expect((await other.post(path)).ok).toBe(false);
    const checkout = await buyer.post(path);
    expect(checkout.status).toBe(202);
    return { id: checkoutBody.parse(await checkout.json()).checkoutId, path };
  };
  async function admin() {
    const operator = await provisionOperator(db, "admin@example.invalid", "ORGANIZER_ADMIN");
    const headers = { authorization: "Bearer " + (await auth.mintSession(operator.id)).sessionToken };
    const base = "/api/organizer/payments";
    return {
      list: async (view = "open") => paymentsBody.parse(await (await app.request(base + "?view=" + view, { headers })).json()),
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
    deliver,
    app,
    secret,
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

describe("P0 payment recovery", () => {
  it("rechecks the live exchange window when a completed setup waits to match", async () => {
    const { db, stripe, exchange, auto, list, buyer } = await setup();
    const id = await auto();
    expect((await list()).status).toBe(201);
    stripe.complete(id);
    const [event] = await db.select().from(events);
    const close = exchangeCloseTimeMs(event!.startsAt, event!.policyConfig);
    const match = exchange.tryMatchPool.bind(exchange);
    vi.useFakeTimers({ toFake: ["Date"], now: close - 1 });
    try {
      vi.spyOn(exchange, "tryMatchPool").mockImplementationOnce((...args) => {
        vi.setSystemTime(close);
        return match(...args);
      });
      expect(await exchange.checkout!.status(id, buyer.id)).toMatchObject({ status: "READY" });
    } finally {
      vi.useRealTimers();
    }
    expect(await db.select().from(exchangeListings)).toMatchObject([{ status: "OPEN" }]);
    expect(await db.select().from(exchangePayments)).toMatchObject([{ kind: "SETUP" }]);
    expect(stripe.charge).not.toHaveBeenCalled();
  });

  it("does not confirm Auto-Buy if the Stripe intent lookup crosses the reservation deadline", async () => {
    const { db, stripe, auto, webhook, list } = await setup();
    const id = await auto();
    stripe.complete(id);
    await webhook(id);
    const read = stripe.retrieveIntent.getMockImplementation()!;
    const clock = vi.spyOn(Date, "now");
    try {
      stripe.retrieveIntent.mockImplementationOnce(async () => {
        const intent = await read();
        const [listing] = await db.select().from(exchangeListings);
        clock.mockReturnValue(listing!.lockExpiresAt!.getTime());
        return intent;
      });
      expect((await list()).status).toBe(201);
    } finally {
      clock.mockRestore();
    }
    expect(stripe.retrieveIntent).toHaveBeenCalledTimes(2);
    expect(stripe.confirm).not.toHaveBeenCalled();
    expect(await db.select().from(orders)).toHaveLength(1);
    expect(await db.select().from(exchangeListings)).toMatchObject([{ status: "LOCKED" }]);
  });

  it("closes an older manual offer and enrollment at the event cutoff despite a later hold deadline", async () => {
    const { db, stripe, manual, join, other, buyer } = await setup();
    const { id } = await manual();
    await db.update(events).set({ startsAt: new Date(Date.now() - 31 * 60_000) });
    expect((await join(other)).status).toBe(400);
    stripe.behavior.expire = false;
    expect(await (await buyer.status(id)).json()).toEqual({ checkoutId: id, kind: "MANUAL", status: "PENDING" });
    stripe.behavior.expire = true;
    expect(await (await buyer.status(id)).json()).toMatchObject({ status: "EXPIRED" });
    expect(await db.select().from(orders)).toHaveLength(1);
  });

  it("does not activate a pending hosted setup after the exchange closes", async () => {
    const { db, stripe, auto, webhook } = await setup();
    const id = await auto();
    stripe.complete(id);
    await db.update(events).set({ startsAt: new Date(Date.now() - 31 * 60_000) });
    await webhook(id);
    expect(await db.select().from(exchangePayments)).toMatchObject([{ kind: "SETUP", status: "EXPIRED" }]);
    expect(await db.select().from(waitlistEntries)).toMatchObject([{ status: "EXPIRED", autoBuySetupIntentId: null }]);
    expect(stripe.charge).not.toHaveBeenCalled();
  });

  it("does not reconfirm an automatic payment after the event cutoff even if its hold remains open", async () => {
    const { db, stripe, auto, webhook, list, exchange, later } = await setup();
    const id = await auto();
    stripe.complete(id);
    await webhook(id);
    stripe.behavior.confirm = "requires_confirmation";
    await list();
    expect(stripe.confirm).toHaveBeenCalledTimes(1);
    await db.update(events).set({ startsAt: new Date(Date.now() - 31 * 60_000) });
    stripe.behavior.confirm = "succeeded";
    await exchange.expireStaleOffers(later(1));
    expect(stripe.confirm).toHaveBeenCalledTimes(1);
    expect(await db.select().from(orders)).toHaveLength(1);
    expect(await db.select().from(exchangeListings)).toMatchObject([{ status: "OPEN" }]);
  });

  it("refuses a stale manual reservation before creating a hosted checkout", async () => {
    const { db, stripe, list, join, buyer, ticket } = await setup();
    const { waitlistEntry } = waitlistBody.parse(await (await join()).json());
    expect((await list()).status).toBe(201);
    await db.update(tickets).set({ status: "REVOKED" }).where(eq(tickets.id, ticket.id));
    const calls = stripe.create.mock.calls.length;
    const claim = await buyer.post("waitlist/" + waitlistEntry.id + "/claim");
    expect(claim.ok).toBe(false);
    expect(stripe.create.mock.calls).toHaveLength(calls);
    expect(await db.select().from(exchangePayments)).toHaveLength(0);
    expect(await db.select().from(exchangeListings)).toMatchObject([{ status: "LOCKED" }]);
  });

  it("recovers a missed checkout callback during signing secret rotation and rejects stale deliveries", async () => {
    const { db, app, secret, manual, stripe } = await setup();
    const { id } = await manual();
    stripe.complete(id);
    const payload = JSON.stringify(
      {
        id: randomUUID(),
        type: "checkout.session.completed",
        data: { object: { id: "cs_" + id, client_reference_id: id } }
      },
      null,
      2
    );
    const send = (signature: string, body = payload) =>
      app.request("/webhooks/stripe", {
        method: "POST",
        body,
        headers: { "stripe-signature": signature }
      });
    const now = Math.floor(Date.now() / 1000);
    const header = (timestamp: number, key = secret) =>
      Stripe.webhooks.generateTestHeaderString({ payload, secret: key, timestamp });
    for (const invalid of [header(now - 600), header(now + 600), header(now, randomUUID())]) {
      expect((await send(invalid)).status).toBe(400);
    }
    expect((await send(header(now), payload + " ")).status).toBe(400);
    expect(await db.select().from(orders)).toHaveLength(1);
    const valid = header(now).split(",")[1];
    const rotating = header(now, randomUUID()).split(",")[1];
    for (const signatures of [
      [valid, rotating],
      [rotating, valid]
    ]) {
      expect((await send("t=" + now + "," + signatures.join(","))).status).toBe(200);
    }
    expect(await db.select().from(orders)).toHaveLength(2);
    expect(await db.select().from(pendingSettlements)).toHaveLength(1);
  });

  it("keeps a dispute hold if a confirmed refund fails after the dispute arrives", async () => {
    const { db, stripe, manual, deliver, webhook, exchange, later, admin } = await setup();
    const { id } = await manual();
    const session = stripe.complete(id);
    await webhook(id);
    await exchange.processDueSettlements(later(1));
    const refund = [...stripe.refunds.values()][0]!;
    const dispute = { id: "dp_" + randomUUID(), payment_intent: session.payment_intent.id };
    expect((await deliver("charge.dispute.created", dispute)).ok).toBe(true);
    expect(await db.select().from(pendingSettlements)).toMatchObject([{ status: "RELEASED" }]);
    refund.status = "failed";
    expect((await deliver("refund.failed", refund)).ok).toBe(true);
    const [item] = (await (await admin()).list("refunds")).items;
    expect(item).toMatchObject({ status: "FROZEN_DISPUTE", canRecheck: false });
    expect(stripe.refund).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])(
    "retains a refund reference when a dispute interrupts creation (lost reply %s)",
    async (lostReply) => {
      const { db, stripe, manual, webhook, deliver, exchange, later, refundEvent, admin } = await setup();
      const { id } = await manual();
      const session = stripe.complete(id);
      await webhook(id);
      const create = stripe.refund.getMockImplementation()!;
      stripe.refund.mockImplementationOnce(async (body, options) => {
        const receipt = await create(body, options);
        await deliver("charge.dispute.created", {
          id: "dp_" + randomUUID(),
          payment_intent: session.payment_intent.id
        });
        if (lostReply) throw new Error("Lost provider reply");
        return receipt;
      });
      expect((await exchange.processDueSettlements(later(1))).releasedCount).toBe(0);
      const receipt = [...stripe.refunds.values()][0]!;
      expect(await db.select().from(pendingSettlements)).toMatchObject([
        {
          status: "FROZEN_DISPUTE",
          settlementRefId: lostReply ? null : receipt.id
        }
      ]);
      if (lostReply) {
        receipt.amount = 1;
        expect((await refundEvent(receipt)).ok).toBe(false);
        expect(await db.select().from(pendingSettlements)).toMatchObject([{ settlementRefId: null }]);
        receipt.amount = 4500;
      }
      expect((await refundEvent(receipt)).ok).toBe(true);
      expect((await refundEvent(receipt)).ok).toBe(true);
      const [item] = await db.select().from(pendingSettlements);
      expect(item).toMatchObject({ status: "FROZEN_DISPUTE", settlementRefId: receipt.id });
      expect((await (await admin()).check("REFUND", item!.id)).status).toBe(409);
      await exchange.processDueSettlements(later(20));
      expect(stripe.refund).toHaveBeenCalledTimes(1);
      expect(
        await db
          .select()
          .from(ticketAuditEvents)
          .where(eq(ticketAuditEvents.action, "SELLER_REFUND_DURING_DISPUTE"))
      ).toMatchObject([
        {
          metadata: { pendingSettlementId: item!.id, providerStatus: "SUCCEEDED" }
        }
      ]);
    }
  );

  it.each(["pending", "failed"])("verifies a delayed failure again when a competing delivery released a %s refund", async initial => {
    const { db, stripe, manual, webhook, deliver, exchange, later } = await setup();
    const { id } = await manual();
    stripe.complete(id);
    await webhook(id);
    stripe.behavior.refund = initial;
    await exchange.processDueSettlements(later(1));
    const refund = [...stripe.refunds.values()][0]!;
    refund.status = "failed";
    const stale = { ...refund, status: "succeeded" };
    // The first read confirms failure. An older, successful observation
    // commits while that read is in flight.
    stripe.retrieveRefund.mockImplementationOnce(async () => {
      stripe.retrieveRefund.mockResolvedValueOnce(stale);
      expect((await deliver("refund.updated", stale)).ok).toBe(true);
      expect(await db.select().from(pendingSettlements)).toMatchObject([{ status: "RELEASED" }]);
      return refund;
    });
    const event = randomUUID();
    expect((await deliver("refund.failed", refund, event)).ok).toBe(true);
    expect(await db.select().from(pendingSettlements)).toMatchObject([
      { status: "REFUND_REVIEW", settlementRefId: refund.id }
    ]);
    expect((await deliver("refund.failed", refund, event)).ok).toBe(true);
    expect(stripe.refund).toHaveBeenCalledTimes(1);
    expect(await db.select().from(orders)).toHaveLength(2);
    expect(await db.select().from(ticketAuditEvents)
      .where(eq(ticketAuditEvents.action, "SELLER_REFUND_REVIEW"))).toHaveLength(initial === "failed" ? 2 : 1);
  });

  it("asks for redelivery when the seller refund lease changes through both lookups", async () => {
    const { db, stripe, manual, webhook, deliver, exchange, later } = await setup();
    const { id } = await manual();
    stripe.complete(id);
    await webhook(id);
    stripe.behavior.refund = "pending";
    await exchange.processDueSettlements(later(1));
    const refund = [...stripe.refunds.values()][0]!;
    refund.status = "succeeded";
    const event = randomUUID();
    for (const minutes of [3, 4]) {
      stripe.retrieveRefund.mockImplementationOnce(async () => {
        await db.update(pendingSettlements).set({ releaseAt: later(minutes) });
        return refund;
      });
    }
    expect((await deliver("refund.updated", refund, event)).ok).toBe(false);
    expect(stripe.retrieveRefund).toHaveBeenCalledTimes(2);
    expect(await db.select().from(pendingSettlements)).toMatchObject([{ status: "HELD" }]);
    expect((await deliver("refund.updated", refund, event)).ok).toBe(true);
    expect(await db.select().from(pendingSettlements)).toMatchObject([{ status: "RELEASED" }]);
    expect(stripe.refund).toHaveBeenCalledTimes(1);
    expect(await db.select().from(ticketAuditEvents)
      .where(eq(ticketAuditEvents.action, "SELLER_REFUND_CONFIRMED"))).toHaveLength(1);
  });

  it("does not let an in-flight refund lookup overwrite a dispute freeze", async () => {
    const { db, stripe, manual, webhook, deliver, exchange, later, admin } = await setup();
    const { id } = await manual();
    const session = stripe.complete(id);
    await webhook(id);
    stripe.behavior.refund = "pending";
    await exchange.processDueSettlements(later(1));
    const refund = [...stripe.refunds.values()][0]!;
    const dashboard = await admin();
    const [item] = (await dashboard.list("refunds")).items;
    stripe.retrieveRefund.mockImplementationOnce(async () => {
      const result = await deliver("charge.dispute.created", {
        id: "dp_" + randomUUID(),
        payment_intent: session.payment_intent.id
      });
      expect(result.ok).toBe(true);
      return { ...refund, status: "succeeded" };
    });
    expect(await (await dashboard.check("REFUND", paymentRow.parse(item).id)).json()).toMatchObject({
      outcome: "CHECKED",
      after: "FROZEN_DISPUTE"
    });
    expect((await dashboard.check("REFUND", paymentRow.parse(item).id)).status).toBe(409);
    await exchange.processDueSettlements(later(5));
    expect(
      await db.select().from(ticketAuditEvents).where(eq(ticketAuditEvents.action, "SELLER_REFUND_CONFIRMED"))
    ).toHaveLength(0);
    expect(stripe.refund).toHaveBeenCalledTimes(1);
    expect(stripe.retrieveRefund).toHaveBeenCalledTimes(1);
  });

  it("keeps Auto-Buy cancelled through a lost reply, an in-flight setup read and late callbacks", async () => {
    const { db, stripe, buyer, other, auto, webhook, list, exchange, later } = await setup();
    const id = await auto();
    const [entry] = (await readWallet(db, buyer)).exchange;
    const cancel = "waitlist/" + entry!.waitlistId + "/cancel";
    stripe.behavior.expire = false;
    const session = stripe.complete(id);
    // The provider has authorized the method, but the local verification is still in flight.
    stripe.retrieveSession.mockImplementationOnce(async () => {
      expect((await buyer.post(cancel)).ok).toBe(true);
      return session;
    });
    expect((await webhook(id)).ok).toBe(true);
    expect((await other.post(cancel)).ok).toBe(false);
    expect((await buyer.post(cancel)).status).toBe(200);
    expect((await webhook(id)).ok).toBe(true);
    expect((await list()).ok).toBe(true);
    await exchange.expireStaleOffers(later(20));
    expect(await db.select().from(waitlistEntries)).toMatchObject([
      { status: "CANCELLED", autoBuySetupIntentId: null }
    ]);
    expect(await db.select().from(exchangePayments)).toMatchObject([
      { status: "CANCELLED", setupIntentId: null }
    ]);
    expect(await db.select().from(exchangeListings)).toMatchObject([{ status: "OPEN" }]);
    expect(stripe.charge).not.toHaveBeenCalled();
    expect(stripe.confirm).not.toHaveBeenCalled();
    expect(stripe.refund).not.toHaveBeenCalled();
  });

  it("does not let cancellation or withdrawal release a live resale checkout", async () => {
    const { db, stripe, seller, buyer, manual, webhook, exchange, later } = await setup();
    const { id } = await manual();
    const [listing] = await db.select().from(exchangeListings);
    expect((await seller.post("exchange/listings/" + listing!.id + "/withdraw")).ok).toBe(false);
    expect((await buyer.post("waitlist/" + listing!.lockedByWaitlistId + "/cancel")).ok).toBe(false);
    const session = stripe.sessions.get("cs_" + id)!;
    session.status = "expired";
    expect((await webhook(id, "expired")).ok).toBe(true);
    await exchange.expireStaleOffers(later(1));
    expect((await seller.post("exchange/listings/" + listing!.id + "/withdraw")).ok).toBe(true);
    expect((await webhook(id, "expired")).ok).toBe(true);
    expect(await db.select().from(tickets)).toMatchObject([{ status: "ACTIVE", ownerIdentityId: seller.id }]);
    expect(await db.select().from(orders)).toHaveLength(1);
    expect(await db.select().from(pendingSettlements)).toEqual([]);
    expect(stripe.refund).not.toHaveBeenCalled();
  });

  it("accepts a replay after checkout and refund lookup outages, without duplicating fulfillment", async () => {
    const { db, stripe, manual, deliver, exchange, later } = await setup();
    const { id } = await manual();
    stripe.complete(id);
    const session = { id: "cs_" + id, client_reference_id: id };
    const event = randomUUID();
    const retry = () => deliver("checkout.session.async_payment_succeeded", session, event);
    stripe.retrieveSession.mockRejectedValueOnce(new Error("private provider detail"));
    const failed = await retry();
    expect(failed.ok).toBe(false);
    expect(await failed.text()).not.toContain("private provider detail");
    expect(await db.select().from(orders)).toHaveLength(1);
    expect((await Promise.all([retry(), retry()])).every((response) => response.ok)).toBe(true);
    expect(await db.select().from(orders)).toHaveLength(2);
    expect(await db.select().from(pendingSettlements)).toHaveLength(1);
    stripe.behavior.refund = "pending";
    await exchange.processDueSettlements(later(1));
    const refund = [...stripe.refunds.values()][0]!;
    const stale = { ...refund };
    const refundEvent = randomUUID();
    const replay = () => deliver("refund.updated", stale, refundEvent);
    refund.status = "succeeded";
    stripe.retrieveRefund.mockRejectedValueOnce(new Error("private provider detail"));
    const outage = await replay();
    expect(outage.ok).toBe(false);
    expect(await outage.text()).not.toContain("private provider detail");
    expect(await db.select().from(pendingSettlements)).toMatchObject([{ status: "HELD" }]);
    const responses = await Promise.all([replay(), replay(), deliver("refund.created", stale)]);
    expect(responses.every((response) => response.ok)).toBe(true);
    await exchange.processDueSettlements(later(5));
    expect(stripe.refund).toHaveBeenCalledTimes(1);
    expect(await db.select().from(pendingSettlements)).toMatchObject([
      { status: "RELEASED", settlementRefId: refund.id }
    ]);
    expect(
      await db.select().from(ticketAuditEvents).where(eq(ticketAuditEvents.action, "SELLER_REFUND_CONFIRMED"))
    ).toHaveLength(1);
  });

  it("keeps an early dispute through failed Auto-Buy issuance, recovery and a duplicated setup callback", async () => {
    const { db, stripe, auto, list, webhook, deliver, exchange, later, admin } = await setup();
    const setupId = await auto();
    await list();
    stripe.complete(setupId);
    stripe.behavior.confirm = "processing";
    stripe.behavior.loseConfirm = true;
    expect((await webhook(setupId)).ok).toBe(true);
    const [attempt] = await db.select().from(exchangePayments).where(eq(exchangePayments.kind, "AUTO"));
    const dispute = { id: "dp_" + randomUUID(), payment_intent: attempt!.paymentIntentId };
    expect(await (await deliver("charge.dispute.created", dispute)).json()).toMatchObject({
      action: "DISPUTE_QUEUED"
    });
    stripe.update("succeeded");
    await db.update(tickets).set({ status: "ACTIVE" });
    const dashboard = await admin();
    expect(await (await dashboard.check("AUTO", attempt!.id)).json()).toMatchObject({
      after: "FULFILLMENT_FAILED"
    });
    expect(await db.select().from(pendingStripeDisputes)).toHaveLength(1);
    expect(await db.select().from(pendingSettlements)).toHaveLength(0);
    await db.update(tickets).set({ status: "MATCHING_LOCKED" });
    expect(await (await dashboard.check("AUTO", attempt!.id)).json()).toMatchObject({ after: "PAID" });
    expect((await webhook(setupId)).ok).toBe(true);
    await exchange.processDueSettlements(later(2));
    expect(stripe.charge).toHaveBeenCalledTimes(1);
    expect(stripe.confirm).toHaveBeenCalledTimes(1);
    expect(stripe.refund).not.toHaveBeenCalled();
    expect(await db.select().from(pendingStripeDisputes)).toHaveLength(0);
    expect(await db.select().from(pendingSettlements)).toMatchObject([{ status: "FROZEN_DISPUTE" }]);
  });

  it("applies a dispute received before a delayed resale order and records buyer risk exactly once", async () => {
    const { db, stripe, manual, webhook, deliver, buyer, exchange, later, admin } = await setup();
    const { id } = await manual();
    const session = stripe.complete(id);
    const dispute = {
      id: "dp_" + randomUUID(),
      payment_intent: session.payment_intent.id,
      reason: "duplicate"
    };
    const notify = () => deliver("charge.dispute.created", dispute);
    expect((await notify()).ok).toBe(true);
    expect((await notify()).ok).toBe(true);
    expect((await webhook(id)).ok).toBe(true);
    await exchange.processDueSettlements(later(1));
    expect(stripe.refund).not.toHaveBeenCalled();
    const [item] = (await (await admin()).list("refunds")).items;
    expect(item).toMatchObject({ status: "FROZEN_DISPUTE", canRecheck: false });
    const responses = await Promise.all([notify(), notify()]);
    for (const response of responses)
      expect(await response.json()).toMatchObject({ action: "DISPUTE_ALREADY_RECORDED" });
    expect(await db.select().from(identities).where(eq(identities.id, buyer.id))).toMatchObject([
      { riskScore: 50 }
    ]);
    expect(
      await db
        .select()
        .from(ticketAuditEvents)
        .where(eq(ticketAuditEvents.action, "CHARGEBACK_DISPUTE_OPENED"))
    ).toMatchObject([{ metadata: { disputeReason: "duplicate", frozenSettlementCount: 1 } }]);
  });

  it("holds a late failed refund for review and freezes it on dispute despite stale notifications", async () => {
    const { db, stripe, manual, webhook, deliver, exchange, later, admin } = await setup();
    const { id } = await manual();
    const session = stripe.complete(id);
    await webhook(id);
    await exchange.processDueSettlements(later(1));
    const refund = [...stripe.refunds.values()][0]!;
    expect(await db.select().from(pendingSettlements)).toMatchObject([{ status: "RELEASED" }]);
    const old = { ...refund };
    refund.status = "failed";
    const failure = randomUUID();
    for (const type of ["refund.failed", "refund.failed", "refund.updated"]) {
      expect(
        (
          await deliver(
            type,
            type === "refund.updated" ? old : refund,
            type === "refund.updated" ? randomUUID() : failure
          )
        ).ok
      ).toBe(true);
    }
    expect(
      await db.select().from(ticketAuditEvents).where(eq(ticketAuditEvents.action, "SELLER_REFUND_REVIEW"))
    ).toHaveLength(1);
    const dashboard = await admin();
    const [review] = (await dashboard.list("refunds")).items;
    expect(review).toMatchObject({ status: "REFUND_REVIEW", canRecheck: true });
    const dispute = { id: "dp_" + randomUUID(), payment_intent: session.payment_intent.id };
    expect((await deliver("charge.dispute.created", dispute)).ok).toBe(true);
    refund.status = "succeeded";
    expect((await deliver("refund.updated", refund)).ok).toBe(true);
    expect((await dashboard.check("REFUND", paymentRow.parse(review).id)).status).toBe(409);
    await exchange.processDueSettlements(later(5));
    expect(await db.select().from(pendingSettlements)).toMatchObject([{ status: "FROZEN_DISPUTE" }]);
    expect(stripe.refund).toHaveBeenCalledTimes(1);
  });
});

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
    const check = () => dashboard.check("AUTO", paymentRow.parse(items[0]).id);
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

  it("holds paid resale for review after a verification downgrade and recovers without a second charge", async () => {
    const { db, buyer, stripe, manual, webhook, admin } = await setup();
    const { id, path } = await manual();
    const dashboard = await admin();
    await db.update(identities).set({ verificationLevel: "EMAIL_ONLY" }).where(eq(identities.id, buyer.id));
    expect((await buyer.post(path)).ok).toBe(false);
    stripe.complete(id);
    expect((await webhook(id)).ok).toBe(false);
    expect(await db.select().from(orders)).toHaveLength(1);
    expect((await dashboard.list("fulfillment")).items).toMatchObject([{ kind: "MANUAL", id }]);
    await db
      .update(identities)
      .set({ verificationLevel: buyer.verificationLevel })
      .where(eq(identities.id, buyer.id));
    expect(await (await dashboard.check("MANUAL", id)).json()).toEqual({ outcome: "CHECKED", after: "PAID" });
    expect(await db.select().from(orders)).toHaveLength(2);
    expect(stripe.create).toHaveBeenCalledTimes(2);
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
    const check = () => dashboard.check("REFUND", paymentRow.parse(refund).id);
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
    expect(await (await buyer.post(path)).json()).toMatchObject({ checkoutId: id });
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
    expect((await dashboard.check("REFUND", paymentRow.parse(frozen).id)).status).toBe(409);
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
    expect((await dashboard.check("REFUND", paymentRow.parse(review).id)).status).toBe(409);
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
    const { waitlistEntry } = waitlistBody.parse(await (await join()).json());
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
    expect(await (await buyer.status(id)).json()).toMatchObject({ status: "READY" });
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

  it("skips a waitlisted buyer who lost verification before the offer", async () => {
    const { db, stripe, buyer, other, join, auto, list, webhook } = await setup();
    const id = await auto();
    stripe.complete(id);
    await webhook(id);
    await join(other);
    await db.update(identities).set({ verificationLevel: "EMAIL_ONLY" }).where(eq(identities.id, buyer.id));
    expect((await list()).status).toBe(201);
    expect((await readWallet(db, other)).offers).toHaveLength(1);
    expect(stripe.charge).not.toHaveBeenCalled();
  });

  it("cancels an unconfirmed Auto-Buy retry after verification is lost", async () => {
    const { db, buyer, stripe, exchange, auto, list, later, webhook } = await setup();
    const id = await auto();
    stripe.complete(id);
    await webhook(id);
    stripe.behavior.confirm = "requires_confirmation";
    await list();
    expect(stripe.confirm).toHaveBeenCalledTimes(1);
    await db.update(identities).set({ verificationLevel: "EMAIL_ONLY" }).where(eq(identities.id, buyer.id));
    stripe.behavior.confirm = "succeeded";
    await exchange.expireStaleOffers(later(1));
    expect(stripe.confirm).toHaveBeenCalledTimes(1);
    expect(await db.select().from(orders)).toHaveLength(1);
    expect(await db.select().from(exchangeListings)).toMatchObject([{ status: "OPEN" }]);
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
