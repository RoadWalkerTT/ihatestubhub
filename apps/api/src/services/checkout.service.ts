import { randomUUID } from "node:crypto";
import { and, eq, isNull, or } from "drizzle-orm";
import type { IdentityVerificationAdapter } from "../adapters/identity.js";
import type { PaymentAdapter } from "../adapters/payment.js";
import type { HostedCheckout } from "../adapters/stripe-checkout.js";
import { applyPendingDisputes } from "./dispute.service.js";
import type { AppDb } from "../db/client.js";
import { hostedCheckouts, identities } from "../db/schema.js";
import { Settlements } from "./settlements.js";
import { TicketingService } from "./ticketing.service.js";

type Attempt = typeof hostedCheckouts.$inferSelect;

export class CheckoutService {
  private readonly settlements = new Settlements<{ checkoutId: string; status: string }>();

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
      if (current?.status === "PENDING") return { attempt: current };
      if (current?.status === "PAID") throw new Error("Already paid.");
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
      return { attempt: attempt! };
    });
    if (reservation.free) return reservation.free;
    const attempt = reservation.attempt;
    if (!attempt.sessionId) {
      const sessionId = await this.provider.create(attempt);
      await this.bind(attempt.id, sessionId);
    }
    return this.status(attempt.id, identityId);
  }

  private async bind(id: string, sessionId: string) {
    await this.db
      .update(hostedCheckouts)
      .set({ sessionId })
      .where(and(eq(hostedCheckouts.id, id), isNull(hostedCheckouts.sessionId)));
  }

  async status(id: string, identityId: string) {
    const [attempt] = await this.db
      .select()
      .from(hostedCheckouts)
      .where(and(eq(hostedCheckouts.id, id), eq(hostedCheckouts.identityId, identityId)));
    if (!attempt) throw new Error("Checkout not found.");
    return this.reconcile(attempt, false);
  }

  async webhook(sessionId: string, reference: string | undefined, failed: boolean) {
    const [attempt] = await this.db
      .select()
      .from(hostedCheckouts)
      .where(reference ? eq(hostedCheckouts.id, reference) : eq(hostedCheckouts.sessionId, sessionId));
    if (!attempt || (attempt.sessionId && attempt.sessionId !== sessionId)) return;
    // A signed event can arrive after a lost create response. The retrieved
    // session still has to match the persisted price and reference.
    await this.reconcile({ ...attempt, sessionId }, failed);
  }

  private async reconcile(attempt: Attempt, failed: boolean) {
    const checkoutId = attempt.id;
    const sessionId = attempt.sessionId;
    if (!sessionId || attempt.status !== "PENDING") return { checkoutId, status: attempt.status };
    const result = await this.provider.read(attempt, sessionId, failed);
    if (result.status === "PENDING") return { checkoutId, ...result };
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
      if (current.status !== "PENDING") return { checkoutId, status: current.status };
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
          .set({ fulfillmentFailed: true, sessionId })
          .where(and(
            eq(hostedCheckouts.id, checkoutId),
            eq(hostedCheckouts.status, "PENDING"),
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
