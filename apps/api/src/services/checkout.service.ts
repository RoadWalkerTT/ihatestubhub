import type { IdentityVerificationLevel } from "@ihatestubhub/core";
import { meetsVerificationLevel } from "../adapters/identity.js";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, lte, notInArray, sql } from "drizzle-orm";
import type { HostedInput, HostedProvider, HostedState } from "../adapters/hosted.js";
import { PaymentUnconfirmed } from "../adapters/payment.js";
import type { AppDb } from "../db/client.js";
import {
  checkouts, events, identities, lotteryEntries, orders, paymentSignals, ticketAuditEvents,
  tickets, ticketTiers, type CheckoutStatus
} from "../db/schema.js";
import { CHECKOUT_WINDOW_MS, recordPrimaryOrder } from "./ticketing.service.js";

type Checkout = typeof checkouts.$inferSelect;
type Signal = typeof paymentSignals.$inferInsert;
type Selection = { requestId: string; eventId: string; tierId: string; lotteryEntryId?: string };
type Tx = Parameters<Parameters<AppDb["transaction"]>[0]>[0];
const waiting: CheckoutStatus[] = ["CREATING", "OPEN", "PROCESSING"];
const retryable: CheckoutStatus[] = [...waiting, "REFUND_PENDING", "DISPUTED"];
const unpaidEnd: CheckoutStatus[] = ["CANCELLED", "EXPIRED"];
const supported = new Set(["USD", "EUR", "GBP", "AUD"]);

export class CheckoutConflict extends Error {}

function view(row: Checkout) {
  const { id, eventId, tierId, orderId, amountCents, currency, status, createdAt, expiresAt, refundedCents } = row;
  return { id, eventId, tierId, orderId, amountCents, currency, status, createdAt, expiresAt, refundedCents };
}

function providerInput({ id, amountCents, currency, expiresAt }: Checkout): HostedInput {
  return { id, amountCents, currency, expiresAt };
}

async function audit(tx: Tx, row: Checkout, action: string, actorIdentityId: string | null) {
  await tx.insert(ticketAuditEvents).values({
    id: randomUUID(), eventId: row.eventId, actorIdentityId, action,
    metadata: { checkoutId: row.id, status: row.status, orderId: row.orderId }
  });
}

async function save(tx: Tx, row: Checkout, patch: Partial<Checkout>, actor: string | null = null) {
  const [updated] = await tx.update(checkouts).set({
    ...patch, nextCheckAt: new Date(Date.now() + 60_000)
  }).where(eq(checkouts.id, row.id)).returning();
  if (updated!.status !== row.status) await audit(tx, updated!, "CHECKOUT_" + updated!.status, actor);
  return updated!;
}

async function lockRow(tx: Tx, id: string) {
  const [row] = await tx.select().from(checkouts).where(eq(checkouts.id, id)).for("update");
  if (!row) throw new CheckoutConflict();
  return row;
}

// A draw has already allocated its winners. Cancelling a payment keeps that
// winner's entitlement. Direct capacity is held from reservation until issue or release.
async function release(tx: Tx, row: Checkout) {
  if (!row.inventoryHeld || row.lotteryEntryId) return;
  const released = await tx.update(ticketTiers).set({ allocatedCount: sql`${ticketTiers.allocatedCount} - 1` })
    .where(and(eq(ticketTiers.id, row.tierId), gt(ticketTiers.allocatedCount, 0))).returning();
  if (!released.length) throw new CheckoutConflict();
}

async function reserve(tx: Tx, identityId: string, selection: Selection) {
  const { eventId, tierId, requestId, lotteryEntryId } = selection;
  const [buyer] = await tx.select().from(identities).where(eq(identities.id, identityId)).for("update");
  if (!buyer || buyer.isBanned || buyer.role !== "FAN" || !meetsVerificationLevel(buyer.verificationLevel as IdentityVerificationLevel, "EMAIL_ONLY")) throw new CheckoutConflict();
  const [same] = await tx.select().from(checkouts)
    .where(and(eq(checkouts.identityId, identityId), eq(checkouts.requestId, requestId)));
  if (same) {
    if (same.eventId !== eventId || same.tierId !== tierId || same.lotteryEntryId !== (lotteryEntryId ?? null))
      throw new CheckoutConflict();
    return same;
  }
  const [previous] = await tx.select({ id: checkouts.id }).from(checkouts)
    .where(and(eq(checkouts.identityId, identityId), eq(checkouts.eventId, eventId),
      notInArray(checkouts.status, unpaidEnd))).limit(1);
  if (previous) throw new CheckoutConflict();
  const [event] = await tx.select().from(events).where(eq(events.id, eventId));
  if (!event?.paidAdmission || event.freeAdmission || event.publicationStatus !== "PUBLISHED" ||
      !supported.has(event.currency) || event.allocationMode !== (lotteryEntryId ? "LOTTERY" : "DIRECT"))
    throw new CheckoutConflict();
  if (lotteryEntryId) {
    const [win] = await tx.select().from(lotteryEntries).where(and(
      eq(lotteryEntries.id, lotteryEntryId), eq(lotteryEntries.eventId, eventId), eq(lotteryEntries.tierId, tierId),
      eq(lotteryEntries.identityId, identityId), eq(lotteryEntries.status, "WON")
    )).for("update");
    if (event.lotteryStatus !== "DRAWN" || win?.allocatedQuantity !== 1) throw new CheckoutConflict();
  }
  const [tier] = await tx.select().from(ticketTiers)
    .where(and(eq(ticketTiers.id, tierId), eq(ticketTiers.eventId, eventId))).for("update");
  const expiresAt = new Date(Date.now() + CHECKOUT_WINDOW_MS);
  if (!tier || tier.faceValueCents < 100 || event.startsAt <= expiresAt ||
      (lotteryEntryId ? tier.allocatedCount < 1 : tier.allocatedCount >= tier.totalCapacity)) throw new CheckoutConflict();
  if (!lotteryEntryId) await tx.update(ticketTiers).set({ allocatedCount: tier.allocatedCount + 1 })
    .where(eq(ticketTiers.id, tierId));
  const [row] = await tx.insert(checkouts).values({
    id: randomUUID(), identityId, requestId, eventId, tierId, lotteryEntryId,
    amountCents: tier.faceValueCents, currency: event.currency, expiresAt,
    status: "CREATING", inventoryHeld: true, nextCheckAt: new Date(Date.now() + 60_000)
  }).returning();
  await audit(tx, row!, "CHECKOUT_RESERVED", identityId);
  return row!;
}

// Serialize notifications by intent even if the dispute arrives before the
// Checkout Session callback. A final closure outranks a delayed open event.
async function intentLock(tx: Tx, intent: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${intent}))`);
}

async function disputeStatus(tx: Tx, intent: string, reported?: boolean): Promise<"DISPUTED" | "LOST" | null> {
  const rows = await tx.select().from(paymentSignals).where(and(
    eq(paymentSignals.intent, intent), eq(paymentSignals.kind, "dispute")
  ));
  if (rows.some(row => row.outcome === "lost")) return "LOST";
  const won = new Set(rows.filter(row => row.outcome === "won").map(row => row.objectId));
  if ((reported && !won.size) || rows.some(row => !won.has(row.objectId))) return "DISPUTED";
  return null;
}

// A refund or chargeback never erases a signed admission or revives a spent pass.
async function updateAccess(tx: Tx, row: Checkout, status: CheckoutStatus) {
  if (!row.orderId) return;
  await tx.update(orders).set({ status }).where(eq(orders.id, row.orderId));
  const access = status === "PAID" ? "ACTIVE" : status === "REFUNDED" || status === "LOST" ? "REVOKED" : "FROZEN";
  await tx.update(tickets).set({
    status: access, updatedAt: new Date(), credentialVersion: sql`${tickets.credentialVersion} + 1`
  }).where(and(eq(tickets.orderId, row.orderId),
    inArray(tickets.status, access === "ACTIVE" ? ["FROZEN"] : access === "FROZEN" ? ["ACTIVE"] : ["ACTIVE", "FROZEN"])));
}

// The ticket, audit, winning entry and provider reference commit atomically.
// An expired or previously released allocation can never be re-acquired here.
async function settle(tx: Tx, row: Checkout, state: HostedState) {
  const intent = state.paymentIntentId;
  const amount = state.refundedCents ?? 0;
  if (!intent || !/^pi_[\w-]+$/.test(intent) || (row.paymentIntentId && row.paymentIntentId !== intent) ||
      !Number.isSafeInteger(amount) || amount < 0 || amount > row.amountCents) throw new PaymentUnconfirmed();
  const refundedCents = Math.max(row.refundedCents, amount);
  const dispute = await disputeStatus(tx, intent, state.disputed || row.status === "DISPUTED");
  // A provider read can arrive before a webhook. Preserve adverse evidence
  // across a concurrent dispute and a subsequent, older clean snapshot.
  if (state.refundPending || state.refundFailed) {
    const outcome = state.refundFailed ? "failed" : "pending";
    await tx.insert(paymentSignals).values({
      id: "observed:" + outcome + ":" + row.id, intent, objectId: row.id, kind: "refund", outcome
    }).onConflictDoNothing();
  }
  const refundSignals = await tx.select({ outcome: paymentSignals.outcome }).from(paymentSignals)
    .where(and(eq(paymentSignals.intent, intent), eq(paymentSignals.kind, "refund")));
  const next: Partial<Checkout> = { paymentIntentId: intent, sessionId: state.id, refundedCents };
  if (row.status === "REFUNDED" || row.status === "LOST") return row;
  let status: CheckoutStatus;
  if (refundedCents === row.amountCents) status = "REFUNDED";
  else if (dispute) status = dispute;
  else if (state.refundPending) status = "REFUND_PENDING";
  else if (refundSignals.some(r => r.outcome === "failed") || refundedCents > 0 || row.status === "REVIEW") status = "REVIEW";
  else if (row.refundRequestedAt || refundSignals.length || row.status === "REFUND_PENDING") status = "REFUND_PENDING";
  else if (row.orderId) status = "PAID";
  else if (!row.inventoryHeld || !waiting.includes(row.status)) status = "REVIEW";
  else {
    const [buyer] = await tx.select().from(identities).where(eq(identities.id, row.identityId)).for("update");
    const [event] = await tx.select().from(events).where(eq(events.id, row.eventId));
    const [tier] = await tx.select().from(ticketTiers).where(eq(ticketTiers.id, row.tierId)).for("update");
    const now = new Date();
    if (!event?.paidAdmission || event.publicationStatus !== "PUBLISHED" || event.currency !== row.currency ||
        !buyer || buyer.isBanned || buyer.role !== "FAN" || !tier || tier.eventId !== row.eventId ||
        tier.faceValueCents !== row.amountCents || tier.allocatedCount < 1 || tier.allocatedCount > tier.totalCapacity ||
        row.expiresAt <= now || event.startsAt <= now) {
      status = "REVIEW";
    } else {
      if (row.lotteryEntryId) {
        const [winner] = await tx.select().from(lotteryEntries).where(eq(lotteryEntries.id, row.lotteryEntryId)).for("update");
        if (winner?.status !== "WON" || winner.allocatedQuantity !== 1 || winner.identityId !== row.identityId ||
            winner.tierId !== row.tierId || winner.eventId !== event.id) throw new CheckoutConflict();
      }
      const [issued] = await tx.select({ count: sql<number>`count(*)::int` }).from(tickets)
        .where(eq(tickets.tierId, tier.id));
      const { order } = await recordPrimaryOrder(tx, { ...row, quantity: 1 }, tier, issued!.count,
        row.lotteryEntryId ?? undefined, true, {
          orderId: "ord_" + randomUUID(), subtotalCents: row.amountCents,
          paymentProvider: "stripe", paymentIntentId: intent, paidAt: now
        });
      next.orderId = order.id;
      status = "PAID";
    }
  }
  if (!row.orderId && status !== "PAID") await release(tx, row);
  if (row.status !== status) await updateAccess(tx, row, status);
  return save(tx, row, { ...next, status, inventoryHeld: false });
}

async function resultFromProvider(tx: Tx, id: string, state: HostedState) {
  if (state.paymentIntentId) await intentLock(tx, state.paymentIntentId);
  const row = await lockRow(tx, id);
  if (!/^cs_test_[\w-]+$/.test(state.id) || (row.sessionId && row.sessionId !== state.id))
    throw new PaymentUnconfirmed();
  if (state.status === "PAID") return settle(tx, row, state);
  if (!waiting.includes(row.status)) return row;
  if (state.status === "EXPIRED") {
    await release(tx, row);
    return save(tx, row, {
      sessionId: state.id, inventoryHeld: false, status: row.cancelRequested ? "CANCELLED" : "EXPIRED"
    });
  }
  if (state.status !== "OPEN" && state.status !== "PENDING") throw new PaymentUnconfirmed();
  return save(tx, row, {
    sessionId: state.id,
    status: state.status === "PENDING" || row.status === "PROCESSING" ? "PROCESSING" : "OPEN"
  });
}

export class CheckoutService {
  constructor(private readonly db: AppDb, private readonly provider?: HostedProvider) {}

  enabled(currency: string) { return !!this.provider && supported.has(currency); }

  async list(owner?: string) {
    if (owner !== undefined) {
      const rows = await this.db.select().from(checkouts).where(eq(checkouts.identityId, owner))
        .orderBy(desc(checkouts.createdAt), checkouts.id);
      return rows.map(view);
    }
    const rows = await this.db.select({ row: checkouts, ticket: tickets.status }).from(checkouts)
      .leftJoin(tickets, eq(tickets.orderId, checkouts.orderId)).orderBy(desc(checkouts.createdAt), checkouts.id);
    return rows.map(({ row, ticket }) => ({
      ...view(row), canRefund: !!this.provider && !!row.paymentIntentId && !row.refundRequestedAt &&
        !row.refundedCents && ["PAID", "REVIEW"].includes(row.status) &&
        (!row.orderId || ticket === "ACTIVE" || ticket === "FROZEN")
    }));
  }

  private async get(id: string, owner?: string) {
    const [row] = await this.db.select().from(checkouts).where(and(
      eq(checkouts.id, id), owner !== undefined ? eq(checkouts.identityId, owner) : undefined
    ));
    if (!row) throw new CheckoutConflict();
    return row;
  }

  async start(identityId: string, selection: Selection) {
    if (!this.provider) throw new CheckoutConflict();
    const row = await this.db.transaction(tx => reserve(tx, identityId, selection));
    if (!waiting.includes(row.status)) return { checkout: view(row) };
    return this.sync(row.id, identityId);
  }

  async cancel(id: string, owner: string) {
    await this.db.transaction(async tx => {
      const row = await lockRow(tx, id);
      if (row.identityId !== owner || !waiting.includes(row.status)) throw new CheckoutConflict();
      if (!row.cancelRequested) {
        await save(tx, row, { cancelRequested: true });
        await audit(tx, row, "CHECKOUT_CANCEL_REQUESTED", owner);
      }
    });
    return this.sync(id, owner);
  }

  async sync(id: string, owner?: string, sessionHint?: string) {
    const row = await this.get(id, owner);
    if (!this.provider || (sessionHint && row.sessionId && sessionHint !== row.sessionId)) throw new CheckoutConflict();
    if (!sessionHint && (unpaidEnd.includes(row.status) || ["REFUNDED", "LOST"].includes(row.status)))
      return { checkout: view(row) };
    const input = providerInput(row);
    // External calls stay outside DB transactions. Retry a lost create response
    // with the original key and exact original expiry, never a new payment.
    let sessionId = row.sessionId ?? sessionHint;
    if (!sessionId && row.expiresAt.getTime() <= Date.now()) {
      const ended = await this.db.transaction(async tx => {
        const current = await lockRow(tx, id);
        if (current.status !== "CREATING" || current.sessionId) return current;
        await release(tx, current);
        return save(tx, current, { status: current.cancelRequested ? "CANCELLED" : "EXPIRED", inventoryHeld: false });
      });
      return { checkout: view(ended) };
    }
    let state: HostedState;
    if (!sessionId) {
      state = await this.provider.create(input);
      sessionId = state.id;
      // Persist the binding before a possible cancellation or crash.
      if (state.status === "OPEN") {
        await this.db.transaction(tx => resultFromProvider(tx, id, state));
        state = await this.provider.retrieve(input, sessionId);
      }
    } else {
      state = await this.provider.retrieve(input, sessionId);
    }
    if (state.id !== sessionId) throw new PaymentUnconfirmed();
    if (state.status === "OPEN" && (row.cancelRequested || Date.now() >= row.expiresAt.getTime())) {
      state = await this.provider.expire(input, sessionId);
      if (state.id !== sessionId) throw new PaymentUnconfirmed();
    }
    let current = await this.db.transaction(tx => resultFromProvider(tx, id, state));
    if (current.status === "REFUND_PENDING" && current.refundRequestedAt && !state.refundPending)
      current = await this.sendRefund(current);
    // Links are returned only to the authenticated buyer for this request.
    const link = owner && current.status === "OPEN" && !current.cancelRequested &&
      current.expiresAt.getTime() > Date.now() && state.status === "OPEN" ? state.url : undefined;
    return { checkout: view(current), ...(link && { url: link }) };
  }

  async refund(id: string, actor: string) {
    if (!this.provider) throw new CheckoutConflict();
    const { row, requested } = await this.db.transaction(async tx => {
      const current = await lockRow(tx, id);
      if (current.status === "REFUNDED" || current.status === "REFUND_PENDING")
        return { row: current, requested: false };
      if (!["PAID", "REVIEW"].includes(current.status) || !current.paymentIntentId ||
          current.refundedCents || current.refundRequestedAt) throw new CheckoutConflict();
      if (current.orderId) {
        const [ticket] = await tx.select().from(tickets).where(eq(tickets.orderId, current.orderId)).for("update");
        if (!ticket || !["ACTIVE", "FROZEN"].includes(ticket.status)) throw new CheckoutConflict();
      }
      await updateAccess(tx, current, "REFUND_PENDING");
      return { row: await save(tx, current, { status: "REFUND_PENDING", refundRequestedAt: new Date() }, actor), requested: true };
    });
    return { checkout: view(requested ? await this.sendRefund(row) : row) };
  }

  private async sendRefund(row: Checkout) {
    // Never blindly replay outside the provider's idempotency window.
    if (!this.provider || !row.paymentIntentId || !row.refundRequestedAt) throw new CheckoutConflict();
    const outcome = Date.now() - row.refundRequestedAt.getTime() >= 23 * 3600_000
      ? "FAILED" : await this.provider.refund(providerInput(row), row.paymentIntentId, "refund:" + row.id);
    return this.db.transaction(async tx => {
      const current = await lockRow(tx, row.id);
      if (current.status !== "REFUND_PENDING" || outcome === "PENDING") return current;
      const status = outcome === "SUCCEEDED" ? "REFUNDED" : "REVIEW";
      if (status === "REVIEW") {
        await tx.insert(paymentSignals).values({
          id: "observed:failed:" + row.id, intent: row.paymentIntentId!, objectId: row.id, kind: "refund", outcome: "failed"
        }).onConflictDoNothing();
      }
      await updateAccess(tx, current, status);
      return save(tx, current, { status, refundedCents: status === "REFUNDED" ? row.amountCents : current.refundedCents });
    });
  }

  // Claim small batches so a slow or unavailable provider cannot monopolize the worker.
  async recoverDue() {
    if (!this.provider) return;
    const due = await this.db.transaction(async tx => {
      const rows = await tx.select({ id: checkouts.id }).from(checkouts)
        .where(and(inArray(checkouts.status, retryable), lte(checkouts.nextCheckAt, new Date())))
        .orderBy(asc(checkouts.nextCheckAt)).limit(5).for("update", { skipLocked: true });
      if (rows.length) await tx.update(checkouts).set({ nextCheckAt: new Date(Date.now() + 120_000) })
        .where(inArray(checkouts.id, rows.map(row => row.id)));
      return rows;
    });
    await Promise.all(due.map(async row => {
      try { await this.sync(row.id); }
      catch { console.warn("Checkout reconciliation pending."); }
    }));
  }

  // Called only after verifying the exact request body and sandbox event.
  async sessionEvent(eventId: string, checkoutId: string, sessionId: string) {
    const [duplicate] = await this.db.select().from(paymentSignals).where(eq(paymentSignals.id, eventId));
    if (duplicate) return;
    const [local] = await this.db.select({ id: checkouts.id }).from(checkouts).where(eq(checkouts.id, checkoutId));
    if (!local) return;
    // Record delivery only after reconciliation. A crash between the commits
    // will replay a read of the same session, never create a second charge.
    await this.sync(checkoutId, undefined, sessionId);
    await this.db.insert(paymentSignals).values({
      id: eventId, intent: checkoutId, objectId: sessionId, kind: "checkout", outcome: "synced"
    }).onConflictDoNothing();
  }

  async financialEvent(signal: Signal) {
    const bound = await this.db.transaction(async tx => {
      await intentLock(tx, signal.intent);
      const [created] = await tx.insert(paymentSignals).values(signal).onConflictDoNothing().returning();
      const [row] = await tx.select().from(checkouts).where(eq(checkouts.paymentIntentId, signal.intent)).for("update");
      if (!row) return null;
      if (["REFUNDED", "LOST"].includes(row.status)) return { id: row.id, refresh: false };
      if (!created) return { id: row.id, refresh: row.status === "DISPUTED" || row.status === "REFUND_PENDING" };
      const dispute = await disputeStatus(tx, signal.intent);
      // Freeze immediately, even during a provider outage. Won disputes and
      // external refunds require a fresh session read before restoring access.
      const status = dispute ?? (signal.kind === "refund" ? "REFUND_PENDING" : row.status);
      if (row.status !== status) {
        await updateAccess(tx, row, status);
        await save(tx, row, { status });
      }
      await audit(tx, row, signal.kind === "refund" ? "PROVIDER_REFUND_UPDATE" : "PROVIDER_DISPUTE_" +
        signal.outcome.toUpperCase(), null);
      return { id: row.id, refresh: !dispute };
    });
    if (bound?.refresh) await this.sync(bound.id);
    return !!bound;
  }
}
