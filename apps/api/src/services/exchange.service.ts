import crypto from "node:crypto";
import { and, asc, count, desc, eq, exists, gt, inArray, isNull, lte, sql } from "drizzle-orm";
import {
  assertResalePriceAllowed,
  assertValidTicketTransition,
  calculateResaleBreakdown,
  exchangeCloseTimeMs,
  isExchangeWindowOpen,
  selectSettlementRoute,
  type TicketStatus
} from "@ihatestubhub/core";
import type { AppDb } from "../db/client.js";
import {
  events,
  exchangeChargeAttempts as attempts,
  exchangeListings,
  identities,
  orders,
  pendingSettlements,
  ticketAuditEvents,
  tickets,
  ticketTiers,
  ticketTransfers,
  waitlistEntries
} from "../db/schema.js";
import type { DistributedLock } from "../adapters/cache.js";
import type { ExternalIssuerAdapter } from "../adapters/external-issuer.js";
import { IssuerSync } from "./issuer-sync.service.js";
import { effectiveVerificationLevel, isVerifiedFan } from "../adapters/identity.js";
import { ExchangeCheckout } from "./exchange-checkout.service.js";
import {
  currentInvitation, expireLockedTransfers, noPendingTransfer, outsidePool, REDACTED_TRANSFER_EMAIL, unspentTicket
} from "./transfer-lifecycle.js";
import { ChargeDeclined, type ChargeResult, type PaymentAdapter } from "../adapters/payment.js";

function uid(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

type PoolListing = typeof exchangeListings.$inferSelect;
type Buyer = typeof waitlistEntries.$inferSelect;
type MarketEvent = typeof events.$inferSelect;
class ReservationConflict extends Error {}

function chargeRequest(ev: MarketEvent, listing: PoolListing, entry: Buyer) {
  const kind = entry.autoBuySetupIntentId ? "exchange-charge" : "exchange-manual";
  return {
    idempotencyKey: `${kind}:${listing.id}:${entry.id}`,
    identityId: entry.identityId, eventId: ev.id, currency: ev.currency,
    amountCents: calculateResaleBreakdown(
      listing.listedPriceCents, ev.policyConfig.feeAbsorptionPolicy, undefined, undefined, ev.currency
    ).buyerPaysCents
  };
}

function poolSource(db: AppDb, listing: PoolListing, state: "LISTED_IN_POOL" | "MATCHING_LOCKED") {
  return and(
    eq(tickets.id, listing.ticketId), eq(tickets.status, state),
    eq(tickets.ownerIdentityId, listing.sellerIdentityId), eq(tickets.eventId, listing.eventId),
    eq(tickets.tierId, listing.tierId), noPendingTransfer(db), unspentTicket(db)
  );
}

async function returnReservation(tx: AppDb, listing: PoolListing, entryId: string, now: Date) {
  const [released] = await tx.update(tickets)
    .set({ status: "LISTED_IN_POOL", updatedAt: now })
    .where(poolSource(tx, listing, "MATCHING_LOCKED")).returning();
  const [expired] = await tx.update(waitlistEntries)
    .set({ status: "EXPIRED" })
    .where(and(eq(waitlistEntries.id, entryId), eq(waitlistEntries.status, "OFFERED"),
      eq(waitlistEntries.eventId, listing.eventId), eq(waitlistEntries.tierId, listing.tierId))).returning();
  if (!released || !expired) throw new ReservationConflict("Exchange reservation changed.");
}

export interface ExchangeMatchOutcome {
  issuerSync?: "PENDING" | "CONFIRMED";
  matched: boolean;
  mode?: "AUTO_BUY_SETTLED" | "MANUAL_OFFER_LOCKED" | "PAYMENT_PENDING";
  listingId?: string;
  waitlistEntryId?: string;
  revokedTicketId?: string;
  newTicketId?: string;
  buyerOrderId?: string;
  settlementRoute?: "NATIVE_REFUND" | "FALLBACK_PAYOUT_OR_CREDIT";
  settlementRefId?: string;
  breakdown?: ReturnType<typeof calculateResaleBreakdown>;
}

export class ExchangeService {
  private chargeCursor?: string;
  readonly checkout?: ExchangeCheckout;
  readonly issuer: IssuerSync;
  constructor(
    private readonly db: AppDb,
    private readonly paymentAdapter: PaymentAdapter,
    externalIssuerAdapter?: ExternalIssuerAdapter,
    private readonly distributedLock?: DistributedLock
  ) {
    this.issuer = new IssuerSync(db, paymentAdapter.hostedCheckout ? undefined : externalIssuerAdapter);
    if (paymentAdapter.hostedCheckout) this.checkout = new ExchangeCheckout(db,paymentAdapter.hostedCheckout,this);
  }

  /**
   * Lists a verified ticket into the official Face-Value Exchange Pool.
   * Price is strictly derived from immutable ledger `faceValueCents` (optional
   * requestedPriceCents is validated against anti-scalping cap and rejected if above face value).
   */
  async listTicketInPool(input: {
    ticketId: string;
    sellerIdentityId: string;
    requestedPriceCents?: number;
    now?: Date;
  }) {
    const now = input.now ?? new Date();
    const [tkt] = await this.db.select().from(tickets).where(eq(tickets.id, input.ticketId));
    if (!tkt) throw new Error("Ticket not found.");
    if (tkt.ownerIdentityId !== input.sellerIdentityId) {
      throw new Error("Only the current verified ticket owner can return it to the pool.");
    }
    assertValidTicketTransition(tkt.status as TicketStatus, "LISTED_IN_POOL");

    const [ev] = await this.db.select().from(events).where(eq(events.id, tkt.eventId));
    if (!ev) throw new Error("Event not found.");

    if (ev.allocation === "DIRECT" && !tkt.faceValueCents)
      throw new Error("Free direct tickets cannot be resold.");
    if (!isExchangeWindowOpen(ev.startsAt, ev.policyConfig, now)) {
      throw new Error("Official face-value exchange window is currently closed for this event.");
    }

    const listedPriceCents = input.requestedPriceCents ?? tkt.faceValueCents;
    assertResalePriceAllowed(tkt.faceValueCents, listedPriceCents, ev.policyConfig);

    if (!this.checkout && ev.externalIssuerWebhookUrl) this.issuer.requireAdapter(ev.externalIssuerWebhookUrl);
    // A gift keeps the original order. Never route a later seller's refund to
    // the giver's payment instrument.
    const [source] = await this.db.select().from(orders).where(eq(orders.id, tkt.orderId));
    if (!source || source.status !== "PAID" || source.identityId !== input.sellerIdentityId)
      throw new Error("Resale requires an eligible original purchase by this seller.");
    if (this.checkout) {
      if (
        source.paymentProvider !== "stripe" ||
        !source.paymentIntentId.startsWith("pi_") ||
        ev.externalIssuerWebhookUrl ||
        listedPriceCents > Math.min(source.totalChargedCents, tkt.faceValueCents)
      ) {
        throw new Error("Stripe resale requires an eligible original purchase by this seller.");
      }
    }
    const listingId = uid("exl");

    await this.db.transaction(async (tx) => {
      // Increment credentialVersion immediately so previously issued FairPass tokens become invalid in CRL
      const [listed] = await tx
        .update(tickets)
        .set({
          status: "LISTED_IN_POOL",
          credentialVersion: tkt.credentialVersion + 1,
          updatedAt: now
        })
        .where(
          and(
            eq(tickets.id, tkt.id),
            eq(tickets.ownerIdentityId, input.sellerIdentityId),
            eq(tickets.status, "ACTIVE"),
            eq(tickets.credentialVersion, tkt.credentialVersion),
            noPendingTransfer(tx), unspentTicket(tx), outsidePool(tx)
          )
        )
        .returning();
      if (!listed) throw new Error("Ticket already reserved.");
      if (!isExchangeWindowOpen(ev.startsAt, ev.policyConfig, input.now ?? new Date()))
        throw new Error("Official face-value exchange window is currently closed for this event.");

      await tx.insert(exchangeListings).values({
        id: listingId,
        ticketId: tkt.id,
        eventId: tkt.eventId,
        tierId: tkt.tierId,
        sellerIdentityId: tkt.ownerIdentityId,
        listedPriceCents,
        status: "OPEN"
      });

      await tx.insert(ticketAuditEvents).values({
        id: uid("aud"),
        ticketId: tkt.id,
        eventId: tkt.eventId,
        actorIdentityId: tkt.ownerIdentityId,
        action: "TICKET_LISTED_IN_FACE_VALUE_POOL",
        metadata: {
          listingId,
          listedPriceCents,
          originalFaceValueCents: tkt.faceValueCents,
          credentialVersion: tkt.credentialVersion + 1
        }
      });
    });

    const matchOutcome = await this.tryMatchPool(tkt.eventId, tkt.tierId, input.now);
    const [listing] = await this.db
      .select()
      .from(exchangeListings)
      .where(eq(exchangeListings.id, listingId));

    return { listing: listing!, matchOutcome };
  }

  async withdrawListing(input: { listingId: string; sellerIdentityId: string; now?: Date }) {
    const now = input.now ?? new Date();
    const [listing] = await this.db
      .select()
      .from(exchangeListings)
      .where(eq(exchangeListings.id, input.listingId));
    if (!listing) throw new Error("Exchange listing not found.");
    if (listing.sellerIdentityId !== input.sellerIdentityId) {
      throw new Error("Only the seller can withdraw this listing.");
    }
    if (listing.status !== "OPEN") {
      throw new Error(`Listing cannot be withdrawn in status ${listing.status}.`);
    }

    const [tkt] = await this.db.select().from(tickets).where(eq(tickets.id, listing.ticketId));
    if (!tkt) throw new Error("Ticket not found.");
    assertValidTicketTransition(tkt.status as TicketStatus, "ACTIVE");

    await this.db.transaction(async (tx) => {
      const [withdrawn] = await tx
        .update(exchangeListings)
        .set({ status: "WITHDRAWN" })
        .where(and(eq(exchangeListings.id, listing.id), eq(exchangeListings.sellerIdentityId, input.sellerIdentityId),
          eq(exchangeListings.status, "OPEN"))).returning();
      if(!withdrawn) throw new Error("Listing is already reserved.");

      const [restored] = await tx
        .update(tickets)
        .set({
          status: "ACTIVE",
          credentialVersion: tkt.credentialVersion + 1,
          updatedAt: now
        })
        .where(and(
          poolSource(tx, withdrawn, "LISTED_IN_POOL"), eq(tickets.credentialVersion, tkt.credentialVersion)
        )).returning();
      if (!restored) throw new Error("Listing is no longer available for withdrawal.");

      await tx.insert(ticketAuditEvents).values({
        id: uid("aud"),
        ticketId: tkt.id,
        eventId: tkt.eventId,
        actorIdentityId: input.sellerIdentityId,
        action: "LISTING_WITHDRAWN_RECLAIMED",
        metadata: { listingId: listing.id, newCredentialVersion: tkt.credentialVersion + 1 }
      });
    });

    return { withdrawn: true, listingId: listing.id };
  }

  /**
   * Registers a verified fan onto the anonymous FIFO waitlist.
   * When autoBuy=true, creates a zero-escrow SetupIntent so matching triggers instant
   * atomic Refund-and-Reissue without bots sniping a public listing board.
   */
  async joinWaitlist(input: {
    eventId: string;
    tierId: string;
    identityId: string;
    requestedQuantity?: number;
    autoBuy?: boolean;
    now?: Date;
  }) {
    if (this.paymentAdapter.hostedCheckout) {
      throw new Error("Use the hosted exchange workflow for Stripe.");
    }
    const [ev] = await this.db.select().from(events).where(eq(events.id, input.eventId));
    if (!ev) throw new Error("Event not found.");
    // The queue can form before the pool opens, including after a lottery draw.
    const closesAt = exchangeCloseTimeMs(ev.startsAt, ev.policyConfig);
    if ((input.now?.getTime() ?? Date.now()) >= closesAt) throw new Error("Waitlist unavailable.");
    if (ev.externalIssuerWebhookUrl) this.issuer.requireAdapter(ev.externalIssuerWebhookUrl);

    if (ev.allocation === "DIRECT") {
      const [tier] = await this.db.select().from(ticketTiers).where(and(
        eq(ticketTiers.eventId, ev.id), eq(ticketTiers.id, input.tierId)
      ));
      if (!tier?.faceValueCents || tier.allocatedCount < tier.totalCapacity)
        throw new Error("Waitlist unavailable.");
    }
    const [ident] = await this.db
      .select()
      .from(identities)
      .where(eq(identities.id, input.identityId));
    if (!ident) throw new Error("Identity not found.");
    if (ident.isBanned) throw new Error("Identity is banned.");

    if (!isVerifiedFan(ident, ev.policyConfig.identityVerificationLevel)) {
      throw new Error(
        `Waitlist requires ${ev.policyConfig.identityVerificationLevel}, identity has ${effectiveVerificationLevel(ident)}.`
      );
    }

    const qty = input.requestedQuantity ?? 1;
    if (qty !== 1) throw new Error("Each exchange entry must request exactly one ticket.");
    const heldCount = await this.countHeldTickets(input.eventId, input.identityId);
    if (heldCount + qty > ev.policyConfig.maxTicketsPerIdentity) {
      throw new Error(
        `Joining waitlist for ${qty} ticket(s) would exceed limit of ${ev.policyConfig.maxTicketsPerIdentity}.`
      );
    }

    // Check if fan already holds an active WAITING slot (e.g. seeded from lottery)
    const existingWaiting = await this.db
      .select()
      .from(waitlistEntries)
      .where(
        and(
          eq(waitlistEntries.eventId, input.eventId),
          eq(waitlistEntries.tierId, input.tierId),
          eq(waitlistEntries.identityId, input.identityId),
          eq(waitlistEntries.status, "WAITING")
        )
      );

    const current = existingWaiting[0];
    if (current?.requestedQuantity === 1 && (!input.autoBuy || current.autoBuySetupIntentId)) {
      throw new Error("Identity already holds an active waitlist position for this tier.");
    }

    let setupIntentId: string | null = null;
    if (input.autoBuy) {
      const setup = await this.paymentAdapter.createWaitlistSetupIntent({
        identityId: input.identityId,
        eventId: input.eventId
      });
      setupIntentId = setup.setupIntentId;
    }
    if ((input.now?.getTime() ?? Date.now()) >= closesAt) throw new Error("Waitlist unavailable.");

    if (current) {
      // Legacy group requests are skipped by matching until the fan explicitly
      // confirms a single seat. Keep the original FIFO position on reconfirmation.
      const [updated] = await this.db.update(waitlistEntries)
        .set({ requestedQuantity: 1, autoBuySetupIntentId: setupIntentId })
        .where(and(eq(waitlistEntries.id, current.id), eq(waitlistEntries.status, "WAITING")))
        .returning();
      if (!updated) throw new Error("Waitlist position changed. Refresh your wallet.");
      const matchOutcome = await this.tryMatchPool(input.eventId, input.tierId, input.now);
      const [refreshed] = await this.db.select().from(waitlistEntries)
        .where(eq(waitlistEntries.id, current.id));
      return { waitlistEntry: refreshed!, matchOutcome };
    }

    const maxPosRes = await this.db
      .select({ maxPos: sql<number>`coalesce(max(${waitlistEntries.fifoPosition}), 0)::int` })
      .from(waitlistEntries)
      .where(and(eq(waitlistEntries.eventId, input.eventId), eq(waitlistEntries.tierId, input.tierId)));
    const nextPos = (maxPosRes[0]?.maxPos ?? 0) + 1;

    const [entry] = await this.db
      .insert(waitlistEntries)
      .values({
        id: uid("wl"),
        eventId: input.eventId,
        tierId: input.tierId,
        identityId: input.identityId,
        requestedQuantity: qty,
        autoBuySetupIntentId: setupIntentId,
        status: "WAITING",
        fifoPosition: nextPos
      })
      .returning();

    const matchOutcome = await this.tryMatchPool(input.eventId, input.tierId, input.now);

    const [refreshed] = await this.db
      .select()
      .from(waitlistEntries)
      .where(eq(waitlistEntries.id, entry!.id));

    return { waitlistEntry: refreshed!, matchOutcome };
  }

  /**
   * 4-Phase Atomic Matching Saga (Zero Long-Held Locks, Zero Escrow Risk):
   * Phase A: Lock oldest OPEN listing + earliest eligible WAITING buyer via FOR UPDATE SKIP LOCKED
   * Phase B: Execute off-session buyer charge (for Auto-Buy) outside DB lock
   * Phase C: Atomically revoke old ticket, mint new ticket, record audit trail
   * Phase D: Route seller settlement (< 170d Native Refund vs >= 170d Store Credit/Payout Fallback)
   */
  async tryMatchPool(
    eventId: string,
    tierId: string,
    at?: Date
  ): Promise<ExchangeMatchOutcome> {
    if (this.distributedLock) {
      return this.distributedLock.withLock(`match:${eventId}:${tierId}`, 10_000, () =>
        this.executeMatchPool(eventId, tierId, at)
      );
    }
    return this.executeMatchPool(eventId, tierId, at);
  }

  private async executeMatchPool(
    eventId: string,
    tierId: string,
    at?: Date
  ): Promise<ExchangeMatchOutcome> {
    const [ev] = await this.db.select().from(events).where(eq(events.id, eventId));
    const now = at ?? new Date();
    if (!ev || !isExchangeWindowOpen(ev.startsAt, ev.policyConfig, now)) return { matched: false };
    if (!this.checkout && ev.externalIssuerWebhookUrl) this.issuer.requireAdapter(ev.externalIssuerWebhookUrl);

    // Phase A: Acquire atomic match reservation
    const reservation = await this.db.transaction(async (tx) => {
      const openListings = await tx
        .select()
        .from(exchangeListings)
        .where(
          and(
            eq(exchangeListings.eventId, eventId),
            eq(exchangeListings.tierId, tierId),
            eq(exchangeListings.status, "OPEN"),
            // A stale older listing must not block every later eligible seller.
            exists(tx.select({ id: tickets.id }).from(tickets)
              .innerJoin(orders, eq(orders.id, tickets.orderId))
              .where(and(
                eq(tickets.id, exchangeListings.ticketId), eq(tickets.status, "LISTED_IN_POOL"),
                eq(tickets.ownerIdentityId, exchangeListings.sellerIdentityId),
                eq(tickets.eventId, eventId), eq(tickets.tierId, tierId),
                eq(orders.identityId, tickets.ownerIdentityId), eq(orders.status, "PAID"),
                noPendingTransfer(tx), unspentTicket(tx)
              )))
          )
        )
        .orderBy(asc(exchangeListings.createdAt))
        .limit(1)
        .for("update", { skipLocked: true });

      const listing = openListings[0];
      if (!listing) return null;

      // Preserve the queue position of buyers who are temporarily ineligible.
      const candidates = await tx
        .select({
          entry: waitlistEntries,
          role: identities.role,
          isBanned: identities.isBanned,
          verificationLevel: identities.verificationLevel,
          verificationExpiresAt: identities.verificationExpiresAt
        })
        .from(waitlistEntries)
        .innerJoin(identities, eq(identities.id, waitlistEntries.identityId))
        .where(
          and(
            eq(waitlistEntries.eventId, eventId),
            eq(waitlistEntries.tierId, tierId),
            eq(waitlistEntries.status, "WAITING"),
            eq(waitlistEntries.requestedQuantity, 1)
          )
        )
        .orderBy(asc(waitlistEntries.fifoPosition))
        .for("update", { of: waitlistEntries, skipLocked: true });

      let buyerEntry: Buyer | undefined;
      for (const candidate of candidates) {
        const entry = candidate.entry;
        if (entry.identityId === listing.sellerIdentityId ||
            !isVerifiedFan(candidate, ev.policyConfig.identityVerificationLevel)) continue;
        if (!this.checkout) {
          const eligible = entry.autoBuySetupIntentId
            ? await this.reserveCharge(tx, ev, listing, entry)
            : await this.countHeldTickets(ev.id, entry.identityId, tx) < ev.policyConfig.maxTicketsPerIdentity;
          if (!eligible) continue;
        }
        buyerEntry = entry;
        break;
      }
      if (!buyerEntry) return null;

      const lockExpiresAt = new Date(Math.min(
        now.getTime() + 15 * 60_000, exchangeCloseTimeMs(ev.startsAt, ev.policyConfig)
      ));
      const attempt =
        this.checkout && buyerEntry.autoBuySetupIntentId
          ? await this.checkout.reserveAuto(tx, ev, listing, buyerEntry, now)
          : null;

      await tx
        .update(exchangeListings)
        .set({
          status: attempt ? "CHECKOUT" : buyerEntry.autoBuySetupIntentId ? "SETTLING" : "LOCKED",
          lockedByWaitlistId: buyerEntry.id,
          lockExpiresAt
        })
        .where(eq(exchangeListings.id, listing.id));

      const [locked] = await tx
        .update(tickets)
        .set({ status: "MATCHING_LOCKED", updatedAt: now })
        .where(poolSource(tx, listing, "LISTED_IN_POOL")).returning();
      if (!locked) throw new Error("Seller ticket changed before reservation.");
      if (lockExpiresAt.getTime() <= (at?.getTime() ?? Date.now()))
        throw new Error("Exchange reservation expired while waiting for the seat.");

      await tx
        .update(waitlistEntries)
        .set({ status: "OFFERED" })
        .where(eq(waitlistEntries.id, buyerEntry.id));

      return { listing, buyerEntry, attempt };
    });

    if (!reservation) return { matched: false };

    const { listing, buyerEntry } = reservation;

    if (this.checkout && reservation.attempt) {
      // A transport failure leaves the seat reserved for the recovery worker.
      const result = await this.checkout.reconcile(reservation.attempt, at).catch(() => null);
      return {
        matched: true,
        mode: result?.status === "PAID" ? "AUTO_BUY_SETTLED" : "PAYMENT_PENDING",
        listingId: listing.id,
        waitlistEntryId: buyerEntry.id
      };
    }

    // If buyer did NOT enable Auto-Buy SetupIntent, hold reservation for 15-min manual claim
    if (!buyerEntry.autoBuySetupIntentId) {
      return {
        matched: true,
        mode: "MANUAL_OFFER_LOCKED",
        listingId: listing.id,
        waitlistEntryId: buyerEntry.id
      };
    }

    return this.settleLockedExchange({
      ev,
      listing,
      buyerEntry,
      at
    });
  }

  // Caller holds the listing lock. A historical hold may outlive its ticket,
  // payment or waitlist entry. Check all three before initiating a charge.
  async verifyManualHold(tx: AppDb, listing: PoolListing, identityId: string, at?: Date) {
    if (!listing.lockedByWaitlistId) throw new Error("Exchange reservation changed.");
    const [source] = await tx.select({ id: tickets.id })
      .from(tickets)
      .innerJoin(orders, eq(orders.id, tickets.orderId))
      .innerJoin(waitlistEntries, eq(waitlistEntries.id, listing.lockedByWaitlistId))
      .where(and(
        poolSource(tx, listing, "MATCHING_LOCKED"),
        eq(orders.status, "PAID"), eq(orders.identityId, listing.sellerIdentityId),
        eq(orders.eventId, listing.eventId),
        eq(waitlistEntries.status, "OFFERED"), eq(waitlistEntries.identityId, identityId),
        eq(waitlistEntries.eventId, listing.eventId), eq(waitlistEntries.tierId, listing.tierId)
      )).for("update");
    if (!source) throw new Error("Exchange reservation changed.");
    if (!listing.lockExpiresAt || listing.lockExpiresAt <= (at ?? new Date()))
      throw new Error("Waitlist offer reservation has expired.");
  }

  async claimManualWaitlistOffer(input: {
    waitlistEntryId: string;
    buyerIdentityId: string;
    now?: Date;
  }): Promise<ExchangeMatchOutcome> {
    if (this.paymentAdapter.hostedCheckout) {
      throw new Error("Use the hosted exchange workflow for Stripe.");
    }
    const now = input.now ?? new Date();
    const [buyerEntry] = await this.db
      .select()
      .from(waitlistEntries)
      .where(eq(waitlistEntries.id, input.waitlistEntryId));
    if (!buyerEntry) throw new Error("Waitlist entry not found.");
    if (buyerEntry.identityId !== input.buyerIdentityId) {
      throw new Error("Waitlist offer belongs to a different verified identity.");
    }
    if (buyerEntry.requestedQuantity !== 1 || buyerEntry.autoBuySetupIntentId) {
      throw new Error("Only single-ticket manual offers can be claimed.");
    }
    if (buyerEntry.status !== "OFFERED") {
      throw new Error(`Waitlist entry is not in OFFERED status (${buyerEntry.status}).`);
    }

    const [listing] = await this.db
      .select()
      .from(exchangeListings)
      .where(
        and(
          eq(exchangeListings.lockedByWaitlistId, buyerEntry.id),
          eq(exchangeListings.status, "LOCKED")
        )
      );
    if (!listing) throw new Error("No locked exchange listing found for this offer.");
    if (listing.lockExpiresAt && listing.lockExpiresAt.getTime() <= now.getTime()) {
      throw new Error("Waitlist offer reservation has expired.");
    }

    const [ev] = await this.db.select().from(events).where(eq(events.id, listing.eventId));
    if (!ev) throw new Error("Event not found.");

    const [buyer] = await this.db.select().from(identities).where(eq(identities.id, buyerEntry.identityId));
    if (!isVerifiedFan(buyer, ev.policyConfig.identityVerificationLevel))
      throw new Error("A verified customer account is required.");

    if (!this.checkout && ev.externalIssuerWebhookUrl) this.issuer.requireAdapter(ev.externalIssuerWebhookUrl);
    // Reserve this exact offer before charging. A concurrent claim or expiry loses the race.
    const reserved = await this.db.transaction(async tx => {
      const [row] = await tx.update(exchangeListings).set({ status: "SETTLING" })
        .where(and(eq(exchangeListings.id, listing.id), eq(exchangeListings.status, "LOCKED"),
          eq(exchangeListings.lockedByWaitlistId, buyerEntry.id))).returning();
      if (!row) throw new Error("Offer already claimed or released.");
      await this.verifyManualHold(tx, row, buyerEntry.identityId, input.now);
      if (!await this.reserveCharge(tx, ev, row, buyerEntry)) throw new Error("Ticket limit reached.");
      if (!isExchangeWindowOpen(ev.startsAt, ev.policyConfig, input.now ?? new Date()))
        throw new Error("Waitlist offer reservation has expired.");
      return row;
    });
    const outcome = await this.settleLockedExchange({
      ev, listing: reserved, buyerEntry, at: input.now
    });
    if (outcome.waitlistEntryId !== buyerEntry.id || !outcome.newTicketId) {
      throw new Error("Payment failed and the reservation was released.");
    }
    return outcome;
  }

  private async reserveCharge(tx: AppDb, ev: MarketEvent, listing: PoolListing, entry: Buyer) {
    const { amountCents, currency, identityId } = chargeRequest(ev, listing, entry);
    // Serialize with erasure. The buyer must still be eligible before charging.
    const [buyer] = await tx.select().from(identities).where(eq(identities.id, identityId)).for("share");
    if (!isVerifiedFan(buyer, ev.policyConfig.identityVerificationLevel))
      throw new Error("Exchange buyer unavailable.");
    if (await this.countHeldTickets(ev.id, identityId, tx) >= ev.policyConfig.maxTicketsPerIdentity) return false;
    await tx.insert(attempts).values({
      waitlistId: entry.id, listingId: listing.id, identityId, amountCents, currency, provider: this.paymentAdapter.providerName
    });
    return true;
  }

  private async releaseDeclined(listing: PoolListing, entryId: string, now: Date) {
    await this.db.transaction(async tx => {
      const [released] = await tx.update(exchangeListings)
        .set({ status: "OPEN", lockedByWaitlistId: null, lockExpiresAt: null })
        .where(and(eq(exchangeListings.id, listing.id), eq(exchangeListings.status, "SETTLING"),
          eq(exchangeListings.lockedByWaitlistId, entryId))).returning();
      const [declined] = await tx.delete(attempts).where(and(
        eq(attempts.waitlistId, entryId), eq(attempts.listingId, listing.id),
        eq(attempts.provider, this.paymentAdapter.providerName), isNull(attempts.paymentIntentId)
      )).returning();
      if (!released || !declined) throw new ReservationConflict("Exchange reservation changed.");
      await returnReservation(tx, released, entryId, now);
    });
  }

  private async saveApproval(entryId: string, listingId: string, charge: ChargeResult) {
    if (!charge.paymentIntentId.trim() || !Number.isFinite(charge.paidAt.getTime()))
      throw new Error("Exchange charge unconfirmed.");
    // Persist independently of the ledger swap so a failed swap is recoverable
    // after restart, without creating a second payment.
    const [saved] = await this.db.update(attempts)
      .set({ paymentIntentId: charge.paymentIntentId, paidAt: charge.paidAt })
      .where(and(eq(attempts.waitlistId, entryId), eq(attempts.listingId, listingId),
        eq(attempts.provider, this.paymentAdapter.providerName), isNull(attempts.paymentIntentId))).returning();
    if (!saved) throw new ReservationConflict("Exchange reservation changed.");
  }

  private async settleLockedExchange(input: {
    ev: MarketEvent; listing: PoolListing; buyerEntry: Buyer; at?: Date;
  }): Promise<ExchangeMatchOutcome> {
    const { ev, listing, buyerEntry, at } = input;
    const request = chargeRequest(ev, listing, buyerEntry);
    let buyerCharge: ChargeResult;
    const now = at ?? new Date();
    try {
      if (!isExchangeWindowOpen(ev.startsAt, ev.policyConfig, now)) throw new ChargeDeclined("Exchange closed.");
      buyerCharge = buyerEntry.autoBuySetupIntentId
        ? await this.paymentAdapter.chargeOffSession({ ...request, setupIntentId: buyerEntry.autoBuySetupIntentId })
        : await this.paymentAdapter.createPrimaryCharge(request);
    } catch (error) {
      if (!(error instanceof ChargeDeclined)) {
        if (!buyerEntry.autoBuySetupIntentId) throw new Error("Payment unconfirmed. Do not retry.");
        return { matched: true, mode: "PAYMENT_PENDING", listingId: listing.id, waitlistEntryId: buyerEntry.id };
      }
      await this.releaseDeclined(listing, buyerEntry.id, at ?? new Date());
      return this.tryMatchPool(ev.id, listing.tierId, at);
    }

    await this.saveApproval(buyerEntry.id, listing.id, buyerCharge);
    return this.recordSale(this.db, { ev, listing, buyerEntry, now, buyerCharge });
  }

  async recoverInterruptedCharges(at?: Date) {
    let recoveredCount = 0, releasedCount = 0;
    if (this.checkout) return { recoveredCount, releasedCount };
    // The expiry only triggers inspection. A missing response, an unrecognized
    // provider or an older reservation without an attempt must keep its seat.
    const rows = await this.db.select({ attempt: attempts, listing: exchangeListings, buyerEntry: waitlistEntries, ev: events })
      .from(attempts)
      .innerJoin(exchangeListings, eq(exchangeListings.id, attempts.listingId))
      .innerJoin(waitlistEntries, eq(waitlistEntries.id, attempts.waitlistId))
      .innerJoin(events, eq(events.id, exchangeListings.eventId))
      .where(and(eq(attempts.provider, this.paymentAdapter.providerName), eq(exchangeListings.status, "SETTLING"),
        eq(exchangeListings.lockedByWaitlistId, attempts.waitlistId), lte(exchangeListings.lockExpiresAt, at ?? new Date()),
        eq(waitlistEntries.status, "OFFERED"), eq(waitlistEntries.identityId, attempts.identityId),
        eq(waitlistEntries.eventId, events.id), eq(waitlistEntries.tierId, exchangeListings.tierId),
        this.chargeCursor ? gt(attempts.waitlistId, this.chargeCursor) : undefined))
      .orderBy(attempts.waitlistId).limit(50);
    this.chargeCursor = rows.length === 50 ? rows.at(-1)!.attempt.waitlistId : undefined;
    for (const { ev, listing, buyerEntry, attempt } of rows) {
      try {
        const request = chargeRequest(ev, listing, buyerEntry);
        if (attempt.amountCents !== request.amountCents || attempt.currency !== request.currency) continue;
        let paymentIntentId = attempt.paymentIntentId;
        let paidAt = attempt.paidAt;
        if (!paymentIntentId) {
          const result = await this.paymentAdapter.lookupExchangeCharge?.(request.idempotencyKey);
          if (!result || result.idempotencyKey !== request.idempotencyKey || result.eventId !== ev.id ||
              result.identityId !== buyerEntry.identityId || result.amountCents !== request.amountCents ||
              result.currency !== request.currency) continue;
          if (result.status === "DECLINED") {
            await this.releaseDeclined(listing, buyerEntry.id, at ?? new Date());
            releasedCount++;
            await this.tryMatchPool(ev.id, listing.tierId, at);
            continue;
          }
          if (result.status !== "PAID") continue;
          await this.saveApproval(buyerEntry.id, listing.id, result);
          ({ paymentIntentId, paidAt } = result);
        }
        if (!paidAt) continue;
        await this.recordSale(this.db, { ev, listing, buyerEntry, now: paidAt, buyerCharge: { paymentIntentId } });
        recoveredCount++;
      } catch {
        // Another worker may already have completed this attempt. A broken
        // record or an unavailable provider must not block the rest of the page.
        console.warn("Exchange recovery deferred.");
      }
    }
    return { recoveredCount, releasedCount };
  }

  async recordSale(
    db: AppDb,
    input: {
      ev: typeof events.$inferSelect;
      listing: typeof exchangeListings.$inferSelect;
      buyerEntry: typeof waitlistEntries.$inferSelect;
      now: Date;
      buyerCharge: Pick<ChargeResult, "paymentIntentId">;
    }
  ): Promise<ExchangeMatchOutcome> {
    const { ev, listing, buyerEntry, now, buyerCharge } = input;
    const buyerOrderId = uid("ord");
    const breakdown = calculateResaleBreakdown(
      listing.listedPriceCents,
      ev.policyConfig.feeAbsorptionPolicy,
      undefined,
      undefined,
      ev.currency
    );
    // Fetch seller ticket & original order to route settlement
    const [sellerTicket] = await db.select().from(tickets).where(poolSource(db, listing, "MATCHING_LOCKED"));
    if (!sellerTicket) throw new Error("Seller ticket changed during settlement.");

    const [originalOrder] = await db.select().from(orders).where(eq(orders.id, sellerTicket.orderId));
    if (!originalOrder || originalOrder.status !== "PAID" || originalOrder.identityId !== sellerTicket.ownerIdentityId)
      throw new Error("Original order missing or changed for seller ticket.");

    const settlementRoute = selectSettlementRoute(
      originalOrder.paidAt,
      now,
      ev.policyConfig.nativeRefundWindowDays
    );

    // Commit the refund obligation with the ticket swap, including immediate
    // payments. A rollback may never leave the original seller refunded.
    const manualRefund = this.paymentAdapter.refundRequiresReview && settlementRoute === "NATIVE_REFUND"
      && breakdown.sellerReceivesCents > 0;
    const pendingSettlementId = uid("pset");
    const deferredReleaseAt = ev.policyConfig.delaySellerRefundUntilEventComplete
      ? new Date(ev.startsAt.getTime() + 24 * 60 * 60 * 1000)
      : now;

    let settlementRefId = `deferred:${pendingSettlementId}`;

    const newTicketId = uid("tkt");
    const needsIssuer = !this.checkout && !!ev.externalIssuerWebhookUrl;

    // Phase C: Atomic Ledger Swap (Revoke Seller Ticket + Mint Buyer Ticket + Update Order/Credit/Audit)
    await db.transaction(async (tx) => {
      if (!this.checkout) {
        // Serialize the handoff from an unsettled charge to a live ticket
        // with erasure, which checks both under the same buyer lock.
        const [buyer] = await tx.select({ banned: identities.isBanned }).from(identities)
          .where(eq(identities.id, buyerEntry.identityId)).for("update");
        if (!buyer || buyer.banned) throw new Error("Exchange buyer unavailable.");
        // A transfer can fill the buyer's last slot during payment or recovery.
        // Check after taking the same buyer lock as transfer acceptance. A failed
        // swap leaves the approved charge and the reserved seat available for review.
        if (await this.countHeldTickets(ev.id, buyerEntry.identityId, tx) >= ev.policyConfig.maxTicketsPerIdentity)
          throw new Error("Ticket limit reached.");
      }
      const [sold] = await tx.update(exchangeListings)
        .set({ status: "SOLD", settlementRoute, settlementRefId })
        .where(and(
          eq(exchangeListings.id, listing.id), eq(exchangeListings.lockedByWaitlistId, buyerEntry.id),
          eq(exchangeListings.status, this.checkout ? "CHECKOUT" : "SETTLING")
        )).returning();
      if (!sold) throw new Error("Exchange reservation changed.");
      if (!this.checkout) {
        const [approved] = await tx.delete(attempts).where(and(
          eq(attempts.waitlistId, buyerEntry.id), eq(attempts.listingId, listing.id),
          eq(attempts.identityId, buyerEntry.identityId), eq(attempts.provider, this.paymentAdapter.providerName),
          eq(attempts.currency, ev.currency), eq(attempts.amountCents, breakdown.buyerPaysCents),
          eq(attempts.paymentIntentId, buyerCharge.paymentIntentId)
        )).returning();
        const [prior] = await tx.select({ id: orders.id }).from(orders).where(and(
          eq(orders.paymentProvider, this.paymentAdapter.providerName),
          eq(orders.paymentIntentId, buyerCharge.paymentIntentId)
        )).limit(1);
        if (!approved || prior) throw new Error("Exchange approval unavailable.");
      }
      await tx.insert(orders).values({
        id: buyerOrderId,
        eventId: ev.id,
        identityId: buyerEntry.identityId,
        orderType: "EXCHANGE_REISSUE",
        subtotalCents: breakdown.faceValueCents,
        serviceFeeCents: breakdown.buyerServiceFeeCents,
        totalChargedCents: breakdown.buyerPaysCents,
        organizerSubsidyCents: breakdown.organizerNetSubsidyCents,
        paymentProvider: this.paymentAdapter.providerName,
        paymentIntentId: buyerCharge.paymentIntentId,
        paidAt: now,
        status: "PAID"
      });

      const [revoked] = await tx
        .update(tickets)
        .set({
          status: "TRANSFERRED_OUT",
          credentialVersion: sellerTicket.credentialVersion + 1,
          updatedAt: now
        })
        .where(and(poolSource(tx, sold, "MATCHING_LOCKED"),
          eq(tickets.credentialVersion, sellerTicket.credentialVersion))).returning();
      if (!revoked) throw new Error("Seller ticket changed during settlement.");

      await tx.insert(tickets).values({
        id: newTicketId,
        eventId: ev.id,
        tierId: sellerTicket.tierId,
        orderId: buyerOrderId,
        ownerIdentityId: buyerEntry.identityId,
        seatLabel: sellerTicket.seatLabel,
        faceValueCents: sellerTicket.faceValueCents,
        status: needsIssuer ? "RESERVED" : "ACTIVE",
        credentialVersion: 1,
        transferCount: sellerTicket.transferCount + 1,
        parentTicketId: sellerTicket.id
      });

      const [fulfilled] = await tx
        .update(waitlistEntries)
        .set({ status: "FULFILLED" })
        .where(and(eq(waitlistEntries.id, buyerEntry.id), eq(waitlistEntries.status, "OFFERED"),
          eq(waitlistEntries.identityId, buyerEntry.identityId), eq(waitlistEntries.eventId, sold.eventId),
          eq(waitlistEntries.tierId, sold.tierId))).returning();
      if (!fulfilled) throw new Error("Waitlist offer changed during settlement.");

      await tx.insert(pendingSettlements).values({
        id: pendingSettlementId,
        listingId: listing.id,
        eventId: ev.id,
        sellerIdentityId: sellerTicket.ownerIdentityId,
        buyerOrderId,
        originalPaymentIntentId: originalOrder.paymentIntentId,
        settlementRoute,
        amountCents: breakdown.sellerReceivesCents,
        currency: ev.currency,
        releaseAt: deferredReleaseAt,
        status: manualRefund ? "REFUND_REVIEW" : "HELD"
      });

      await tx.insert(ticketAuditEvents).values([
        {
          id: uid("aud"),
          ticketId: sellerTicket.id,
          eventId: ev.id,
          actorIdentityId: sellerTicket.ownerIdentityId,
          action: "TICKET_REVOKED_EXCHANGE_SOLD",
          metadata: {
            listingId: listing.id,
            reissuedTicketId: newTicketId,
            settlementRoute,
            settlementRefId,
            sellerReceivesCents: breakdown.sellerReceivesCents
          }
        },
        {
          id: uid("aud"),
          ticketId: newTicketId,
          eventId: ev.id,
          actorIdentityId: buyerEntry.identityId,
          action: "TICKET_REISSUED_FACE_VALUE",
          metadata: {
            parentTicketId: sellerTicket.id,
            buyerOrderId,
            faceValueCents: breakdown.faceValueCents,
            buyerPaysCents: breakdown.buyerPaysCents,
            organizerNetSubsidyCents: breakdown.organizerNetSubsidyCents
          }
        }
      ]);
    });

    if (!this.checkout && !manualRefund && !ev.policyConfig.delaySellerRefundUntilEventComplete) {
      try {
        await this.processDueSettlements(now, pendingSettlementId);
        const [released] = await db.select({ reference: pendingSettlements.settlementRefId }).from(pendingSettlements)
          .where(and(eq(pendingSettlements.id, pendingSettlementId), eq(pendingSettlements.status, "RELEASED")));
        settlementRefId = released?.reference ?? settlementRefId;
      } catch {
        // The buyer already has an order. A later worker can retry the same obligation.
        console.warn("Exchange seller settlement deferred.");
      }
    }

    // A lost issuer response must never invite another payment. Reconcile
    // the committed, non-admissible replacement through the admin retry.
    const synced = needsIssuer && await this.issuer.deliver(newTicketId).catch(() => false);

    return {
      ...(needsIssuer && { issuerSync: synced ? "CONFIRMED" : "PENDING" }),
      matched: true,
      mode: "AUTO_BUY_SETTLED",
      listingId: listing.id,
      waitlistEntryId: buyerEntry.id,
      revokedTicketId: sellerTicket.id,
      newTicketId,
      buyerOrderId,
      settlementRoute,
      settlementRefId,
      breakdown
    };
  }

  /**
   * Controlled direct transfer (ONLY enabled when event policy permits it, e.g. US 6-state compliance).
   * Enforces maxTransferHops and exact recipient email match within the configured claim window.
   */
  async initiateControlledTransfer(input: {
    ticketId: string;
    fromIdentityId: string;
    toEmail: string;
    now?: Date;
  }) {
    const now = input.now ?? new Date();
    const toEmail = input.toEmail.trim().toLowerCase();
    const [snapshot] = await this.db
      .select({ ticket: tickets, recipientId: identities.id })
      .from(tickets)
      .leftJoin(identities, eq(identities.email, toEmail))
      .where(eq(tickets.id, input.ticketId));
    const tkt = snapshot?.ticket;
    if (!tkt) throw new Error("Ticket not found.");
    if (snapshot.recipientId === input.fromIdentityId) throw new Error("Choose a different recipient.");
    if (tkt.ownerIdentityId !== input.fromIdentityId) {
      throw new Error("Only the current ticket owner can initiate a transfer.");
    }
    assertValidTicketTransition(tkt.status as TicketStatus, "TRANSFER_PENDING");

    const [ev] = await this.db.select().from(events).where(eq(events.id, tkt.eventId));
    if (!ev) throw new Error("Event not found.");

    if (ev.policyConfig.transferMode !== "DIRECT_TRANSFER_ALLOWED") {
      throw new Error(
        `Direct peer transfer is disabled by event policy (${ev.policyConfig.transferMode}). Use the official Face-Value Exchange Pool instead.`
      );
    }

    if (tkt.transferCount >= ev.policyConfig.maxTransferHops) {
      throw new Error(
        `Maximum transfer hops (${ev.policyConfig.maxTransferHops}) reached for this ticket.`
      );
    }

    const expiresAt = new Date(
      now.getTime() + ev.policyConfig.transferClaimWindowHours * 60 * 60 * 1000
    );
    const transferId = uid("xfr");

    return this.db.transaction(async (tx) => {
      // Invitations to new addresses are allowed. If the recipient existed
      // at preflight, serialize with erasure and reject a stale address.
      if (snapshot.recipientId) {
        const [current] = await tx.select({ email: identities.email }).from(identities)
          .where(eq(identities.id, snapshot.recipientId)).for("share");
        if (current?.email !== toEmail) throw new Error("Transfer details changed. Please try again.");
      }
      const [reserved] = await tx
        .update(tickets)
        .set({
          status: "TRANSFER_PENDING",
          credentialVersion: tkt.credentialVersion + 1,
          updatedAt: now
        })
        .where(and(
          eq(tickets.id, tkt.id),
          eq(tickets.ownerIdentityId, input.fromIdentityId),
          eq(tickets.status, "ACTIVE"),
          eq(tickets.credentialVersion, tkt.credentialVersion),
          unspentTicket(tx), noPendingTransfer(tx), outsidePool(tx)
        ))
        .returning();
      if (!reserved) throw new Error("Ticket is no longer available for transfer.");

      const [transfer] = await tx.insert(ticketTransfers).values({
        id: transferId,
        ticketId: tkt.id,
        fromIdentityId: input.fromIdentityId,
        toEmail,
        reservedVersion: reserved.credentialVersion,
        status: "PENDING",
        expiresAt
      }).returning();
      return transfer!;
    });
  }

  async acceptControlledTransfer(input: {
    transferId: string;
    recipientIdentityId: string;
    now?: Date;
  }) {
    // Match erasure's lock order: recipient, invitation, source ticket.
    const result = await this.db.transaction(async (tx) => {
      const [recipient] = await tx
        .select()
        .from(identities)
        .where(eq(identities.id, input.recipientIdentityId))
        .for("update");
      const [xfr] = await tx
        .select()
        .from(ticketTransfers)
        .where(eq(ticketTransfers.id, input.transferId))
        .for("update");
      if (xfr?.status !== "PENDING") throw new Error("Pending transfer not found.");
      if (!recipient || recipient.email.toLowerCase() !== xfr.toEmail.toLowerCase()) {
        throw new Error(
          "Matching email rule violation: recipient account email must exactly match the transfer email."
        );
      }
      const [source] = await tx.select({ ticket: tickets }).from(tickets)
        .innerJoin(ticketTransfers, eq(ticketTransfers.ticketId, tickets.id))
        .where(and(eq(ticketTransfers.id, xfr.id), currentInvitation(tx)))
        .for("update", { of: tickets });
      // Time spent waiting for another transaction counts against the deadline.
      const now = input.now ?? new Date();
      if (xfr.expiresAt <= now) {
        await expireLockedTransfers(tx, [xfr], now);
        return null;
      }
      const oldTicket = source?.ticket;
      if (!oldTicket || oldTicket.ownerIdentityId === recipient.id)
        throw new Error("Ticket is no longer available for transfer.");
      const [ev] = await tx.select().from(events).where(eq(events.id, oldTicket.eventId));
      if (!ev || !isVerifiedFan(recipient, ev.policyConfig.identityVerificationLevel))
        throw new Error("The recipient must meet the event verification requirement.");
      if (ev.policyConfig.transferMode !== "DIRECT_TRANSFER_ALLOWED" ||
          oldTicket.transferCount >= ev.policyConfig.maxTransferHops)
        throw new Error("Transfer no longer permitted by event policy.");
      if (await this.countHeldTickets(ev.id, recipient.id, tx) >= ev.policyConfig.maxTicketsPerIdentity)
        throw new Error("The recipient has reached the ticket limit for this event.");

      const newTicketId = uid("tkt");
      await tx
        .update(ticketTransfers)
        .set({ status: "ACCEPTED", toEmail: REDACTED_TRANSFER_EMAIL })
        .where(eq(ticketTransfers.id, xfr.id));

      await tx
        .update(tickets)
        .set({
          status: "TRANSFERRED_OUT",
          credentialVersion: oldTicket.credentialVersion + 1,
          updatedAt: now
        })
        .where(eq(tickets.id, oldTicket.id));

      const [newTicket] = await tx.insert(tickets).values({
        id: newTicketId,
        eventId: oldTicket.eventId,
        tierId: oldTicket.tierId,
        orderId: oldTicket.orderId,
        ownerIdentityId: recipient.id,
        seatLabel: oldTicket.seatLabel,
        faceValueCents: oldTicket.faceValueCents,
        status: "ACTIVE",
        credentialVersion: 1,
        transferCount: oldTicket.transferCount + 1,
        parentTicketId: oldTicket.id
      }).returning();

      await tx.insert(ticketAuditEvents).values({
        id: uid("aud"),
        ticketId: newTicketId,
        eventId: oldTicket.eventId,
        actorIdentityId: recipient.id,
        action: "TICKET_DIRECT_TRANSFER_ACCEPTED",
        metadata: {
          transferId: xfr.id,
          revokedParentTicketId: oldTicket.id
        }
      });
      return { revokedTicketId: oldTicket.id, newTicket: newTicket! };
    });
    // Reject the claim only after the expiry and any restoration have committed.
    if (!result) throw new Error("Transfer claim window has expired.");
    return result;
  }

  async expireStaleTransfers(now = new Date()) {
    return this.db.transaction(async tx => {
      const due = await tx.select().from(ticketTransfers)
        .where(and(eq(ticketTransfers.status, "PENDING"), lte(ticketTransfers.expiresAt, now)))
        .orderBy(ticketTransfers.expiresAt, ticketTransfers.id)
        .limit(100)
        .for("update", { skipLocked: true });
      return expireLockedTransfers(tx, due, now);
    });
  }

  async poolSummary(eventId: string) {
    const listings = this.db.select({ openListings: count().as("open_listings") }).from(exchangeListings)
      .where(and(eq(exchangeListings.eventId, eventId), eq(exchangeListings.status, "OPEN"))).as("listings");
    const waitlist = this.db.select({ waitingEntries: count().as("waiting_entries") }).from(waitlistEntries)
      .where(and(eq(waitlistEntries.eventId, eventId), eq(waitlistEntries.status, "WAITING"))).as("waitlist");
    const [summary] = await this.db.select({
      openListings: listings.openListings,
      waitingEntries: waitlist.waitingEntries
    }).from(listings).crossJoin(waitlist);
    return summary!;
  }

  async listPoolState(eventId: string) {
    const listings = await this.db
      .select()
      .from(exchangeListings)
      .where(eq(exchangeListings.eventId, eventId))
      .orderBy(desc(exchangeListings.createdAt));
    const waitlist = await this.db
      .select()
      .from(waitlistEntries)
      .where(eq(waitlistEntries.eventId, eventId))
      .orderBy(asc(waitlistEntries.fifoPosition));

    return { listings, waitlist };
  }

  async listTransfers(eventId: string) {
    const eventTickets = await this.db
      .select({ id: tickets.id, seatLabel: tickets.seatLabel })
      .from(tickets)
      .where(eq(tickets.eventId, eventId));
    if (eventTickets.length === 0) return [];
    const ticketIds = eventTickets.map((t) => t.id);
    const seatMap = new Map(eventTickets.map((t) => [t.id, t.seatLabel]));

    const rows = await this.db
      .select()
      .from(ticketTransfers)
      .where(inArray(ticketTransfers.ticketId, ticketIds))
      .orderBy(desc(ticketTransfers.createdAt));

    return rows.map((r) => ({
      ...r,
      seatLabel: seatMap.get(r.ticketId) ?? r.ticketId
    }));
  }

  /**
   * Background worker method: releases stale manual waitlist holds past their 15-min TTL
   * and immediately re-runs FIFO matching so the next fan in line gets the ticket.
   */
  async expireStaleOffers(at?: Date) {
    const transfers = await this.expireStaleTransfers(at);
    await this.checkout?.recover(at);
    const now = at ?? new Date();
    const expiredListings = await this.db
      .select()
      .from(exchangeListings)
      .where(and(eq(exchangeListings.status, "LOCKED"), lte(exchangeListings.lockExpiresAt, now)));

    let expiredCount = 0;
    let rematchedCount = 0;

    for (const listing of expiredListings) {
      const entryId = listing.lockedByWaitlistId;
      if (!entryId) continue;
      const released = await this.db.transaction(async (tx) => {
        const [row] = await tx
          .update(exchangeListings)
          .set({ status: "OPEN", lockedByWaitlistId: null, lockExpiresAt: null })
          .where(and(eq(exchangeListings.id, listing.id), eq(exchangeListings.status, "LOCKED"),
            eq(exchangeListings.lockedByWaitlistId, entryId),
            lte(exchangeListings.lockExpiresAt, now))).returning();
        if (!row) return false;

        await returnReservation(tx, row, entryId, now);

        await tx.insert(ticketAuditEvents).values({
          id: uid("aud"),
          ticketId: listing.ticketId,
          eventId: listing.eventId,
          actorIdentityId: null,
          action: "WAITLIST_OFFER_EXPIRED_RECYCLED",
          metadata: {
            listingId: listing.id,
            expiredWaitlistEntryId: listing.lockedByWaitlistId
          }
        });
        return true;
      }).catch(error => {
        // The transaction rolls back in full. Isolate inconsistent historical
        // holds without swallowing database failures or delaying unrelated seats.
        if (error instanceof ReservationConflict) return false;
        throw error;
      });
      if (!released) continue;

      expiredCount++;
      const rematch = await this.tryMatchPool(listing.eventId, listing.tierId, at);
      if (rematch.matched) rematchedCount++;
    }

    return { expiredCount, rematchedCount, ...transfers };
  }

  /**
   * Background worker method: releases post-event deferred seller refunds once releaseAt passes
   * and no chargeback dispute froze the settlement.
   */
  async processDueSettlements(now = new Date(), onlyId?: string) {
    const due = await this.db
      .select({ id: pendingSettlements.id, route: pendingSettlements.settlementRoute })
      .from(pendingSettlements)
      .innerJoin(orders, eq(orders.id, pendingSettlements.buyerOrderId))
      .where(and(
        eq(orders.paymentProvider, this.paymentAdapter.providerName),
        eq(pendingSettlements.status, "HELD"),
        onlyId === undefined ? undefined : eq(pendingSettlements.id, onlyId),
        lte(pendingSettlements.releaseAt, now)
      ))
      .orderBy(pendingSettlements.releaseAt, pendingSettlements.id)
      .limit(50);

    let releasedCount = 0;
    for (const { id, route } of due) {
      try {
        const released = this.checkout && route === "NATIVE_REFUND"
          ? await this.refundSeller(id, now)
          : await this.releaseSettlement(id, now);
        if (released) releasedCount++;
      } catch {
        // Move a failing row behind older work without undoing a concurrent
        // lease, confirmed refund or dispute freeze.
        await this.db.update(pendingSettlements).set({ releaseAt: new Date(now.getTime() + 60_000) })
          .where(and(eq(pendingSettlements.id, id), eq(pendingSettlements.status, "HELD"),
            lte(pendingSettlements.releaseAt, now)));
        console.warn("Seller settlement deferred.");
      }
    }
    return { releasedCount };
  }

  private async releaseSettlement(id: string, now: Date) {
    // Old and new revisions may both run maintenance during a rolling deployment.
    return this.db.transaction(async (tx) => {
      const [item] = await tx.select().from(pendingSettlements)
        .where(and(
          eq(pendingSettlements.id, id),
          eq(pendingSettlements.status, "HELD"),
          lte(pendingSettlements.releaseAt, now)
        ))
        .for("update", { skipLocked: true });
      if (!item) return false;

      let settlementRefId: string;
      let storeCredit = false;
      if (item.settlementRoute === "NATIVE_REFUND") {
        // Older held obligations need the same confirmation policy as new swaps.
        if (this.paymentAdapter.refundRequiresReview && item.amountCents > 0) {
          await tx.update(pendingSettlements).set({ status: "REFUND_REVIEW" })
            .where(eq(pendingSettlements.id, item.id));
          return false;
        }
        const refund = await this.paymentAdapter.refundOriginalCharge({
          originalPaymentIntentId: item.originalPaymentIntentId,
          amountCents: item.amountCents,
          currency: item.currency,
          idempotencyKey: `deferred-refund:${item.id}`
        });
        if (!refund.refundId || refund.amountCents !== item.amountCents ||
            (refund.status && refund.status !== "SUCCEEDED")) {
          await tx.update(pendingSettlements).set({ status: "REFUND_REVIEW" })
            .where(eq(pendingSettlements.id, item.id));
          return false;
        }
        settlementRefId = refund.refundId;
      } else {
        const payout = await this.paymentAdapter.issueFallbackPayout({
          identityId: item.sellerIdentityId,
          amountCents: item.amountCents,
          currency: item.currency,
          idempotencyKey: `deferred-payout:${item.id}`,
          reason: "Exchange settlement release"
        });
        if (!payout.payoutId || payout.amountCents !== item.amountCents)
          throw new Error("Unconfirmed seller settlement.");
        storeCredit = payout.method === "ORGANIZER_STORE_CREDIT";
        settlementRefId = payout.payoutId;
      }

      await tx
        .update(pendingSettlements)
        .set({ status: "RELEASED", settlementRefId })
        .where(eq(pendingSettlements.id, item.id));

      await tx
        .update(exchangeListings)
        .set({ settlementRefId })
        .where(eq(exchangeListings.id, item.listingId));

      if (storeCredit) {
        await tx
          .update(identities)
          .set({
            storeCreditCents: sql`${identities.storeCreditCents} + ${item.amountCents}`
          })
          .where(eq(identities.id, item.sellerIdentityId));
      }

      await tx.insert(ticketAuditEvents).values({
        id: uid("aud"),
        ticketId: null,
        eventId: item.eventId,
        actorIdentityId: item.sellerIdentityId,
        action: "DEFERRED_SETTLEMENT_RELEASED",
        metadata: {
          pendingSettlementId: item.id,
          settlementRoute: item.settlementRoute,
          settlementRefId,
          amountCents: item.amountCents
        }
      });
      return true;
    });
  }

  private async refundSeller(id: string, now: Date) {
    // A short lease survives worker restarts. No DB lock is held over the network.
    const [item] = await this.db
      .update(pendingSettlements)
      .set({
        attemptedAt: sql`coalesce(${pendingSettlements.attemptedAt}, ${now.toISOString()}::timestamptz)`,
        releaseAt: new Date(now.getTime() + 60000)
      })
      .where(
        and(
          eq(pendingSettlements.id, id),
          eq(pendingSettlements.status, "HELD"),
          lte(pendingSettlements.releaseAt, now)
        )
      )
      .returning();
    if (!item) return false;
    let refundId = item.settlementRefId;
    let status = "REFUND_REVIEW";
    if (item.amountCents === 0) {
      refundId = "zero-" + item.id;
      status = "RELEASED";
    } else if (refundId || now.getTime() - item.attemptedAt!.getTime() < 23 * 3600000) {
      // Never blindly retry a lost create outside Stripe's idempotency window.
      try {
        const result = await this.paymentAdapter.refundOriginalCharge({
          originalPaymentIntentId: item.originalPaymentIntentId,
          amountCents: item.amountCents,
          currency: item.currency,
          idempotencyKey: "exchange-refund:" + item.id,
          existingRefundId: refundId ?? undefined
        });
        refundId = result.refundId;
        status =
          result.status === "SUCCEEDED" ? "RELEASED" : result.status === "FAILED" ? "REFUND_REVIEW" : "HELD";
      } catch {
        console.warn("Seller refund pending confirmation.");
        return false;
      }
    }
    const saved = await this.saveRefund(item, refundId, status);
    if (saved !== "changed") return saved;
    return refundId ? this.reconcileRefund(id, refundId) : false;
  }

  async reconcileRefund(id: string, refundId: string) {
    // A worker can change a lease or commit another outcome while a signed
    // notification is being verified. Retry by ID against the new snapshot.
    for (let pass = 0; pass < 2; pass++) {
      const saved = await this.verifyRefund(id, refundId);
      if (saved !== "changed") return saved;
    }
    // Acknowledge only a settled decision, allowing redelivery after contention.
    throw new Error("Refund changed during verification. Retry later.");
  }

  private async verifyRefund(id: string, refundId: string) {
    const [item] = await this.db.select().from(pendingSettlements).where(eq(pendingSettlements.id, id));
    if (
      !refundId ||
      !item?.attemptedAt ||
      !this.checkout ||
      item.settlementRoute !== "NATIVE_REFUND" ||
      (item.status === "FROZEN_DISPUTE" && item.settlementRefId) ||
      (item.settlementRefId && item.settlementRefId !== refundId)
    )
      return false;
    // A signed event can recover a lost create response, but never initiates
    // a new refund. The adapter verifies the refund against the original order.
    const result = await this.paymentAdapter
      .refundOriginalCharge({
        originalPaymentIntentId: item.originalPaymentIntentId,
        amountCents: item.amountCents,
        currency: item.currency,
        idempotencyKey: "exchange-refund:" + item.id,
        existingRefundId: refundId
      })
      .catch(() => {
        throw new Error("Refund verification unavailable.");
      });
    const status =
      result.status === "SUCCEEDED" ? "RELEASED" : result.status === "FAILED" ? "REFUND_REVIEW" : "HELD";
    return this.saveRefund(item, refundId, status);
  }

  private async saveRefund(
    item: typeof pendingSettlements.$inferSelect,
    refundId: string | null,
    status: string
  ) {
    const id = item.id;
    return this.db.transaction(async (tx) => {
      // Lock the buyer order first, as dispute creation does. A refund that
      // appeared settled can still fail after the dispute was recorded.
      let nextStatus = status;
      if (item.status === "RELEASED" && status === "REFUND_REVIEW") {
        await tx
          .select({ id: orders.id })
          .from(orders)
          .where(eq(orders.id, item.buyerOrderId))
          .for("update");
        const [dispute] = await tx
          .select({ id: ticketAuditEvents.id })
          .from(ticketAuditEvents)
          .where(
            and(
              eq(ticketAuditEvents.eventId, item.eventId),
              eq(ticketAuditEvents.action, "CHARGEBACK_DISPUTE_OPENED"),
              sql`${ticketAuditEvents.metadata}->>'orderId' = ${item.buyerOrderId}`
            )
          )
          .limit(1);
        if (dispute) nextStatus = "FROZEN_DISPUTE";
      }
      const [current] = await tx
        .select()
        .from(pendingSettlements)
        .where(eq(pendingSettlements.id, id))
        .for("update");
      if (!current || (current.settlementRefId && current.settlementRefId !== refundId)) return false;

      // A dispute cannot retract a refund already sent to Stripe. Preserve
      // its verified reference once, without releasing the local hold.
      if (current.status === "FROZEN_DISPUTE") {
        if (current.settlementRefId || !refundId || !current.amountCents) return false;
        await tx.update(pendingSettlements).set({ settlementRefId: refundId }).where(eq(pendingSettlements.id, id));
        await tx.insert(ticketAuditEvents).values({
          id: uid("aud"),
          eventId: current.eventId,
          actorIdentityId: null,
          action: "SELLER_REFUND_DURING_DISPUTE",
          metadata: {
            pendingSettlementId: id,
            providerStatus: status === "RELEASED" ? "SUCCEEDED" : status === "HELD" ? "PENDING" : "FAILED"
          }
        });
        return false;
      }
      // A duplicate is a no-op only against the locked row. The state read
      // before the provider lookup may already have been superseded.
      if (current.status === status && current.settlementRefId === refundId) return false;
      if (status === "HELD" && current.settlementRefId && current.status !== "HELD") return false;
      if (current.status !== item.status || current.releaseAt.getTime() !== item.releaseAt.getTime()) {
        return "changed" as const;
      }
      await tx
        .update(pendingSettlements)
        .set({ status: nextStatus, settlementRefId: refundId })
        .where(eq(pendingSettlements.id, id));
      if (status === "HELD") return false;
      if (status === "RELEASED")
        await tx
          .update(exchangeListings)
          .set({ settlementRefId: refundId })
          .where(eq(exchangeListings.id, item.listingId));
      await tx.insert(ticketAuditEvents).values({
        id: uid("aud"),
        eventId: item.eventId,
        actorIdentityId: item.sellerIdentityId,
        action: status === "RELEASED" ? "SELLER_REFUND_CONFIRMED" : "SELLER_REFUND_REVIEW",
        metadata: { pendingSettlementId: id, settlementRefId: refundId, amountCents: item.amountCents, status: nextStatus }
      });
      return status === "RELEASED";
    });
  }

  private async countHeldTickets(eventId: string, identityId: string, db = this.db): Promise<number> {
    const res = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(tickets)
      .where(
        and(
          eq(tickets.eventId, eventId),
          eq(tickets.ownerIdentityId, identityId),
          inArray(tickets.status, ["RESERVED", "ACTIVE", "LISTED_IN_POOL", "MATCHING_LOCKED", "TRANSFER_PENDING"])
        )
      );
    return res[0]?.count ?? 0;
  }
}
