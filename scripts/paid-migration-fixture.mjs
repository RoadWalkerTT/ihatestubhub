// The simulated processor outlives each application instance. Never read an
// API key, load operator data, send mail or follow a hosted Checkout URL.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { POLICY_PRESETS } from "@ihatestubhub/core";
import { createApp } from "../apps/api/dist/app.js";
import { DefaultIdentityAdapter } from "../apps/api/dist/adapters/identity.js";
import { StripePaymentAdapter } from "../apps/api/dist/adapters/payment.js";
import { databaseCompany } from "../apps/api/dist/db/client.js";
import { provisionOperator } from "../apps/api/dist/services/staff.service.js";
import { signStripeWebhookPayload } from "../apps/api/dist/services/webhook.service.js";
import { verifyForwardingAccount } from "./provider-checks.mjs";

const id = prefix => prefix + randomUUID().replaceAll("-", "");
const address = () => randomUUID() + "@example.invalid";

export function processor() {
  const account = id("acct_");
  const sessions = new Map();
  const charges = new Map();
  const refunds = new Map();
  const client = {
    accounts: { retrieve: async () => ({ id: account }) },
    paymentMethods: { retrieve: async () => ({
      object: "payment_method", type: "card", card: { brand: "visa" }, livemode: false, customer: null
    }) },
    checkout: { sessions: {
      async create(body, { idempotencyKey }) {
        const ref = body.client_reference_id;
        assert.equal(idempotencyKey, "checkout:" + ref);
        assert.equal(body.metadata.checkoutId, ref);
        assert.equal(body.payment_intent_data.metadata.checkoutId, ref);
        assert.equal(body.line_items.length, 1);
        assert.equal(body.line_items[0].quantity, 1);
        const { currency, unit_amount } = body.line_items[0].price_data;
        if (!sessions.has(ref)) sessions.set(ref, {
          ...body, id: id("cs_test_"), amount_total: unit_amount, currency,
          payment_status: "unpaid", status: "open", url: "https://checkout.example.invalid/" + ref
        });
        return { id: sessions.get(ref).id };
      },
      async retrieve(sessionId) {
        const row = [...sessions.values()].find(item => item.id === sessionId);
        assert.ok(row);
        return structuredClone(row);
      }
    } },
    refunds: {
      async create(body, { idempotencyKey }) {
        assert.equal(body.metadata.settlement, idempotencyKey);
        const charge = charges.get(body.payment_intent);
        assert.ok(charge && body.amount <= charge.amount_received);
        if (!refunds.has(idempotencyKey)) refunds.set(idempotencyKey, {
          ...body, id: id("re_"), currency: charge.currency, status: "pending"
        });
        return structuredClone(refunds.get(idempotencyKey));
      },
      async retrieve(refundId) {
        const row = [...refunds.values()].find(item => item.id === refundId);
        assert.ok(row);
        return structuredClone(row);
      }
    }
  };
  const event = (type, object) => JSON.stringify({ id: id("evt_"), type, livemode: false, data: { object } });
  return {
    account, sessions, charges, refunds, client,
    complete(checkoutId) {
      const row = sessions.get(checkoutId);
      assert.equal(row?.status, "open");
      row.status = "complete";
      row.payment_status = "paid";
      row.payment_intent = {
        id: id("pi_"), amount_received: row.amount_total, status: "succeeded",
        currency: row.currency, metadata: row.payment_intent_data.metadata
      };
      charges.set(row.payment_intent.id, structuredClone(row.payment_intent));
      return event("checkout.session.completed", row);
    },
    release() {
      assert.equal(refunds.size, 1);
      const [row] = refunds.values();
      assert.equal(row.status, "pending");
      row.status = "succeeded";
      return event("refund.updated", row);
    }
  };
}

export function scenario() {
  const provider = processor();
  return {
    provider, account: provider.account, company: "paid-trial",
    origin: "https://paid.example.invalid", pepper: randomUUID(), admin: address(),
    fans: ["seller", "buyer", "outbound", "returning"].map(name => ({
      name, email: address(), requestId: randomUUID()
    }))
  };
}

export async function connectSite(db, trial, provider = trial.provider) {
  assert.equal(databaseCompany(db), trial.company);
  await verifyForwardingAccount(provider.client, trial.account);
  const owner = await db.$client.query(
    "SELECT id, email FROM identities WHERE role = 'ORGANIZER_ADMIN' AND NOT is_banned"
  );
  assert.ok(owner.rows.length === 1 && owner.rows[0].email === trial.admin && owner.rows[0].id === trial.ownerId,
    "Unexpected organizer owner.");
  const key = randomUUID();
  const mail = new Map();
  const adapter = Object.assign(new StripePaymentAdapter(provider.client, trial.origin), { stripeLiveMode: false });
  const { app, services } = createApp({
    db, paymentAdapter: adapter, identityAdapter: new DefaultIdentityAdapter(trial.pepper),
    webhookSecret: key, verification: { pepper: trial.pepper, providers: {} },
    deliverCode: async (email, code) => mail.set(email, code)
  });
  async function call(path, token, body, expected = 200, headers = {}) {
    const response = await app.request("/companies/" + trial.company + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", ...(token && { authorization: "Bearer " + token }), ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body)
    });
    assert.equal(response.status, expected);
    return response.json();
  }
  async function notify(body, signingKey = key, expected = 200) {
    const reply = await call("/webhooks/stripe", null, body, expected, {
      "stripe-signature": signStripeWebhookPayload(body, signingKey)
    });
    if (expected === 200) {
      assert.ok(reply.processed);
      assert.equal(reply.action, JSON.parse(body).type === "refund.updated" ? "REFUND_CHECKED" : "CHECKOUT_CHECKED");
    }
  }
  return { db, key, call, notify, services, mail };
}

export async function login(site, trial) {
  for (const fan of trial.fans) {
    if (fan.token) await site.call("/api/wallet", fan.token, undefined, 401);
    const challenge = await site.call("/api/auth/fan/request", null, { email: fan.email }, 201);
    assert.ok(!challenge.devPreviewCode && site.mail.has(fan.email));
    const session = await site.call("/api/auth/otp/verify", null, {
      challengeId: challenge.challengeId, code: site.mail.get(fan.email)
    });
    site.mail.delete(fan.email);
    assert.ok(session.identity.role === "FAN" && session.identity.email === fan.email && session.sessionToken);
    fan.id ??= session.identity.id;
    assert.equal(session.identity.id, fan.id);
    fan.token = session.sessionToken;
  }
}

export async function startSales(db, trial) {
  trial.ownerId = (await provisionOperator(db, trial.admin, "ORGANIZER_ADMIN")).id;
  const site = await connectSite(db, trial);
  await login(site, trial);
  const [seller, buyer, outbound, returning] = trial.fans;
  const { event, tiers: [tier, seats] } = await site.services.ticketing.createEvent({
    actorIdentityId: trial.ownerId, name: "Cup", slug: "cup", city: "Test City", venueName: "Stadium",
    startsAt: new Date(Date.now() + 86400000), currency: "USD", allocation: "DIRECT",
    policyConfig: { ...POLICY_PRESETS.STRICT_FACE_VALUE, identityVerificationLevel: "EMAIL_ONLY",
      delaySellerRefundUntilEventComplete: false },
    tiers: [
      { name: "Stand", faceValueCents: 2500, totalCapacity: 1 },
      { name: "Balcony", faceValueCents: 2500, totalCapacity: 2 }
    ]
  });
  trial.eventId = event.id;
  trial.tierId = seats.id;
  const path = "/api/events/" + event.id;
  for (const fan of [seller, outbound, returning]) {
    const result = await site.call(path + "/purchase", fan.token, {
      tierId: fan === seller ? tier.id : seats.id,
      requestId: fan.requestId, quantity: 1, amountCents: 2500, currency: "USD"
    }, 202);
    assert.equal(result.status, "PENDING");
    fan.checkoutId = result.checkoutId;
  }
  const sale = trial.provider.complete(seller.checkoutId);
  await site.notify(sale);
  const [ticket] = (await site.call("/api/wallet", seller.token)).tickets;
  const { waitlistEntry } = await site.call(path + "/waitlist", buyer.token, { tierId: tier.id }, 201);
  await site.call("/api/exchange/listings", seller.token, { ticketId: ticket.id }, 201);
  const claim = await site.call("/api/waitlist/" + waitlistEntry.id + "/claim", buyer.token, {}, 202);
  buyer.checkoutId = claim.checkoutId;
  const exchange = trial.provider.complete(buyer.checkoutId);
  await site.notify(exchange);
  await site.services.exchange.processDueSettlements(new Date(Date.now() + 60000));
  trial.history = [sale, exchange];
  return site;
}
