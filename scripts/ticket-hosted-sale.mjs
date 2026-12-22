// Exercise one USD 1 test purchase. The receiver withholds the first signed
// completion until the organizer has recovered the sale from Stripe.
import { randomUUID } from "node:crypto";
import { companyPath } from "@ihatestubhub/core";
import { StripePaymentAdapter } from "../apps/api/dist/adapters/payment.js";
import { databaseCompany } from "../apps/api/dist/db/client.js";
import {
  directSales, events, identities, orders, paymentRechecks, pendingStripeDisputes,
  siteState, ticketAuditEvents, tickets
} from "../apps/api/dist/db/schema.js";
import { provisionOperator } from "../apps/api/dist/services/staff.service.js";
import { pilotId } from "./company-stack.mjs";

function check(ok) {
  if (!ok) throw new Error("Unexpected hosted sale state.");
}

function one(rows) {
  check(rows.length === 1);
  return rows[0];
}

async function sandbox(db, services, stripe) {
  const { direct, ticketing } = services;
  const adapter = direct.payments;
  check(databaseCompany(db) === pilotId && direct.db === db && ticketing.db === db);
  check(adapter instanceof StripePaymentAdapter && adapter.stripeLiveMode === false);
  for (const client of new Set([stripe, adapter.stripe])) {
    const method = await client.paymentMethods.retrieve("pm_card_visa");
    check(method.object === "payment_method" && method.livemode === false && method.type === "card" &&
      method.card?.brand === "visa" && method.customer === null);
  }
  if (stripe !== adapter.stripe) {
    const account = await stripe.accounts.retrieve();
    check(account.id?.startsWith("acct_") && (await adapter.stripe.accounts.retrieve()).id === account.id);
  }
}

export async function sessionFor(stripe, sale) {
  const session = await stripe.checkout.sessions.retrieve(sale.sessionId, { expand: ["payment_intent"] });
  check(session.id === sale.sessionId && session.livemode === false && session.mode === "payment" &&
    session.client_reference_id === sale.id && session.metadata?.checkoutId === sale.id &&
    session.amount_total === 100 && session.currency === "usd");
  return session;
}

export async function expireUnpaid(stripe, sale) {
  const session = await sessionFor(stripe, sale);
  if (session.status !== "open" || session.payment_status !== "unpaid") return;
  // A payment may win the race with expiration. Never refund or retry it here.
  await stripe.checkout.sessions.expire(sale.sessionId).catch(() => undefined);
  check((await sessionFor(stripe, sale)).status !== "open");
}

export async function recoverHostedSale({
  stripe, app, services, db, stage, restart, openCheckout, waitForPayment, waitForRedelivery
}) {
  let step, sale, paid = false;
  const at = label => {
    step = "Checkout " + label;
    stage(step);
  };
  const rows = table => db.select().from(table);
  const request = async (path, token, body, status = 200) => {
    const response = await app.request(companyPath(pilotId) + "/api/" + path, {
      method: body ? "POST" : "GET", body: JSON.stringify(body),
      headers: { authorization: "Bearer " + token, "content-type": "application/json" }
    });
    check(response.status === status);
    return response.json();
  };
  try {
    at("test mode and empty ticket pilot");
    await sandbox(db, services, stripe);
    for (const table of [events, identities, siteState, paymentRechecks, pendingStripeDisputes, ticketAuditEvents]) {
      check((await db.select({ id: table.id }).from(table).limit(1)).length === 0);
    }
    const buyer = await services.ticketing.registerIdentity({
      email: randomUUID() + "@example.invalid", displayName: "Fan", phoneNumber: "+14155550115"
    });
    const admin = await provisionOperator(db, randomUUID() + "@example.invalid", "ORGANIZER_ADMIN");
    const customer = (await services.auth.mintSession(buyer.id)).sessionToken;
    const operator = (await services.auth.mintSession(admin.id)).sessionToken;
    const { event, tiers: [tier] } = await services.ticketing.createEvent({
      name: "Checkout trial", slug: "checkout-trial", city: "Test City", venueName: "Hall",
      allocation: "DIRECT", startsAt: new Date(Date.now() + 86400000), currency: "USD",
      policyConfig: { identityVerificationLevel: "EMAIL_ONLY", maxTicketsPerIdentity: 1 },
      tiers: [{ name: "General", faceValueCents: 100, totalCapacity: 1 }]
    });
    at("reservation and retry");
    const requestId = randomUUID();
    const buy = () => request("events/" + event.id + "/purchase", customer, {
      tierId: tier.id, quantity: 1, amountCents: 100, currency: "USD", requestId
    }, 202);
    // A failed status read can hide a session already saved by the purchase.
    // Only the reservation for this synthetic fan and request may be expired.
    let initial;
    try {
      initial = await buy();
    } finally {
      sale = (await rows(directSales)).find(row => row.requestId === requestId && row.identityId === buyer.id);
    }
    check(sale?.sessionId?.startsWith("cs_test_") && initial.checkoutId === sale.id && initial.status === "PENDING");
    const pending = async () => {
      const current = one(await rows(directSales));
      check(current.id === sale.id && current.sessionId === sale.sessionId && current.status === "PENDING" &&
        !current.paymentIntentId && !current.orderId && !(await rows(orders)).length && !(await rows(tickets)).length);
    };
    const retry = await buy();
    await pending();
    const session = await sessionFor(stripe, sale);
    const url = URL.parse(session.url);
    check(retry.checkoutId === sale.id && retry.status === "PENDING" &&
      session.status === "open" && session.payment_status === "unpaid" && session.url === retry.checkoutUrl &&
      url?.origin === "https://checkout.stripe.com" && !url.username && !url.password);
    at("hosted payment and first signed notification");
    await openCheckout(session.url, sale.sessionId, session);
    const eventId = await waitForPayment(sale.sessionId);
    check(typeof eventId === "string" && eventId.startsWith("evt_"));
    at("paid receipt and pending reservation");
    const receipt = await sessionFor(stripe, sale);
    const intent = receipt.payment_intent;
    check(receipt.status === "complete" && receipt.payment_status === "paid" &&
      intent?.id?.startsWith("pi_") && intent.status === "succeeded" && intent.livemode === false &&
      intent.amount_received === 100 && intent.currency === "usd" && intent.metadata?.checkoutId === sale.id);
    paid = true;
    await pending();
    at("restart and organizer payment recheck");
    const previousApp = app;
    ({ db, app, services } = await restart());
    check(app !== previousApp);
    await sandbox(db, services, stripe);
    await pending();
    const path = "organizer/payments/PRIMARY/" + sale.id + "/recheck";
    await request(path, customer, {}, 403);
    const result = await request(path, operator, {});
    check(result.outcome === "CHECKED" && result.after === "PAID");
    await request(path, operator, {}, 409);
    const issued = async () => {
      const current = one(await rows(directSales)), order = one(await rows(orders));
      const ticket = one(await rows(tickets)), audit = one(await rows(paymentRechecks));
      check(current.id === sale.id && current.status === "PAID" && current.sessionId === session.id &&
        current.orderId === order.id && current.paymentIntentId === intent.id && !current.refundId);
      check(order.orderType === "PRIMARY" && order.status === "PAID" && order.paymentProvider === "stripe" &&
        order.identityId === buyer.id && order.totalChargedCents === 100 && order.paymentIntentId === intent.id);
      check(ticket.status === "ACTIVE" && ticket.ownerIdentityId === buyer.id && ticket.orderId === order.id &&
        ticket.tierId === tier.id && ticket.id === one((await request("wallet", customer)).tickets).id);
      check(audit.operatorId === admin.id && audit.kind === "PRIMARY" && audit.reference === sale.id &&
        audit.outcome === "CHECKED" && audit.beforeStatus === "PENDING" && audit.afterStatus === "PAID");
      return ticket.id;
    };
    const original = await issued();
    at("payment recovered and one ticket issued, awaiting provider redelivery");
    const delivery = await waitForRedelivery(eventId);
    check(delivery === undefined || delivery === true);
    check(await issued() === original);
    at("provider redelivery verified with one paid order and one ticket");
    return { recovered: true, redelivered: true, issued: 1 };
  } catch {
    if (!paid && sale?.sessionId?.startsWith("cs_test_")) {
      try {
        await expireUnpaid(stripe, sale);
      } catch {
        at("unfinished session cleanup");
      }
    }
    // Do not expose hosted URLs, signatures, personal details or raw SDK errors.
    throw new Error("Hosted sale incomplete at " + step);
  }
}
