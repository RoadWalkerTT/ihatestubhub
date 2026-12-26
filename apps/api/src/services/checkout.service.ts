import { randomUUID } from "node:crypto";
import { and, eq, gt, isNotNull, isNull, lte, or } from "drizzle-orm";
import type { IdentityVerificationAdapter } from "../adapters/identity.js";
import type { PaymentAdapter } from "../adapters/payment.js";
import type { HostedCheckout } from "../adapters/stripe-checkout.js";
import { applyPendingDisputes } from "./dispute.service.js";
import type { AppDb } from "../db/client.js";
import { events, hostedCheckouts, identities, lotteryEntries } from "../db/schema.js";
import { Settlements } from "./settlements.js";
import { TicketingService } from "./ticketing.service.js";

type Attempt = typeof hostedCheckouts.$inferSelect;

export class CheckoutService {
  private readonly settlements = new Settlements<{ checkoutId: string; status: string }>();
  private sweepCursor?: string;

  constructor(
    private readonly db: AppDb,
    private readonly provider: HostedCheckout,
    private readonly payments: PaymentAdapter,
    private readonly identity: IdentityVerificationAdapter
  ) {}

  async start(entryId: string, identityId: string) {
    // Persist the idempotency key before contacting Stripe. Never hold a DB
    // transaction open while waiting for a network call.
    const reservation = await this.db.transaction(async (tx) => {
      const [actor] = await tx.select().from(identities).where(eq(identities.id, identityId)).for("update");
      if (!actor || actor.isBanned || actor.role === "INACTIVE") throw new Error("Account unavailable.");
      const ticketing = new TicketingService(tx, this.payments, this.identity);
      const input = { lotteryEntryId: entryId, identityId };
      const { ev, subtotalCents } = await ticketing.lotteryQuote(input);
      const [current] = await tx.select().from(hostedCheckouts).where(eq(hostedCheckouts.entryId, entryId));
      if (current?.status === "PENDING") return { attempt: current, startsAt: ev.startsAt };
      if (current?.status === "PAID") throw new Error("Already paid.");
      if (ev.startsAt.getTime() <= Date.now()) throw new Error("Lottery claims are closed.");
      if (!subtotalCents) return { free: await ticketing.issueLotteryWin(input) };
      if (current) await tx.delete(hostedCheckouts).where(eq(hostedCheckouts.id, current.id));
      const [attempt] = await tx
        .insert(hostedCheckouts)
        .values({
          id: randomUUID(),
          entryId,
          identityId,
          amountCents: subtotalCents,
          currency: ev.currency
        })
        .returning();
      return { attempt: attempt!, startsAt: ev.startsAt };
    });
    if (reservation.free) return reservation.free;
    const attempt = reservation.attempt;
    if (!attempt.sessionId) {
      // Retrying a lost response must not start a fresh checkout after cutoff.
      if (reservation.startsAt.getTime() <= Date.now()) throw new Error("Lottery claims are closed.");
      const sessionId = await this.provider.create(attempt);
      await this.bind(attempt.id, sessionId);
    }
    return this.status(attempt.id, identityId);
  }

  private async bind(id: string, sessionId: string) {
    await this.db
      .update(hostedCheckouts)
      .set({ sessionId })
      .where(and(eq(hostedCheckouts.id, id), eq(hostedCheckouts.status, "PENDING"), isNull(hostedCheckouts.sessionId)));
  }

  private checkouts() {
    return this.db
      .select({ attempt: hostedCheckouts, startsAt: events.startsAt })
      .from(hostedCheckouts)
      .innerJoin(lotteryEntries, eq(lotteryEntries.id, hostedCheckouts.entryId))
      .innerJoin(events, eq(events.id, lotteryEntries.eventId));
  }

  async sweep() {
    // Also check older bound sessions while the event is still in the future.
    // A buyer may close the browser and miss both callback and return. Never
    // create a session here or reopen a verified failure awaiting review.
    const now = new Date();
    const rows = await this.checkouts()
      .where(and(eq(hostedCheckouts.status, "PENDING"), eq(hostedCheckouts.fulfillmentFailed, false),
        or(lte(events.startsAt, now), and(isNotNull(hostedCheckouts.sessionId),
          lte(hostedCheckouts.createdAt, new Date(now.getTime() - 30_000)))),
        this.sweepCursor ? gt(hostedCheckouts.id, this.sweepCursor) : undefined))
      .orderBy(hostedCheckouts.id)
      .limit(50);
    this.sweepCursor = rows.length === 50 ? rows.at(-1)!.attempt.id : undefined;
    for (const { attempt, startsAt } of rows) {
      try {
        if (!attempt.sessionId) {
          // No URL was returned. A lost response can still be reconciled by
          // a signed callback, without reopening a new payment session.
          await this.db.update(hostedCheckouts).set({ status: "EXPIRED" }).where(and(
            eq(hostedCheckouts.id, attempt.id), eq(hostedCheckouts.status, "PENDING"),
            isNull(hostedCheckouts.sessionId), eq(hostedCheckouts.fulfillmentFailed, false)
          ));
        } else await this.reconcile(attempt, false, startsAt);
      }
      catch { console.warn("Lottery checkout reconciliation deferred."); }
    }
  }

  async status(id: string, identityId: string, inspect = false) {
    const [row] = await this.checkouts()
      .where(and(eq(hostedCheckouts.id, id), eq(hostedCheckouts.identityId, identityId)));
    if (!row) throw new Error("Checkout not found.");
    return this.reconcile(row.attempt, false, row.startsAt, { inspect });
  }

  async webhook(sessionId: string, reference: string | undefined, failed: boolean) {
    const [row] = await this.checkouts()
      .where(reference ? eq(hostedCheckouts.id, reference) : eq(hostedCheckouts.sessionId, sessionId));
    if (!row || (row.attempt.sessionId && row.attempt.sessionId !== sessionId)) return;
    // A signed event can arrive after a lost create response. The retrieved
    // session still has to match the persisted price and reference.
    await this.reconcile(row.attempt, failed, row.startsAt, { webhookSession: sessionId });
  }

  private async reconcile(
    attempt: Attempt, failed: boolean, startsAt: Date,
    { inspect, webhookSession }: { inspect?: boolean; webhookSession?: string } = {}
  ) {
    const checkoutId = attempt.id;
    const sessionId = attempt.sessionId ?? webhookSession;
    const unboundCallback = !attempt.sessionId && !!webhookSession;
    if (!sessionId || (attempt.status !== "PENDING" && !(unboundCallback && attempt.status === "EXPIRED")))
      return { checkoutId, status: attempt.status };
    // Expiry may race a successful payment. Always read the authoritative
    // result before releasing a checkout and never return a stale payment link.
    if (!inspect && attempt.sessionId && startsAt.getTime() <= Date.now()) await this.provider.expire(sessionId);
    const result = await this.provider.read(attempt, sessionId, failed);
    if (result.status === "PENDING") {
      if (unboundCallback) await this.bind(checkoutId, sessionId);
      return startsAt.getTime() <= Date.now() ? { checkoutId, status: result.status } : { checkoutId, ...result };
    }
    const settle = () => this.db.transaction(async (tx) => {
      // Serialize concurrent browser returns, webhook deliveries and erasure
      // on the same identity as start(). Re-check status after the network call.
      await tx
        .select({ id: identities.id })
        .from(identities)
        .where(eq(identities.id, attempt.identityId))
        .for("update");
      const [current] = await tx
        .select()
        .from(hostedCheckouts)
        .where(eq(hostedCheckouts.id, checkoutId))
        .for("update");
      if (!current || (current.sessionId && current.sessionId !== sessionId))
        throw new Error("Checkout changed.");
      const recovered = unboundCallback && result.status === "PAID" &&
        current.status === "EXPIRED" && !current.sessionId;
      if (current.status !== "PENDING" && !recovered) return { checkoutId, status: current.status };
      if (current.fulfillmentFailed && result.status !== "PAID")
        throw new Error("Previously verified payment requires review.");
      if (result.status === "PAID") {
        const { order } = await new TicketingService(tx, this.payments, this.identity).issueLotteryWin(
          {
            lotteryEntryId: current.entryId,
            identityId: current.identityId
          },
          { amountCents: current.amountCents, currency: current.currency, charge: result.charge }
        );
        await applyPendingDisputes(tx, result.charge.paymentIntentId, order);
      }
      await tx
        .update(hostedCheckouts)
        .set({
          sessionId,
          status: result.status,
          fulfillmentFailed: false,
          paymentIntentId: result.status === "PAID" ? result.charge.paymentIntentId : null
        })
        .where(eq(hostedCheckouts.id, checkoutId));
      return { checkoutId, status: result.status };
    }).catch(async (error) => {
      // Persist verified-but-unfulfilled payments outside the rolled-back transaction.
      // A racing successful callback must always take precedence.
      if (result.status === "PAID") {
        await this.db.update(hostedCheckouts)
          .set({ status: "PENDING", fulfillmentFailed: true, sessionId })
          .where(and(
            eq(hostedCheckouts.id, checkoutId),
            or(eq(hostedCheckouts.status, "PENDING"), unboundCallback
              ? and(eq(hostedCheckouts.status, "EXPIRED"), isNull(hostedCheckouts.sessionId)) : undefined),
            or(isNull(hostedCheckouts.sessionId), eq(hostedCheckouts.sessionId, sessionId))
          ));
      }
      throw error;
    });
    return result.status === "PAID"
      ? this.settlements.run(checkoutId, sessionId, result.charge.paymentIntentId, settle)
      : settle();
  }
}
