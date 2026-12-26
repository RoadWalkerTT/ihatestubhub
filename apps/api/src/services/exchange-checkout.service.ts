import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { calculateResaleBreakdown, exchangeCloseTimeMs, isExchangeWindowOpen } from "@ihatestubhub/core";
import { isVerifiedFan } from "../adapters/identity.js";
import type { AutoPrice, CheckoutResult, HostedCheckout, SetupResult } from "../adapters/stripe-checkout.js";
import { applyPendingDisputes } from "./dispute.service.js";
import type { AppDb } from "../db/client.js";
import {
  events,
  exchangeListings as listings,
  exchangePayments as payments,
  identities,
  ticketTiers,
  tickets,
  waitlistEntries as queue
} from "../db/schema.js";
import type { ExchangeService } from "./exchange.service.js";

type Attempt = typeof payments.$inferSelect;
type Event = typeof events.$inferSelect;
type Entry = typeof queue.$inferSelect;
type Listing = typeof listings.$inferSelect;
type Outcome = { checkoutId: string; status: string; checkoutUrl?: string; kind: Attempt["kind"] };

function total(ev: Event, price: number) {
  return calculateResaleBreakdown(
    price,
    ev.policyConfig.feeAbsorptionPolicy,
    undefined,
    undefined,
    ev.currency
  ).buyerPaysCents;
}

async function eligible(db: AppDb, ev: Event, identityId: string) {
  const [buyer] = await db.select().from(identities).where(eq(identities.id, identityId)).for("update");
  if (!isVerifiedFan(buyer, ev.policyConfig.identityVerificationLevel))
    throw new Error("A verified customer account is required.");
  const held = await db
    .select({ id: tickets.id })
    .from(tickets)
    .where(
      and(
        eq(tickets.eventId, ev.id),
        eq(tickets.ownerIdentityId, identityId),
        inArray(tickets.status, [
          "ACTIVE",
          "RESERVED",
          "MATCHING_LOCKED",
          "LISTED_IN_POOL",
          "TRANSFER_PENDING"
        ])
      )
    );
  if (held.length >= ev.policyConfig.maxTicketsPerIdentity) throw new Error("Ticket limit reached.");
}

export class ExchangeCheckout {
  constructor(
    private readonly db: AppDb,
    private readonly provider: HostedCheckout,
    private readonly exchange: ExchangeService
  ) {}

  async join(eventId: string, tierId: string, identityId: string, limit?: number, at?: Date) {
    const enrollment = await this.db.transaction(async (tx) => {
      const [ev] = await tx.select().from(events).where(eq(events.id, eventId));
      if (
        !ev ||
        (ev.allocation !== "DIRECT" && ev.lotteryStatus !== "DRAWN") ||
        ev.externalIssuerWebhookUrl
      )
        throw new Error("Waitlist unavailable.");
      await eligible(tx, ev, identityId);
      const [tier] = await tx
        .select()
        .from(ticketTiers)
        .where(and(eq(ticketTiers.id, tierId), eq(ticketTiers.eventId, eventId)))
        .for("update");
      if (!tier || !tier.faceValueCents) throw new Error("Paid ticket tier required.");
      if (ev.allocation === "DIRECT" && tier.allocatedCount < tier.totalCapacity)
        throw new Error("Direct tickets are still available.");
      if (limit !== undefined && limit !== total(ev, tier.faceValueCents))
        throw new Error("Review the current Auto-Buy maximum.");
      const [current] = await tx
        .select()
        .from(queue)
        .where(
          and(
            eq(queue.eventId, eventId),
            eq(queue.identityId, identityId),
            inArray(queue.status, ["WAITING", "OFFERED", "SETUP_PENDING"])
          )
        )
        .for("update");
      const now = at ?? new Date();
      if (now.getTime() >= exchangeCloseTimeMs(ev.startsAt, ev.policyConfig))
        throw new Error("Waitlist unavailable.");
      if (
        current &&
        (current.tierId !== tierId || current.status === "OFFERED" || current.autoBuySetupIntentId)
      )
        throw new Error("An exchange entry is already active for this event.");
      if (current?.status === "SETUP_PENDING") {
        const [attempt] = await tx
          .select()
          .from(payments)
          .where(
            and(
              eq(payments.waitlistId, current.id),
              eq(payments.kind, "SETUP"),
              eq(payments.status, "PENDING")
            )
          );
        if (!attempt || attempt.amountCents !== limit)
          throw new Error("Finish or cancel the pending setup in Tickets.");
        return { attempt, entry: current };
      }
      const status = limit === undefined ? "WAITING" : "SETUP_PENDING";
      let entry: Entry;
      if (current) {
        const [updated] = await tx
          .update(queue)
          .set({ status, requestedQuantity: 1 })
          .where(eq(queue.id, current.id))
          .returning();
        entry = updated!;
      } else {
        const [last] = await tx
          .select({ position: sql<number>`coalesce(max(${queue.fifoPosition}),0)::int` })
          .from(queue)
          .where(and(eq(queue.eventId, eventId), eq(queue.tierId, tierId)));
        const [created] = await tx
          .insert(queue)
          .values({
            id: randomUUID(),
            eventId,
            tierId,
            identityId,
            status,
            fifoPosition: (last?.position ?? 0) + 1,
            requestedQuantity: 1
          })
          .returning();
        entry = created!;
      }
      if (limit === undefined) return { entry };
      // The signed-in request authorizes one seat in this event/tier up to
      // this exact total. No saved method is usable until setup is verified.
      const [attempt] = await tx
        .insert(payments)
        .values({
          id: randomUUID(),
          kind: "SETUP",
          identityId,
          waitlistId: entry.id,
          amountCents: limit,
          currency: ev.currency,
          createdAt: now
        })
        .returning();
      return { entry, attempt };
    });
    if (enrollment.attempt) return this.reconcile(enrollment.attempt, at);
    const matchOutcome = await this.exchange.tryMatchPool(eventId, tierId, at);
    return {
      waitlistEntry: enrollment.entry,
      matchOutcome: matchOutcome.waitlistEntryId === enrollment.entry.id ? matchOutcome : { matched: false }
    };
  }

  async cancel(waitlistId: string, identityId: string) {
    const sessionId = await this.db.transaction(async (tx) => {
      const [cancelled] = await tx
        .update(queue)
        .set({ status: "CANCELLED", autoBuySetupIntentId: null })
        .where(
          and(
            eq(queue.id, waitlistId),
            eq(queue.identityId, identityId),
            inArray(queue.status, ["WAITING", "SETUP_PENDING"])
          )
        )
        .returning();
      if (!cancelled) {
        // A client may retry after losing the response to a committed cancellation.
        const [previous] = await tx
          .select({ id: queue.id })
          .from(queue)
          .where(and(eq(queue.id, waitlistId), eq(queue.identityId, identityId), eq(queue.status, "CANCELLED")));
        if (previous) return;
        throw new Error("Entry is unavailable or already reserved.");
      }
      const [setup] = await tx
        .update(payments)
        .set({ status: "CANCELLED" })
        .where(and(eq(payments.waitlistId, waitlistId), eq(payments.kind, "SETUP")))
        .returning();
      return setup?.sessionId;
    });
    if (sessionId) await this.provider.expire(sessionId);
  }

  async reserveAuto(tx: AppDb, ev: Event, listing: Listing, entry: Entry, now: Date) {
    const [consent] = await tx
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.waitlistId, entry.id),
          eq(payments.kind, "SETUP"),
          eq(payments.status, "READY"),
          eq(payments.identityId, entry.identityId)
        )
      );
    const amountCents = total(ev, listing.listedPriceCents);
    if (
      !consent ||
      consent.setupIntentId !== entry.autoBuySetupIntentId ||
      consent.currency !== ev.currency ||
      amountCents > consent.amountCents
    )
      throw new Error("Auto-Buy authorization unavailable.");
    await eligible(tx, ev, entry.identityId);
    const [attempt] = await tx
      .insert(payments)
      .values({
        id: randomUUID(),
        kind: "AUTO",
        waitlistId: entry.id,
        listingId: listing.id,
        identityId: entry.identityId,
        amountCents,
        currency: ev.currency,
        setupIntentId: entry.autoBuySetupIntentId,
        createdAt: now
      })
      .returning();
    return attempt!;
  }

  async startManual(waitlistId: string, identityId: string, at?: Date) {
    const now = at ?? new Date();
    const attempt = await this.db.transaction(async (tx) => {
      const [listing] = await tx
        .select()
        .from(listings)
        .where(
          and(eq(listings.lockedByWaitlistId, waitlistId), inArray(listings.status, ["LOCKED", "CHECKOUT"]))
        )
        .for("update");
      const [entry] = await tx
        .select()
        .from(queue)
        .where(
          and(
            eq(queue.id, waitlistId),
            eq(queue.identityId, identityId),
            eq(queue.status, "OFFERED"),
            eq(queue.requestedQuantity, 1),
            isNull(queue.autoBuySetupIntentId)
          )
        );
      if (!listing || !entry || !listing.lockExpiresAt) throw new Error("Manual offer unavailable.");
      const [ev] = await tx.select().from(events).where(eq(events.id, entry.eventId));
      if (!ev) throw new Error("Event unavailable.");
      await eligible(tx, ev, identityId);
      if (listing.status === "CHECKOUT") {
        const [active] = await tx
          .select()
          .from(payments)
          .where(and(eq(payments.waitlistId, waitlistId), eq(payments.kind, "MANUAL")));
        if (!active) throw new Error("Reservation changed.");
        return active;
      }
      await this.exchange.verifyManualHold(tx, listing, identityId, at);
      if (!isExchangeWindowOpen(ev.startsAt, ev.policyConfig, at ?? new Date()))
        throw new Error("Waitlist offer expired.");
      await tx.update(listings).set({ status: "CHECKOUT" }).where(eq(listings.id, listing.id));
      const [created] = await tx
        .insert(payments)
        .values({
          id: randomUUID(),
          kind: "MANUAL",
          identityId,
          listingId: listing.id,
          waitlistId,
          amountCents: total(ev, listing.listedPriceCents),
          currency: ev.currency,
          createdAt: now
        })
        .returning();
      return created!;
    });
    return this.reconcile(attempt, at);
  }

  async status(id: string, identityId: string) {
    const [attempt] = await this.db
      .select()
      .from(payments)
      .where(and(eq(payments.id, id), eq(payments.identityId, identityId)));
    if (attempt) return this.reconcile(attempt);
  }

  async webhook(sessionId: string, reference: string | undefined, failed: boolean) {
    const [attempt] = await this.db
      .select()
      .from(payments)
      .where(reference ? eq(payments.id, reference) : eq(payments.sessionId, sessionId));
    if (!attempt || attempt.kind === "AUTO") return false;
    if (attempt.sessionId && attempt.sessionId !== sessionId) throw new Error("Incorrect exchange session.");
    // No buyer can reach a session until its binding commits. A callback
    // racing session creation will be retried after the provider ID is saved.
    if (!attempt.sessionId && attempt.status === "PENDING") throw new Error("Checkout binding pending.");
    await this.reconcile(attempt, undefined, failed);
    return true;
  }

  private async auto(attempt: Attempt, now: Date, inspect: boolean) {
    const [consent] = await this.db
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.waitlistId, attempt.waitlistId),
          eq(payments.kind, "SETUP"),
          eq(payments.status, "READY")
        )
      );
    if (
      !attempt.setupIntentId ||
      !consent ||
      consent.setupIntentId !== attempt.setupIntentId ||
      consent.currency !== attempt.currency ||
      consent.identityId !== attempt.identityId
    )
      throw new Error("Missing consent.");
    const price: AutoPrice = {
      ...attempt,
      setupIntentId: attempt.setupIntentId,
      consentId: consent.id,
      limit: consent.amountCents
    };
    let intentId = attempt.paymentIntentId;
    if (!intentId) {
      if (inspect) throw new Error("Missing payment reference.");
      const created = await this.provider.createAuto(price);
      const [bound] = await this.db
        .update(payments)
        .set({ paymentIntentId: created })
        .where(
          and(eq(payments.id, attempt.id), eq(payments.status, "PENDING"), isNull(payments.paymentIntentId))
        )
        .returning();
      if (!bound) return { status: "PENDING" } as const;
      intentId = created;
    }
    const [reservation] = await this.db
      .select({
        lockExpiresAt: listings.lockExpiresAt,
        startsAt: events.startsAt,
        policy: events.policyConfig,
        role: identities.role,
        isBanned: identities.isBanned,
        verificationLevel: identities.verificationLevel,
        verificationExpiresAt: identities.verificationExpiresAt
      })
      .from(listings)
      .innerJoin(events, eq(events.id, listings.eventId))
      .innerJoin(identities, eq(identities.id, attempt.identityId))
      .where(and(eq(listings.id, attempt.listingId!), eq(listings.lockedByWaitlistId, attempt.waitlistId)));
    if (!reservation?.lockExpiresAt) throw new Error("Missing Auto-Buy deadline.");
    // Recovery can run much later than the match. Cancel unconfirmed intents
    // after expiry or loss of verification, but still reconcile a charge in flight.
    const decisionAt = new Date(Math.max(now.getTime(), Date.now()));
    const canConfirm =
      reservation.lockExpiresAt > decisionAt &&
      isExchangeWindowOpen(reservation.startsAt, reservation.policy, decisionAt) &&
      isVerifiedFan(reservation, reservation.policy.identityVerificationLevel);
    const confirmBeforeMs = Math.min(
      reservation.lockExpiresAt.getTime(), exchangeCloseTimeMs(reservation.startsAt, reservation.policy)
    );
    return this.provider.readAuto(price, intentId, inspect ? "inspect" : canConfirm ? "confirm" : "expire", confirmBeforeMs);
  }

  private async observe(attempt: Attempt, now: Date, failed: boolean): Promise<CheckoutResult | SetupResult> {
    const [reservation] = await this.db
      .select({ startsAt: events.startsAt, policy: events.policyConfig, hold: listings.lockExpiresAt })
      .from(queue)
      .innerJoin(events, eq(events.id, queue.eventId))
      .leftJoin(listings, and(eq(listings.lockedByWaitlistId, queue.id), eq(listings.id, attempt.listingId ?? "")))
      .where(eq(queue.id, attempt.waitlistId));
    if (!reservation || (attempt.kind !== "SETUP" && !reservation.hold))
      throw new Error("Exchange reservation missing.");
    // Apply the event cutoff to older offers too, even if their recorded
    // reservation deadline falls after the exchange window.
    const deadline = Math.min(exchangeCloseTimeMs(reservation.startsAt, reservation.policy),
      reservation.hold?.getTime() ?? Infinity);
    const expired = () => Math.max(now.getTime(), Date.now()) >= deadline;
    // An unbound session has never been returned to the buyer. An unbound
    // automatic intent cannot have been confirmed. Stop retrying creation
    // at the reservation deadline, even during a provider outage.
    if (!attempt.sessionId && !attempt.paymentIntentId) {
      if (expired() || (attempt.kind === "SETUP" && now.getTime() >= attempt.createdAt.getTime() + 900000))
        return { status: "EXPIRED" };
    }
    if (attempt.kind === "AUTO") return this.auto(attempt, now, false);
    let session = attempt.sessionId;
    if (!session) {
      const created =
        attempt.kind === "SETUP"
          ? await this.provider.createSetup(attempt)
          : await this.provider.create(attempt);
      const [bound] = await this.db
        .update(payments)
        .set({ sessionId: created })
        .where(and(eq(payments.id, attempt.id), isNull(payments.sessionId), eq(payments.status, "PENDING")))
        .returning();
      if (!bound) return { status: "PENDING" };
      session = created;
    }
    if (expired()) await this.provider.expire(session);
    if (attempt.kind === "SETUP") {
      if (expired()) return { status: "EXPIRED" };
      const setup = await this.provider.readSetup(attempt, session);
      return expired() ? { status: "EXPIRED" } : setup;
    }
    const observed = await this.provider.read(attempt, session, failed);
    if (observed.status === "PENDING" && expired()) return { status: "PENDING" };
    return observed;
  }

  // Organizer checks can complete a paid sale, but cannot create or expire
  // sessions, activate Auto-Buy consent, or initiate a provider operation.
  async recheck(attempt: Attempt) {
    if (attempt.status !== "PENDING" || attempt.kind === "SETUP")
      throw new Error("Payment is not open for review.");
    const now = new Date();
    if (attempt.kind === "AUTO") return this.apply(attempt, undefined, await this.auto(attempt, now, true));
    if (!attempt.sessionId) throw new Error("Missing checkout reference.");
    return this.apply(attempt, undefined, await this.provider.read(attempt, attempt.sessionId, false));
  }

  async reconcile(attempt: Attempt, at?: Date, failed = false): Promise<Outcome> {
    const info = { checkoutId: attempt.id, kind: attempt.kind };
    if (attempt.status !== "PENDING") return { ...info, status: attempt.status };
    const result = await this.observe(attempt, at ?? new Date(), failed).catch(() => {
      throw new Error("Payment verification unavailable. Retry from Tickets.");
    });
    return this.apply(attempt, at, result);
  }

  private async apply(attempt: Attempt, at: Date | undefined, result: CheckoutResult | SetupResult): Promise<Outcome> {
    const now = at ?? new Date();
    const info = { checkoutId: attempt.id, kind: attempt.kind };
    if (result.status === "PENDING") return { ...info, ...result };
    const updated = await this.db.transaction(async (tx) => {
      const [entry] = await tx.select().from(queue).where(eq(queue.id, attempt.waitlistId)).for("update");
      const [current] = await tx.select().from(payments).where(eq(payments.id, attempt.id)).for("update");
      if (!entry || !current || current.identityId !== entry.identityId)
        throw new Error("Exchange entry missing.");
      if (current.status !== "PENDING") return { status: current.status };
      if (current.fulfillmentFailed && result.status !== "PAID")
        throw new Error("Previously verified payment requires review.");
      if (
        result.status === "EXPIRED" &&
        !attempt.sessionId &&
        !attempt.paymentIntentId &&
        (current.sessionId || current.paymentIntentId)
      )
        return { status: "PENDING" };
      if (attempt.kind === "SETUP") {
        if (entry.status !== "SETUP_PENDING" || result.status === "PAID") throw new Error("Setup changed.");
        await tx
          .update(queue)
          .set(
            result.status === "READY"
              ? { status: "WAITING", autoBuySetupIntentId: result.setupIntentId }
              : { status: "EXPIRED" }
          )
          .where(eq(queue.id, entry.id));
      } else {
        const [listing] = await tx
          .select()
          .from(listings)
          .where(
            and(
              eq(listings.id, attempt.listingId!),
              eq(listings.lockedByWaitlistId, entry.id),
              eq(listings.status, "CHECKOUT")
            )
          )
          .for("update");
        const [ev] = await tx.select().from(events).where(eq(events.id, entry.eventId));
        if (
          !listing ||
          !ev ||
          entry.status !== "OFFERED" ||
          ev.currency !== attempt.currency ||
          total(ev, listing.listedPriceCents) !== attempt.amountCents ||
          result.status === "READY"
        )
          throw new Error("Exchange reservation changed.");
        if (result.status === "PAID") {
          await eligible(tx, ev, entry.identityId);
          const sale = await this.exchange.recordSale(tx, {
            ev,
            listing,
            buyerEntry: entry,
            now,
            buyerCharge: result.charge
          });
          await applyPendingDisputes(tx, result.charge.paymentIntentId, {
            id: sale.buyerOrderId!,
            eventId: ev.id,
            identityId: entry.identityId
          });
        } else {
          // Return to the regular expiry worker only after a terminal result.
          await tx
            .update(listings)
            .set({ status: "LOCKED", lockExpiresAt: now })
            .where(eq(listings.id, listing.id));
        }
      }
      await tx
        .update(payments)
        .set({
          status: result.status,
          fulfillmentFailed: false,
          setupIntentId: result.status === "READY" ? result.setupIntentId : current.setupIntentId,
          paymentIntentId: result.status === "PAID" ? result.charge.paymentIntentId : current.paymentIntentId
        })
        .where(eq(payments.id, current.id));
      return { status: result.status, entry };
    }).catch(async (error) => {
      if (result.status === "PAID") {
        await this.db.update(payments)
          .set({ fulfillmentFailed: true })
          .where(and(eq(payments.id, attempt.id), eq(payments.status, "PENDING")));
      }
      throw error;
    });
    if (updated.entry && result.status === "READY") {
      await this.exchange.tryMatchPool(updated.entry.eventId, updated.entry.tierId, at);
    }
    return { ...info, status: updated.status };
  }

  async recover(at?: Date) {
    const now = at ?? new Date();
    // Poll incomplete charges and close open hosted sessions at the hold
    // deadline. One unreachable provider operation must not stall other seats.
    const due = await this.db
      .select({ id: payments.id, kind: payments.kind })
      .from(payments)
      .where(and(eq(payments.status, "PENDING"), lte(payments.checkAfter, now)))
      .orderBy(asc(payments.checkAfter), asc(payments.id))
      .limit(50);
    for (const candidate of due) {
      const [attempt] = await this.db
        .update(payments)
        .set({ checkAfter: new Date(now.getTime() + (candidate.kind === "SETUP" ? 300000 : 30000)) })
        .where(
          and(eq(payments.id, candidate.id), eq(payments.status, "PENDING"), lte(payments.checkAfter, now))
        )
        .returning();
      if (!attempt) continue;
      try {
        await this.reconcile(attempt, at);
      } catch {
        console.warn("Exchange payment still unresolved.");
      }
    }
  }
}
