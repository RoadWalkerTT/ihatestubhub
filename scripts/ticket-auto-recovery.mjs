// Disposable, single-run pilot only. The initial seller order and buyer consent
// use sandbox receipts. They do not exercise the hosted Checkout screens.
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { eq } from "drizzle-orm";
import {
  POLICY_PRESETS, calculateResaleBreakdown, companyPath, estimateGatewayFeeCents
} from "@ihatestubhub/core";
import { StripePaymentAdapter } from "../apps/api/dist/adapters/payment.js";
import { databaseCompany } from "../apps/api/dist/db/client.js";
import {
  events, exchangePayments, identities, orders, paymentRechecks, pendingSettlements,
  pendingStripeDisputes, siteImages, siteState, ticketAuditEvents, tickets, waitlistEntries
} from "../apps/api/dist/db/schema.js";
import { provisionOperator } from "../apps/api/dist/services/staff.service.js";
import { pilotId } from "./company-stack.mjs";

const cents = 100;
const testCard = "pm_card_visa";
const methods = { enabled: true, allow_redirects: "never" };
const address = () => randomUUID() + "@example.invalid";
const token = async (services, actor) => (await services.auth.mintSession(actor.id)).sessionToken;

function check(ok) {
  if (!ok) throw new Error("Unexpected Auto-Buy rehearsal state.");
}

function only(rows) {
  check(rows.length === 1);
  return rows[0];
}

async function checkSandbox({ services, db, stripe }) {
  const adapter = services.exchange.paymentAdapter;
  check(databaseCompany(db) === pilotId && services.exchange.db === db && services.ticketing.db === db);
  check(adapter instanceof StripePaymentAdapter && adapter.stripeLiveMode !== true);
  check(adapter.hostedCheckout === services.exchange.checkout.provider);
  check(adapter.stripe === stripe || adapter.stripeLiveMode === false);
  // Claimable test accounts may deny balance reads. Check the test method on
  // both clients when the application instantiated its own Stripe SDK.
  for (const client of new Set([stripe, adapter.stripe])) {
    const method = await client.paymentMethods.retrieve(testCard);
    check(method.object === "payment_method" && method.livemode === false &&
      method.type === "card" && method.card?.brand === "visa" && method.customer === null);
  }
}

async function request(app, path, session, body, expected = 200) {
  const response = await app.request(companyPath(pilotId) + "/api/" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: "Bearer " + session, "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  check(response.status === expected);
  return response.json();
}

async function fixture({ db, services }) {
  const tables = [identities, events, siteState, siteImages, pendingStripeDisputes,
    pendingSettlements, paymentRechecks, ticketAuditEvents];
  for (const table of tables) {
    check((await db.select({ id: table.id }).from(table).limit(1)).length === 0);
  }
  const fan = (displayName, phoneNumber) =>
    services.ticketing.registerIdentity({ email: address(), displayName, phoneNumber });
  const seller = await fan("Test seller", "+14155550101");
  const buyer = await fan("Test buyer", "+14155550102");
  const admin = await provisionOperator(db, address(), "ORGANIZER_ADMIN");
  const { event, tiers: [tier] } = await services.ticketing.createEvent({
    name: "Pilot exchange", slug: "auto-recovery", city: "Test City", venueName: "Hall",
    allocation: "DIRECT", startsAt: new Date(Date.now() + 86400000), currency: "USD",
    policyConfig: { ...POLICY_PRESETS.STRICT_FACE_VALUE, delaySellerRefundUntilEventComplete: false },
    tiers: [{ name: "General", faceValueCents: cents, totalCapacity: 1 }]
  });
  const fee = calculateResaleBreakdown(cents, event.policyConfig.feeAbsorptionPolicy, undefined, undefined, "USD");
  check(fee.buyerPaysCents === cents && fee.sellerReceivesCents === cents);
  return { seller, buyer, admin, eventId: event.id, tierId: tier.id, consentId: randomUUID(), waitlistId: randomUUID() };
}

function paid(intent) {
  check(intent.id?.startsWith("pi_") && intent.livemode === false && intent.status === "succeeded" &&
    intent.currency === "usd" && intent.amount === cents && intent.amount_received === cents);
}

async function seedReceipts({ db, services, stripe }, run, customer, stage, buyerCard) {
  const { seller, buyer, eventId, tierId, consentId, waitlistId } = run;
  const setup = await stripe.setupIntents.create({
    customer, payment_method: buyerCard, automatic_payment_methods: methods, usage: "off_session", confirm: true,
    metadata: { checkoutId: consentId, maxAmount: String(cents), currency: "USD" }
  }, { idempotencyKey: "pilot-setup-" + consentId });
  check(setup.livemode === false && setup.id?.startsWith("seti_") && setup.status === "succeeded" &&
    setup.customer === customer && setup.usage === "off_session" && setup.payment_method &&
    setup.metadata?.checkoutId === consentId && setup.metadata.maxAmount === String(cents) &&
    setup.metadata.currency === "USD");

  stage("seller payment and initial ticket");
  const source = await stripe.paymentIntents.create({
    amount: cents, currency: "usd", payment_method: testCard, confirm: true,
    automatic_payment_methods: methods, metadata: { ticketRehearsal: consentId }
  }, { idempotencyKey: "pilot-seller-" + consentId });
  paid(source);
  check(source.metadata?.ticketRehearsal === consentId);
  const { order, tickets: [ticket] } = await services.ticketing.issuePrimaryOrder(
    { eventId, tierId, identityId: seller.id, quantity: 1 },
    { paymentIntentId: source.id, gatewayFeeCents: estimateGatewayFeeCents(cents), paidAt: new Date() }
  );
  check(order.paymentIntentId === source.id && order.paymentProvider === "stripe" &&
    order.totalChargedCents === cents && ticket.status === "ACTIVE");
  await db.transaction(async tx => {
    await tx.insert(waitlistEntries).values({
      id: waitlistId, eventId, tierId, identityId: buyer.id, requestedQuantity: 1,
      autoBuySetupIntentId: setup.id, status: "WAITING", fifoPosition: 1
    });
    await tx.insert(exchangePayments).values({
      id: consentId, kind: "SETUP", waitlistId, identityId: buyer.id, amountCents: cents,
      currency: "USD", setupIntentId: setup.id, status: "READY"
    });
  });
  return { ticketId: ticket.id, sourceId: source.id, method: setup.payment_method };
}

// Interrupt only the return from the real adapter. Production code still
// reserves the seat, persists the intent, confirms it and checks its receipt.
async function interrupt({ app, services }, { seller, ticketId, consentId }, expectBuyerIntent) {
  const checkout = services.exchange.checkout;
  const provider = checkout.provider;
  let lost, created;
  checkout.provider = {
    async createAuto(price) {
      check(!created && price.consentId === consentId && price.amountCents === cents &&
        price.limit === cents && price.currency === "USD");
      created = await provider.createAuto(price);
      expectBuyerIntent?.(created);
      return created;
    },
    async readAuto(price, id, mode) {
      check(!lost && id === created && mode === "confirm" && price.consentId === consentId &&
        price.amountCents === cents);
      const result = await provider.readAuto(price, id, mode);
      check(result.status === "PAID" && result.charge.paymentIntentId === id);
      lost = { paymentId: id, attemptId: price.id };
      throw new Error("Injected interruption after confirmation.");
    }
  };
  try {
    const listing = await request(app, "exchange/listings", await token(services, seller), {
      ticketId, requestedPriceCents: cents
    }, 201);
    check(lost && listing.matchOutcome.mode === "PAYMENT_PENDING" && listing.listing.status === "CHECKOUT");
    return { ...lost, listingId: listing.listing.id };
  } finally {
    checkout.provider = provider;
  }
}

async function checkAttempt(db, run, status) {
  const row = only(await db.select().from(exchangePayments).where(eq(exchangePayments.kind, "AUTO")));
  check(row.id === run.attemptId && row.paymentIntentId === run.paymentId && row.status === status &&
    row.listingId === run.listingId && row.identityId === run.buyer.id && row.waitlistId === run.waitlistId);
  if (status === "PENDING") {
    check(only(await db.select().from(orders)).paymentIntentId === run.sourceId);
    check(only(await db.select().from(tickets)).id === run.ticketId);
    check((await db.select().from(pendingSettlements)).length === 0);
  }
}

async function recheck({ app, db }, run, operator, buyer) {
  const path = "organizer/payments/AUTO/" + run.attemptId + "/recheck";
  await request(app, path, buyer, {}, 403);
  const result = await request(app, path, operator, {});
  check(result.outcome === "CHECKED" && result.after === "PAID");
  await request(app, path, operator, {}, 409);
  const log = only(await db.select().from(paymentRechecks));
  check(log.operatorId === run.admin.id && log.reference === run.attemptId && log.kind === "AUTO" &&
    log.beforeStatus === "PENDING" && log.afterStatus === "PAID" && log.outcome === "CHECKED");
  const receipt = await request(app, "checkout/" + run.attemptId + "/status", buyer, {});
  check(receipt.status === "PAID");
}

async function checkReissue({ db, app }, run, buyer) {
  await checkAttempt(db, run, "PAID");
  const sales = await db.select().from(orders);
  const issued = await db.select().from(tickets);
  check(sales.length === 2 && issued.length === 2);
  const sale = only(sales.filter(row => row.orderType === "EXCHANGE_REISSUE"));
  check(sale.identityId === run.buyer.id && sale.paymentIntentId === run.paymentId &&
    sale.totalChargedCents === cents && sale.paymentProvider === "stripe");
  check(issued.some(row => row.id === run.ticketId && row.status === "TRANSFERRED_OUT"));
  const active = only(issued.filter(row => row.status === "ACTIVE"));
  check(active.parentTicketId === run.ticketId && active.orderId === sale.id && active.ownerIdentityId === run.buyer.id);
  check(only((await request(app, "wallet", buyer)).tickets).id === active.id);
  return sale.id;
}

async function settle({ db, app, services }, run, operator, stripe, verifyRefund, stage) {
  const settlement = async () => only(await db.select().from(pendingSettlements));
  const item = await settlement();
  check(item.status === "HELD" && item.settlementRoute === "NATIVE_REFUND" && item.amountCents === cents &&
    item.currency === "USD" && item.sellerIdentityId === run.seller.id && item.buyerOrderId === run.buyerOrderId &&
    item.originalPaymentIntentId === run.sourceId && item.releaseAt.getTime() <= Date.now());
  const release = () => request(app, "admin/jobs/release-settlements", operator, {});
  await release();
  let released = await settlement();
  for (let i = 0; i < 10 && released.status === "HELD" && released.settlementRefId; i++) {
    await sleep(1000);
    await services.exchange.reconcileRefund(item.id, released.settlementRefId);
    released = await settlement();
  }
  check(released.id === item.id && released.status === "RELEASED" && released.settlementRefId?.startsWith("re_"));
  const refund = await stripe.refunds.retrieve(released.settlementRefId);
  check(refund.id === released.settlementRefId && refund.livemode !== true && refund.status === "succeeded" &&
    refund.payment_intent === run.sourceId && refund.amount === cents && refund.currency === "usd" &&
    refund.metadata?.settlement === "exchange-refund:" + item.id);
  if (verifyRefund) {
    stage("signed refund callback");
    await verifyRefund(refund.id);
  }
  stage("settlement replay and audit");
  check((await settlement()).settlementRefId === refund.id && (await release()).releasedCount === 0);
  only(await db.select().from(ticketAuditEvents).where(eq(ticketAuditEvents.action, "SELLER_REFUND_CONFIRMED")));
}

export function recoverAuto(options) {
  return exerciseAuto(options);
}

// The dispute trial shares the same paid order and recheck path. Its payment
// method triggers a real test dispute and it must never issue a seller refund.
export async function exerciseAuto({
  stripe, app, services, db, restart, stage, verifyRefund, expectBuyerIntent
}, verifyFreeze) {
  const initial = { stripe, db, services, app };
  let step, customerId;
  const at = label => {
    step = label;
    stage("Auto-Buy " + label);
  };
  try {
    at("sandbox check");
    await checkSandbox(initial);
    at("empty pilot and fee check");
    const run = await fixture(initial);
    at("test customer and off-session authorization");
    const customer = await stripe.customers.create(
      { metadata: { ticketRehearsal: run.consentId } },
      { idempotencyKey: "pilot-customer-" + run.consentId }
    );
    check(customer.livemode === false && customer.id?.startsWith("cus_") &&
      customer.metadata?.ticketRehearsal === run.consentId);
    customerId = customer.id;
    const buyerCard = verifyFreeze ? "pm_card_createDispute" : testCard;
    Object.assign(run, await seedReceipts(initial, run, customerId, at, buyerCard));
    at("interruption after payment confirmation");
    Object.assign(run, await interrupt(initial, run, expectBuyerIntent));
    await checkAttempt(db, run, "PENDING");
    const payment = await stripe.paymentIntents.retrieve(run.paymentId);
    paid(payment);
    check(payment.id === run.paymentId && payment.id !== run.sourceId && payment.customer === customerId &&
      payment.payment_method === run.method && payment.metadata?.checkoutId === run.attemptId &&
      payment.metadata.consentId === run.consentId);

    let resumed = initial;
    if (!verifyFreeze) {
      at("restart with a pending payment");
      resumed = await restart();
      check(resumed.app !== app);
      await checkSandbox({ ...resumed, stripe });
      await checkAttempt(resumed.db, run, "PENDING");
    }
    at("operator recheck and ticket reissue");
    const operator = await token(resumed.services, run.admin);
    const buyer = await token(resumed.services, run.buyer);
    await recheck(resumed, run, operator, buyer);
    run.buyerOrderId = await checkReissue(resumed, run, buyer);
    if (verifyFreeze) {
      await verifyFreeze(run, (path, body, status) => request(app, path, operator, body, status), at);
    } else {
      at("seller refund");
      await settle(resumed, run, operator, stripe, verifyRefund, at);
    }
    check(await checkReissue(resumed, run, buyer) === run.buyerOrderId);
  } catch {
    // Provider errors can expose payloads, credentials and customer identifiers.
    throw new Error("Auto-Buy rehearsal incomplete at " + step);
  } finally {
    if (customerId) {
      try {
        const removed = await stripe.customers.del(customerId);
        check(removed.deleted === true && removed.id === customerId);
      } catch {
        throw new Error("Auto-Buy customer cleanup incomplete after " + step);
      }
    }
  }
  if (verifyFreeze) {
    at("dispute freeze and customer cleanup verified");
    return { interrupted: true, rechecked: true, reissued: 1, frozen: 1, refunded: 0, customerDeleted: true };
  }
  at("recovery, refund and customer cleanup verified");
  return { interrupted: true, restarted: true, rechecked: true, reissued: 1, refunded: 1, customerDeleted: true };
}
