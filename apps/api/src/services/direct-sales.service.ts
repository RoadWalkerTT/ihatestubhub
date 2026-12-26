import { randomUUID } from "node:crypto";
import { and, eq, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { isVerifiedFan, type IdentityVerificationAdapter } from "../adapters/identity.js";
import { MockPaymentAdapter, type PaymentAdapter } from "../adapters/payment.js";
import type { AppDb } from "../db/client.js";
import { directSales as sales, identities } from "../db/schema.js";
import { applyPendingDisputes } from "./dispute.service.js";
import { Settlements } from "./settlements.js";
import { TicketingService } from "./ticketing.service.js";

type Sale = typeof sales.$inferSelect;
type Selection = Pick<Sale, "requestId" | "eventId" | "tierId" | "identityId" | "quantity" | "amountCents" | "currency">;
const eligibility = {
  role: identities.role, isBanned: identities.isBanned,
  verificationLevel: identities.verificationLevel, verificationExpiresAt: identities.verificationExpiresAt
};
const holdMs = 10 * 60_000;
const callbackGraceMs = 30_000;

function receipt(sale: Sale, checkoutUrl?: string) {
  return { checkoutId: sale.id, status: sale.status, orderId: sale.orderId, expiresAt: sale.expiresAt, checkoutUrl };
}

export class DirectSalesService {
  private readonly settlements = new Settlements<Sale>();
  private readonly refunds = new Settlements<ReturnType<typeof receipt>>();
  private sweepCursor?: { deadline: string; id: string };

  constructor(
    private readonly db: AppDb,
    private readonly payments: PaymentAdapter,
    private readonly identity: IdentityVerificationAdapter
  ) {}

  async start(input: Selection) {
    const sale = await this.db.transaction(async tx => {
      // All reservations and settlements lock the buyer before the tier.
      // A retry after a lost response must also work when inventory is now zero.
      const [buyer] = await tx.select(eligibility).from(identities).where(eq(identities.id, input.identityId)).for("update");
      const [previous] = await tx.select().from(sales).where(and(
        eq(sales.identityId, input.identityId), eq(sales.requestId, input.requestId)
      ));
      if (previous) {
        if (previous.eventId !== input.eventId || previous.tierId !== input.tierId ||
          previous.quantity !== input.quantity || previous.amountCents !== input.amountCents ||
          previous.currency !== input.currency) throw new Error("Selection changed. Review the tickets again.");
        return previous;
      }
      const service = new TicketingService(tx, this.payments, this.identity);
      const quote = await service.directQuote(input, "reserve");
      const { ev, tier, subtotalCents } = quote;
      if (ev.allocation !== "DIRECT" || ev.startsAt.getTime() <= Date.now())
        throw new Error("Direct sales are closed.");
      if (!isVerifiedFan(buyer, ev.policyConfig.identityVerificationLevel))
        throw new Error("Verify your account before purchasing.");
      if (subtotalCents !== input.amountCents || ev.currency !== input.currency)
        throw new Error("Price changed. Review the tickets again.");
      if (quote.pending) throw new Error("Check the existing payment in your wallet first.");
      if (tier.allocatedCount + quote.held + input.quantity > tier.totalCapacity)
        throw new Error("Not enough tickets available. Choose another quantity or tier.");
      const [created] = await tx.insert(sales).values({
        ...input, id: randomUUID(), expiresAt: new Date(Math.min(ev.startsAt.getTime(), Date.now() + holdMs))
      }).returning();
      if (subtotalCents && this.payments.hostedCheckout) return created!;
      if (subtotalCents && !(this.payments instanceof MockPaymentAdapter))
        throw new Error("Direct sales require hosted checkout for paid tickets.");
      // Free tickets and the existing local payment simulator complete atomically.
      const { order } = await quote.issue();
      const [issued] = await tx.update(sales).set({
        status: "PAID", orderId: order.id, paymentIntentId: order.paymentIntentId
      }).where(eq(sales.id, created!.id)).returning();
      return issued!;
    });
    return this.reconcile(sale);
  }

  async status(id: string, identityId: string, cancel = false) {
    const [sale] = await this.db.select().from(sales).where(and(eq(sales.id, id), eq(sales.identityId, identityId)));
    if (sale) return this.reconcile(sale, { cancel });
  }

  async recheck(sale: Sale) {
    if (sale.refundId && ["REFUND_PENDING", "REFUND_REVIEW"].includes(sale.status)) {
      await this.reconcileRefund(sale.id, sale.refundId);
      return receipt(await this.find(sale.id));
    }
    if (!sale.sessionId) throw new Error("Checkout unavailable.");
    return this.reconcile(sale, { operator: true });
  }

  async webhook(sessionId: string, reference: string | undefined, failed: boolean) {
    const [sale] = await this.db.select().from(sales).where(reference ? eq(sales.id, reference) : eq(sales.sessionId, sessionId));
    if (!sale) return false;
    if (sale.sessionId && sale.sessionId !== sessionId) throw new Error("Incorrect checkout session.");
    await this.reconcile({ ...sale, sessionId }, { failed, webhook: true });
    return true;
  }

  private async reconcile(sale: Sale, options: {
    cancel?: boolean; failed?: boolean; webhook?: boolean; operator?: boolean
  } = {}) {
    const { cancel, failed = false, webhook, operator } = options;
    if (sale.status === "REFUND_PENDING")
      return operator && !sale.refundId ? receipt(sale) : this.refund(sale);
    if (sale.status !== "PENDING" && !(webhook && ["EXPIRED", "FAILED", "CANCELLED"].includes(sale.status)))
      return receipt(sale);
    const provider = this.payments.hostedCheckout;
    if (!provider) throw new Error("Hosted checkout unavailable.");
    if (!sale.sessionId && sale.expiresAt.getTime() <= Date.now()) {
      // A lost create response may still produce a signed webhook later.
      const [expired] = await this.db.update(sales).set({ status: "EXPIRED" }).where(and(
        eq(sales.id, sale.id), eq(sales.status, "PENDING"), isNull(sales.sessionId)
      )).returning();
      if (expired) return receipt(expired);
      return receipt(await this.find(sale.id));
    }
    const sessionId = sale.sessionId ?? await provider.create(sale);
    if (!sale.sessionId) {
      await this.db.update(sales).set({ sessionId }).where(and(eq(sales.id, sale.id), isNull(sales.sessionId)));
    }
    // A return URL never cancels a reservation. Explicit release requires
    // checking whether a racing payment completed first.
    if (!operator && (cancel || sale.expiresAt.getTime() <= Date.now())) await provider.expire(sessionId);
    const result = await provider.read(sale, sessionId, failed);
    const settle = () => this.db.transaction(async tx => {
      const [buyer] = await tx.select(eligibility).from(identities).where(eq(identities.id, sale.identityId)).for("update");
      const [current] = await tx.select().from(sales).where(eq(sales.id, sale.id)).for("update");
      if (!current || (current.sessionId && current.sessionId !== sessionId)) throw new Error("Checkout changed.");
      if (current.paymentIntentId || (current.status !== "PENDING" && result.status !== "PAID")) return current;
      let status: string = result.status;
      let orderId: string | undefined;
      if (result.status === "PAID") {
        // Reacquire the inventory lock before checking the deadline. After
        // expiry another buyer may already hold the last seat.
        const service = new TicketingService(tx, this.payments, this.identity);
        const quote = await service.directQuote(current, "settle");
        const { ev, tier, subtotalCents, withinLimit } = quote;
        if (current.status !== "PENDING" || current.expiresAt.getTime() <= Date.now() ||
          ev.startsAt.getTime() <= Date.now() || ev.allocation !== "DIRECT" ||
          !withinLimit || !isVerifiedFan(buyer, ev.policyConfig.identityVerificationLevel) ||
          tier.allocatedCount + current.quantity > tier.totalCapacity ||
          subtotalCents !== current.amountCents || ev.currency !== current.currency) {
          status = "REFUND_PENDING";
        } else {
          const { order } = await quote.issue(result.charge);
          orderId = order.id;
          await applyPendingDisputes(tx, result.charge.paymentIntentId, order);
        }
      } else if (cancel && result.status === "EXPIRED") status = "CANCELLED";
      const [row] = await tx.update(sales).set({
        sessionId, status, orderId,
        paymentIntentId: result.status === "PAID" ? result.charge.paymentIntentId : undefined
      }).where(eq(sales.id, current.id)).returning();
      return row!;
    });
    let updated: Sale;
    if (result.status === "PENDING" && !webhook) {
      // The session is already bound. Re-read after provider I/O without
      // rewriting PENDING. A webhook may still need to bind a lost session.
      updated = await this.find(sale.id);
      if (updated.sessionId !== sessionId) throw new Error("Checkout changed.");
    } else if (result.status === "PAID") {
      updated = await this.settlements.run(sale.id, sessionId, result.charge.paymentIntentId, settle);
    } else {
      updated = await settle();
    }
    if (!operator && updated.status === "REFUND_PENDING") return this.refund(updated);
    return receipt(updated, updated.status === "PENDING" && result.status === "PENDING" &&
      updated.expiresAt.getTime() > Date.now() && !cancel ? result.checkoutUrl : undefined);
  }

  private async find(id: string) {
    const [sale] = await this.db.select().from(sales).where(eq(sales.id, id));
    if (!sale) throw new Error("Purchase unavailable.");
    return sale;
  }

  // Persist the refund obligation before network I/O. Never mint on retry,
  // even if a provider response is lost and inventory later returns.
  private refund(sale: Sale) {
    if (!sale.paymentIntentId) throw new Error("Missing payment for refund.");
    return this.refunds.run(sale.id, sale.sessionId, sale.paymentIntentId, async () => {
      // A callback may have bound a refund while this row waited in a batch.
      const current = await this.find(sale.id);
      if (current.status !== "REFUND_PENDING") return receipt(current);
      return this.processRefund(current, current.refundId ?? undefined);
    });
  }

  // Signed callbacks and operator checks only inspect an existing refund.
  // They may recover its lost ID even after automatic creation has stopped.
  async reconcileRefund(id: string, refundId: string): Promise<void> {
    if (!refundId || !this.payments.hostedCheckout) return;
    const [sale] = await this.db.select().from(sales).where(eq(sales.id, id));
    if (!sale?.paymentIntentId || sale.orderId || !["REFUND_PENDING", "REFUND_REVIEW", "REFUNDED"].includes(sale.status)
      || (sale.refundId && sale.refundId !== refundId)) return;
    await this.processRefund(sale, refundId);
  }

  private async processRefund(sale: Sale, existingRefundId?: string, retry = true): Promise<ReturnType<typeof receipt>> {
    if (!sale.paymentIntentId || sale.orderId) throw new Error("Missing payment for refund.");
    const refund = !existingRefundId && Date.now() - sale.createdAt.getTime() >= 23 * 3600_000
      ? undefined
      : await this.payments.refundOriginalCharge({
        originalPaymentIntentId: sale.paymentIntentId, amountCents: sale.amountCents,
        currency: sale.currency, existingRefundId, idempotencyKey: "direct-refund:" + sale.id
      }).catch(() => { throw new Error("Refund confirmation unavailable."); });
    if (refund && (!refund.refundId || refund.amountCents !== sale.amountCents ||
      (existingRefundId && refund.refundId !== existingRefundId))) throw new Error("Refund confirmation unavailable.");
    const status = !refund || refund.status === "FAILED" ? "REFUND_REVIEW"
      : refund.status === "SUCCEEDED" ? "REFUNDED" : "REFUND_PENDING";
    // A later verified failure can reopen a successful refund for review.
    // An older pending observation must never undo a terminal decision.
    const unchanged = (row: Sale) => (status === row.status && row.refundId === refund?.refundId)
      || (status === "REFUND_PENDING" && row.refundId && row.status !== "REFUND_PENDING");
    if (!unchanged(sale)) {
      const [saved] = await this.db.update(sales).set({ status, refundId: refund?.refundId })
        .where(and(eq(sales.id, sale.id), eq(sales.status, sale.status),
          sale.refundId ? eq(sales.refundId, sale.refundId) : isNull(sales.refundId))).returning();
      if (saved) return receipt(saved);
    }
    const current = await this.find(sale.id);
    if (!refund || unchanged(current) || (current.refundId && current.refundId !== refund.refundId)) return receipt(current);
    // A competing outcome won during provider I/O. Resolve against the new
    // snapshot by ID only, or let the provider retry delivery on contention.
    if (!retry) throw new Error("Refund changed during verification. Retry later.");
    return this.processRefund(current, refund.refundId, false);
  }

  async sweep() {
    if (!this.payments.hostedCheckout) return;
    // Allow normal callbacks to arrive, then recover interrupted checkouts
    // while the hold is still valid. The worker must never open a new session.
    const now = Date.now();
    const cursor = this.sweepCursor;
    // Preserve PostgreSQL timestamp precision and break ties by purchase ID.
    const rows = await this.db.select({ sale: sales, deadline: sql<string>`${sales.expiresAt}::text` })
      .from(sales).where(and(
        or(
          and(eq(sales.status, "PENDING"), or(lte(sales.expiresAt, new Date(now)),
            and(isNotNull(sales.sessionId), lte(sales.createdAt, new Date(now - callbackGraceMs))))),
          eq(sales.status, "REFUND_PENDING")
        ),
        cursor ? sql`(${sales.expiresAt}, ${sales.id}) > (${cursor.deadline}::timestamptz, ${cursor.id})` : undefined
      )).orderBy(sales.expiresAt, sales.id).limit(51);
    const last = rows[49];
    this.sweepCursor = rows.length > 50 && last ? { deadline: last.deadline, id: last.sale.id } : undefined;
    for (const { sale: row } of rows.slice(0, 50)) {
      try { await this.reconcile(row); }
      catch { console.warn("Direct payment reconciliation deferred."); }
    }
  }
}
