import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519";
import { eq } from "drizzle-orm";
import { hashIdentityForGate } from "@ihatestubhub/core";
import { createApp } from "../apps/api/dist/app.js";
import { DefaultIdentityAdapter } from "../apps/api/dist/adapters/identity.js";
import { createDatabase } from "../apps/api/dist/db/client.js";
import { directSales, gateCheckins, orders, tickets } from "../apps/api/dist/db/schema.js";
import { provisionOperator } from "../apps/api/dist/services/staff.service.js";
import { signStripeWebhookPayload } from "../apps/api/dist/services/webhook.service.js";
import { pilotId } from "./company-stack.mjs";
import { makePayments, settle } from "./load/provider.mjs";

// The rehearsal owns its database, inbox and provider. Never read the operator's
// private configuration or follow a checkout URL.
export async function rehearseSales() {
  const companyId = pilotId;
  const store = await createDatabase({ companyId });
  try {
    const db = store.db;
    const inbox = new Map();
    const payments = makePayments(companyId);
    const webhookSecret = randomUUID();
    const { app } = createApp({
      db, webhookSecret,
      identityAdapter: new DefaultIdentityAdapter(randomUUID()),
      paymentAdapter: Object.assign(payments.adapter, { stripeLiveMode: false }),
      verification: { providers: {}, pepper: randomUUID() },
      deliverCode: async (address, code) => { inbox.set(address, code); }
    });
    async function call(path, { token, body, headers, expected = 200 } = {}) {
      const response = await app.request("/companies/" + companyId + path, {
        method: body === undefined ? "GET" : "POST",
        headers: { "content-type": "application/json", ...(token && { authorization: "Bearer " + token }), ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body)
      });
      assert.equal(response.status, expected);
      return response.json();
    }
    const address = () => randomUUID() + "@example.invalid";
    async function signIn(email, role) {
      const path = role === "FAN" ? "/api/auth/fan/request" : "/api/auth/otp/request";
      const challenge = await call(path, { body: { email }, expected: 201 });
      const code = inbox.get(email);
      assert.ok(code && !challenge.devPreviewCode);
      inbox.delete(email);
      const body = { challengeId: challenge.challengeId, code };
      const session = await call("/api/auth/otp/verify", { body });
      assert.equal(session.identity.role, role);
      await call("/api/auth/otp/verify", { body, expected: 400 });
      return session.sessionToken;
    }

    const organizer = address();
    await provisionOperator(db, organizer, "ORGANIZER_ADMIN");
    const admin = await signIn(organizer, "ORGANIZER_ADMIN");
    const amountCents = 2000;
    const { event, tiers: [tier] } = await call("/api/events", {
      token: admin, expected: 201, body: {
        slug: "pilot", name: "Pilot", city: "London", venueName: "Hall",
        startsAt: new Date(Date.now() + 3600000).toISOString(), allocation: "DIRECT", currency: "USD",
        policyConfig: { identityVerificationLevel: "EMAIL_ONLY", maxTicketsPerIdentity: 1 },
        tiers: [{ name: "Stand", faceValueCents: amountCents, totalCapacity: 1 }]
      }
    });
    const path = "/api/events/" + event.id;
    const buy = (token, requestId = randomUUID(), expected = 202) => call(path + "/purchase", {
      token, expected, body: { tierId: tier.id, quantity: 1, currency: event.currency, amountCents, requestId }
    });
    const late = await signIn(address(), "FAN");
    const buyer = await signIn(address(), "FAN");
    const hold = await buy(late);
    assert.equal(hold.status, "PENDING");
    // Expire only the disposable hold. A late confirmation after resale must
    // refund the first buyer without issuing another ticket.
    await db.update(directSales).set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(directSales.id, hold.checkoutId));
    const requestId = randomUUID();
    const pending = await buy(buyer, requestId);
    const resumed = await buy(buyer, requestId);
    assert.ok(pending.checkoutUrl && pending.status === "PENDING" && pending.checkoutId === resumed.checkoutId);
    // Even a paid provider session cannot be settled by an unsigned notification
    // or a signed live-mode delivery sent to the sandbox.
    const object = payments.complete(pending.checkoutId);
    for (const livemode of [false, true]) {
      const body = JSON.stringify({ id: randomUUID(), type: "checkout.session.completed", livemode, data: { object } });
      const headers = livemode ? { "stripe-signature": signStripeWebhookPayload(body, webhookSecret) } : {};
      await call("/webhooks/stripe", { body, headers, expected: 400 });
    }
    assert.equal((await db.select().from(orders)).length, 0);
    assert.equal((await db.select().from(tickets)).length, 0);

    // Each settlement races a browser status request with two signed deliveries.
    const site = { call, payments, webhookSecret };
    const paid = await settle(site, pending.checkoutId, buyer, "direct");
    const retry = await buy(buyer, requestId, 200);
    assert.ok(retry.status === "PAID" && retry.orderId === paid.orderId);
    await settle(site, hold.checkoutId, late, "late", true);
    const refunded = await call("/api/wallet", { token: late });
    assert.equal(refunded.tickets.length, 0);
    assert.equal(refunded.direct[0].status, "REFUNDED");
    assert.ok(payments.refunds.size === 1 && payments.refunds.get(hold.checkoutId)?.amount === amountCents);
    const sales = await db.select().from(orders);
    assert.equal(sales.length, 1);
    assert.ok(sales[0].id === paid.orderId && sales[0].status === "PAID" &&
      sales[0].totalChargedCents === amountCents && sales[0].paymentIntentId === payments.intentId(pending.checkoutId));
    const wallet = await call("/api/wallet", { token: buyer });
    const [ticket] = wallet.tickets;
    assert.ok(wallet.tickets.length === 1 && ticket.status === "ACTIVE" && ticket.orderId === paid.orderId);

    const email = address();
    const gateId = "WEST";
    const assignment = await call("/api/organizer/staff", {
      token: admin, body: { email, gateId, eventId: event.id }, expected: 201
    });
    const staff = await signIn(email, "GATE_STAFF");
    await call("/api/staff/assignments/" + assignment.id + "/accept", { token: staff, body: {} });
    const pass = await call("/api/tickets/" + ticket.id + "/fairpass", { token: buyer, body: {} });
    const scan = (gateId, expected) => call(path + "/gate/checkin", {
      token: staff, body: { gateId, token: pass.token }, expected
    });
    await scan("EAST", 403);
    const result = await scan(gateId, 200);
    assert.ok(result.admitted && result.ticketId === ticket.id);
    const duplicate = await scan(gateId, 409);
    assert.ok(!duplicate.admitted && duplicate.reasonCode === "DUPLICATE_SCAN");
    const issued = await db.select().from(tickets);
    const entries = await db.select().from(gateCheckins);
    assert.ok(issued.length === 1 && issued[0].status === "CHECKED_IN");
    assert.ok(entries.length === 1 && entries[0].ticketId === ticket.id && entries[0].gateId === gateId &&
      entries[0].receiptSignatureHex === result.receipt.signatureHex);
    const receipt = JSON.stringify({
      ticketId: ticket.id, eventId: event.id, gateId,
      checkedInAtUnixSec: Math.floor(entries[0].checkedInAt.getTime() / 1000),
      ownerHash: hashIdentityForGate(ticket.ownerIdentityId, event.id)
    });
    assert.ok(ed25519.verify(entries[0].receiptSignatureHex, Buffer.from(receipt), event.ed25519PublicKeyHex));
    return { paid: sales.length, tickets: issued.length, refunds: payments.refunds.size, admitted: entries.length, duplicates: 1 };
  } finally {
    await store.close();
  }
}
