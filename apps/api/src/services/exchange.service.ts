import crypto from "node:crypto";
import { and, asc, desc, eq, gt, inArray, lte, sql } from "drizzle-orm";
import {
  assertResalePriceAllowed,
  assertValidTicketTransition,
  calculateResaleBreakdown,
  isExchangeWindowOpen,
  selectSettlementRoute,
  type IdentityVerificationLevel,
  type TicketStatus
} from "@ihatestubhub/core";
import type { AppDb } from "../db/client.js";
import {
  events,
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
import { meetsVerificationLevel } from "../adapters/identity.js";
import { assertConfirmedCharge, ChargeDeclined, PaymentUnconfirmed, type PaymentAdapter } from "../adapters/payment.js";

function uid(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

export interface ExchangeMatchOutcome {
  matched: boolean;
  mode?: "AUTO_BUY_SETTLED" | "MANUAL_OFFER_LOCKED";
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
  constructor(
    private readonly db: AppDb,
    private readonly paymentAdapter: PaymentAdapter,
    private readonly externalIssuerAdapter?: ExternalIssuerAdapter,
    private readonly distributedLock?: DistributedLock
  ) {}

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
    if (!ev || ev.freeAdmission || ev.paidAdmission) throw new Error("Exchange is unavailable for this event.");

    if (!isExchangeWindowOpen(ev.startsAt, ev.policyConfig, now)) {
      throw new Error("Official face-value exchange window is currently closed for this event.");
    }

    if (tkt.faceValueCents <= 0) throw new Error("Free tickets cannot be listed for paid resale.");
    const listedPriceCents = input.requestedPriceCents ?? tkt.faceValueCents;
    assertResalePriceAllowed(tkt.faceValueCents, listedPriceCents, ev.policyConfig);

    const listingId = uid("exl");

    await this.db.transaction(async (tx) => {
      // Increment credentialVersion immediately so previously issued FairPass tokens become invalid in CRL
      const [changed] = await tx
        .update(tickets)
        .set({
          status: "LISTED_IN_POOL",
          credentialVersion: tkt.credentialVersion + 1,
          updatedAt: now
        })
        .where(and(eq(tickets.id, tkt.id), eq(tickets.ownerIdentityId, tkt.ownerIdentityId),
          eq(tickets.status, "ACTIVE"), eq(tickets.credentialVersion, tkt.credentialVersion)))
        .returning();
      if (!changed) throw new Error("Ticket state changed. Refresh your wallet.");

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

    const matchOutcome = await this.tryMatchPool(tkt.eventId, tkt.tierId, now);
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
      const [withdrawn] = await tx.update(exchangeListings).set({ status: "WITHDRAWN" })
        .where(and(eq(exchangeListings.id, listing.id), eq(exchangeListings.status, "OPEN")))
        .returning();
      if (!withdrawn) throw new Error("Listing is no longer open.");

      const [changed] = await tx
        .update(tickets)
        .set({
          status: "ACTIVE",
          credentialVersion: tkt.credentialVersion + 1,
          updatedAt: now
        })
        .where(and(eq(tickets.id, tkt.id), eq(tickets.ownerIdentityId, tkt.ownerIdentityId),
          eq(tickets.status, "LISTED_IN_POOL"), eq(tickets.credentialVersion, tkt.credentialVersion)))
        .returning();
      if (!changed) throw new Error("Ticket state changed. Refresh your wallet.");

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
    const now = input.now ?? new Date();
    const entryId = await this.db.transaction(tx =>
      new ExchangeService(tx, this.paymentAdapter).registerWaitlist(input)
    );
    const matchOutcome = await this.tryMatchPool(input.eventId, input.tierId, now);
    const [entry] = await this.db.select().from(waitlistEntries).where(eq(waitlistEntries.id, entryId));
    return { waitlistEntry: entry!, matchOutcome };
  }

  private async registerWaitlist(input: {
    eventId: string; tierId: string; identityId: string; requestedQuantity?: number; autoBuy?: boolean;
  }) {
    const [ev] = await this.db.select().from(events).where(eq(events.id, input.eventId)).for("share");
    if (!ev || ev.freeAdmission || ev.paidAdmission) throw new Error("Exchange is unavailable for this event.");

    const [ident] = await this.db
      .select()
      .from(identities)
      .where(eq(identities.id, input.identityId)).for("share");
    const [tier] = await this.db.select().from(ticketTiers)
      .where(and(eq(ticketTiers.id, input.tierId), eq(ticketTiers.eventId, input.eventId))).for("update");
    if (!tier) throw new Error("Tier not found.");
    if (!ident) throw new Error("Identity not found.");
    if (ident.role !== "FAN" || ident.isBanned) throw new Error("Identity is banned.");

    if (
      !meetsVerificationLevel(
        ident.verificationLevel as IdentityVerificationLevel,
        ev.policyConfig.identityVerificationLevel
      )
    ) {
      throw new Error(
        `Waitlist requires ${ev.policyConfig.identityVerificationLevel}, identity has ${ident.verificationLevel}.`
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
          inArray(waitlistEntries.status, ["WAITING", "OFFERED"])
        )
      );

    const current = existingWaiting[0];
    if (current?.status === "OFFERED") throw new Error("An offer is already in progress.");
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

    if (current) {
      // Legacy group requests are skipped by matching until the fan explicitly
      // confirms a single seat. Keep the original FIFO position on reconfirmation.
      const [updated] = await this.db.update(waitlistEntries)
        .set({ requestedQuantity: 1, autoBuySetupIntentId: setupIntentId })
        .where(and(eq(waitlistEntries.id, current.id), eq(waitlistEntries.status, "WAITING")))
        .returning();
      if (!updated) throw new Error("Waitlist position changed. Refresh your wallet.");
      return updated.id;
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

    return entry!.id;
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
    now = new Date()
  ): Promise<ExchangeMatchOutcome> {
    if (this.distributedLock) {
      return this.distributedLock.withLock(`match:${eventId}:${tierId}`, 10_000, () =>
        this.executeMatchPool(eventId, tierId, now)
      );
    }
    return this.executeMatchPool(eventId, tierId, now);
  }

  private async executeMatchPool(
    eventId: string,
    tierId: string,
    now = new Date()
  ): Promise<ExchangeMatchOutcome> {
    const [ev] = await this.db.select().from(events).where(eq(events.id, eventId));
    if (!ev || ev.freeAdmission || ev.paidAdmission) return { matched: false };

    // Phase A: Acquire atomic match reservation
    const reservation = await this.db.transaction(async (tx) => {
      const openListings = await tx
        .select()
        .from(exchangeListings)
        .where(
          and(
            eq(exchangeListings.eventId, eventId),
            eq(exchangeListings.tierId, tierId),
            eq(exchangeListings.status, "OPEN")
          )
        )
        .orderBy(asc(exchangeListings.createdAt))
        .limit(1)
        .for("update", { skipLocked: true });

      const listing = openListings[0];
      if (!listing) return null;

      // Pick earliest WAITING entry whose identity is NOT the seller
      const candidates = await tx
        .select()
        .from(waitlistEntries)
        .where(
          and(
            eq(waitlistEntries.eventId, eventId),
            eq(waitlistEntries.tierId, tierId),
            eq(waitlistEntries.status, "WAITING"),
            eq(waitlistEntries.requestedQuantity, 1)
          )
        )
        .orderBy(asc(waitlistEntries.fifoPosition))
        .for("update", { skipLocked: true });

      const buyerEntry = candidates.find((c) => c.identityId !== listing.sellerIdentityId);
      if (!buyerEntry) return null;

      const lockExpiresAt = new Date(now.getTime() + 15 * 60 * 1000);

      await tx
        .update(exchangeListings)
        .set({
          status: buyerEntry.autoBuySetupIntentId ? "SETTLING" : "LOCKED",
          lockedByWaitlistId: buyerEntry.id,
          lockExpiresAt: buyerEntry.autoBuySetupIntentId ? null : lockExpiresAt
        })
        .where(eq(exchangeListings.id, listing.id));

      const [locked] = await tx.update(tickets).set({ status: "MATCHING_LOCKED", updatedAt: now })
        .where(and(eq(tickets.id, listing.ticketId), eq(tickets.status, "LISTED_IN_POOL"),
          eq(tickets.ownerIdentityId, listing.sellerIdentityId), eq(tickets.tierId, tierId),
          eq(tickets.eventId, eventId))).returning();
      if (!locked) throw new Error("Listed ticket is no longer available.");

      await tx
        .update(waitlistEntries)
        .set({ status: "OFFERED" })
        .where(eq(waitlistEntries.id, buyerEntry.id));

      return { listing, buyerEntry };
    });

    if (!reservation) return { matched: false };

    const { listing, buyerEntry } = reservation;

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
      useOffSessionSetupIntent: true,
      now
    });
  }

  async claimManualWaitlistOffer(input: {
    waitlistEntryId: string;
    buyerIdentityId: string;
    now?: Date;
  }): Promise<ExchangeMatchOutcome> {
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
    if (!ev || ev.freeAdmission || ev.paidAdmission) throw new Error("Exchange is unavailable for this event.");

    // Reserve this exact offer before charging. A concurrent claim or expiry loses the race.
    const [reserved] = await this.db.update(exchangeListings).set({ status: "SETTLING", lockExpiresAt: null })
      .where(and(eq(exchangeListings.id, listing.id), eq(exchangeListings.status, "LOCKED"),
        eq(exchangeListings.lockedByWaitlistId, buyerEntry.id), gt(exchangeListings.lockExpiresAt, now),
        eq(exchangeListings.tierId, buyerEntry.tierId), eq(exchangeListings.eventId, buyerEntry.eventId))).returning();
    if (!reserved) throw new Error("Offer already claimed or released.");
    const outcome = await this.settleLockedExchange({
      ev, listing, buyerEntry, useOffSessionSetupIntent: false, now
    });
    if (outcome.waitlistEntryId !== buyerEntry.id || !outcome.newTicketId) {
      throw new Error("Payment failed and the reservation was released.");
    }
    return outcome;
  }

  private async settleLockedExchange(input: {
    ev: typeof events.$inferSelect;
    listing: typeof exchangeListings.$inferSelect;
    buyerEntry: typeof waitlistEntries.$inferSelect;
    useOffSessionSetupIntent: boolean;
    now: Date;
  }): Promise<ExchangeMatchOutcome> {
    const { ev, listing, buyerEntry, now } = input;
    const breakdown = calculateResaleBreakdown(
      listing.listedPriceCents,
      ev.policyConfig.feeAbsorptionPolicy,
      undefined,
      undefined,
      ev.currency
    );

    const buyerOrderId = uid("ord");

    const expected = {
      amountCents: breakdown.buyerPaysCents, currency: ev.currency,
      identityId: buyerEntry.identityId, eventId: ev.id,
      idempotencyKey: `exchange-${input.useOffSessionSetupIntent ? "charge" : "manual"}:${listing.id}:${buyerEntry.id}`
    };
    let buyerCharge;
    try {
      if (!await this.canReceive(ev, buyerEntry.identityId)) throw new ChargeDeclined();
      buyerCharge = input.useOffSessionSetupIntent && buyerEntry.autoBuySetupIntentId
        ? await this.paymentAdapter.chargeOffSession({ ...expected, setupIntentId: buyerEntry.autoBuySetupIntentId })
        : await this.paymentAdapter.createPrimaryCharge({ ...expected });
      assertConfirmedCharge(buyerCharge, expected);
    } catch (error) {
      // A timeout, malformed result or pending charge may still move money.
      // Leave SETTLING fenced from expiry and rematching until reconciled.
      if (!(error instanceof ChargeDeclined)) throw new PaymentUnconfirmed();
      await this.db.transaction(async (tx) => {
        const [released] = await tx.update(exchangeListings)
          .set({ status: "OPEN", lockedByWaitlistId: null, lockExpiresAt: null })
          .where(and(eq(exchangeListings.id, listing.id), eq(exchangeListings.status, "SETTLING"),
            eq(exchangeListings.lockedByWaitlistId, buyerEntry.id))).returning();
        const [restored] = await tx.update(tickets)
          .set({ status: "LISTED_IN_POOL", updatedAt: now })
          .where(and(eq(tickets.id, listing.ticketId), eq(tickets.status, "MATCHING_LOCKED")))
          .returning();
        const [expired] = await tx.update(waitlistEntries).set({ status: "EXPIRED" })
          .where(and(eq(waitlistEntries.id, buyerEntry.id), eq(waitlistEntries.status, "OFFERED")))
          .returning();
        if (!released || !restored || !expired) throw new Error("Exchange reservation changed.");
      });
      // Auto-buy is still inside the distributed pool lock.
      return input.useOffSessionSetupIntent
        ? this.executeMatchPool(ev.id, listing.tierId, now)
        : this.tryMatchPool(ev.id, listing.tierId, now);
    }

    // Fetch seller ticket & original order to route settlement
    const [sellerTicket] = await this.db
      .select()
      .from(tickets)
      .where(eq(tickets.id, listing.ticketId));
    if (!sellerTicket) throw new Error("Seller ticket disappeared during settlement.");

    const [originalOrder] = await this.db
      .select()
      .from(orders)
      .where(eq(orders.id, sellerTicket.orderId));
    if (!originalOrder) throw new Error("Original order missing for seller ticket.");

    const settlementRoute = selectSettlementRoute(
      originalOrder.paidAt,
      now,
      ev.policyConfig.nativeRefundWindowDays
    );

    const deferSettlement = ev.policyConfig.delaySellerRefundUntilEventComplete;
    const pendingSettlementId = uid("pset");
    const releaseAt = deferSettlement ? new Date(ev.startsAt.getTime() + 24 * 60 * 60 * 1000) : now;
    let settlementRefId = `deferred:${pendingSettlementId}`;
    const newTicketId = uid("tkt");

    // Phase C: Atomic Ledger Swap (Revoke Seller Ticket + Mint Buyer Ticket + Update Order/Credit/Audit)
    await this.db.transaction(async (tx) => {
      if (!await new ExchangeService(tx, this.paymentAdapter).canReceive(ev, buyerEntry.identityId, true))
        throw new PaymentUnconfirmed();
      const [reservation] = await tx.select().from(exchangeListings).where(and(
        eq(exchangeListings.id, listing.id), eq(exchangeListings.status, "SETTLING"),
        eq(exchangeListings.lockedByWaitlistId, buyerEntry.id))).for("update");
      const [offer] = await tx.select().from(waitlistEntries).where(and(
        eq(waitlistEntries.id, buyerEntry.id), eq(waitlistEntries.status, "OFFERED"),
        eq(waitlistEntries.identityId, buyerEntry.identityId))).for("update");
      if (!reservation || !offer) throw new PaymentUnconfirmed();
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
        paidAt: buyerCharge.paidAt,
        status: "PAID"
      });

      const [revoked] = await tx
        .update(tickets)
        .set({
          status: "TRANSFERRED_OUT",
          credentialVersion: sellerTicket.credentialVersion + 1,
          updatedAt: now
        })
        .where(and(eq(tickets.id, sellerTicket.id), eq(tickets.status, "MATCHING_LOCKED"),
          eq(tickets.ownerIdentityId, listing.sellerIdentityId), eq(tickets.tierId, listing.tierId),
          eq(tickets.credentialVersion, sellerTicket.credentialVersion))).returning();
      if (!revoked) throw new PaymentUnconfirmed();

      await tx.insert(tickets).values({
        id: newTicketId,
        eventId: ev.id,
        tierId: sellerTicket.tierId,
        orderId: buyerOrderId,
        ownerIdentityId: buyerEntry.identityId,
        seatLabel: sellerTicket.seatLabel,
        faceValueCents: sellerTicket.faceValueCents,
        status: "ACTIVE",
        credentialVersion: 1,
        transferCount: sellerTicket.transferCount + 1,
        parentTicketId: sellerTicket.id
      });

      await tx
        .update(exchangeListings)
        .set({
          status: "SOLD",
          settlementRoute,
          settlementRefId
        })
        .where(eq(exchangeListings.id, listing.id));

      await tx
        .update(waitlistEntries)
        .set({ status: "FULFILLED" })
        .where(eq(waitlistEntries.id, buyerEntry.id));

      // Commit the obligation with the swap. Never refund the seller for a rolled-back sale.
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
        releaseAt,
        status: "HELD"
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

    if (!deferSettlement) {
      // A failed refund stays HELD for maintenance. The buyer already owns the reissue.
      const reference = await this.releaseSettlement(pendingSettlementId, now).catch(() => null);
      if (reference) settlementRefId = reference;
    }

    if (this.externalIssuerAdapter && ev.externalIssuerWebhookUrl) {
      await this.externalIssuerAdapter.notifyTicketRevoked({
        webhookUrl: ev.externalIssuerWebhookUrl,
        eventId: ev.id,
        revokedTicketId: sellerTicket.id,
        reason: "EXCHANGE_SOLD"
      });
      await this.externalIssuerAdapter.notifyTicketReissued({
        webhookUrl: ev.externalIssuerWebhookUrl,
        eventId: ev.id,
        newTicketId,
        parentTicketId: sellerTicket.id,
        newOwnerIdentityId: buyerEntry.identityId
      });
    }

    return {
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
    const [tkt] = await this.db.select().from(tickets).where(eq(tickets.id, input.ticketId));
    if (!tkt) throw new Error("Ticket not found.");
    if (tkt.ownerIdentityId !== input.fromIdentityId) {
      throw new Error("Only the current ticket owner can initiate a transfer.");
    }
    assertValidTicketTransition(tkt.status as TicketStatus, "TRANSFER_PENDING");

    const [ev] = await this.db.select().from(events).where(eq(events.id, tkt.eventId));
    if (!ev || ev.freeAdmission || ev.paidAdmission) throw new Error("Exchange is unavailable for this event.");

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

    await this.db.transaction(async (tx) => {
      const [changed] = await tx
        .update(tickets)
        .set({
          status: "TRANSFER_PENDING",
          credentialVersion: tkt.credentialVersion + 1,
          updatedAt: now
        })
        .where(and(eq(tickets.id, tkt.id), eq(tickets.ownerIdentityId, tkt.ownerIdentityId),
          eq(tickets.status, "ACTIVE"), eq(tickets.credentialVersion, tkt.credentialVersion)))
        .returning();
      if (!changed) throw new Error("Ticket state changed. Refresh your wallet.");

      await tx.insert(ticketTransfers).values({
        id: transferId,
        ticketId: tkt.id,
        fromIdentityId: input.fromIdentityId,
        toEmail: input.toEmail.trim().toLowerCase(),
        status: "PENDING",
        expiresAt
      });
    });

    const [transfer] = await this.db
      .select()
      .from(ticketTransfers)
      .where(eq(ticketTransfers.id, transferId));

    return transfer!;
  }

  // Cancellation, expiry and acceptance lock the same invitation before
  // changing ownership. Only the original pending ticket can be restored.
  private async restoreTransfer(
    tx: AppDb,
    transfer: Pick<typeof ticketTransfers.$inferSelect, "id" | "ticketId" | "fromIdentityId">,
    status: "CANCELLED" | "EXPIRED",
    now: Date
  ) {
    const [ticket] = await tx.update(tickets)
      .set({ status: "ACTIVE", credentialVersion: sql`${tickets.credentialVersion} + 1`, updatedAt: now })
      .where(and(eq(tickets.id, transfer.ticketId), eq(tickets.ownerIdentityId, transfer.fromIdentityId),
        eq(tickets.status, "TRANSFER_PENDING")))
      .returning();
    if (!ticket) throw new Error("Ticket unavailable.");

    await tx.update(ticketTransfers).set({ status, toEmail: "" }).where(eq(ticketTransfers.id, transfer.id));
    await tx.insert(ticketAuditEvents).values({
      id: uid("aud"), eventId: ticket.eventId, ticketId: transfer.ticketId,
      actorIdentityId: status === "CANCELLED" ? transfer.fromIdentityId : null,
      action: "TICKET_DIRECT_TRANSFER_" + status, metadata: { transferId: transfer.id }, createdAt: now
    });
    return { transferId: transfer.id, ticketId: transfer.ticketId, status };
  }

  async cancelControlledTransfer(input: { transferId: string; fromIdentityId: string; now?: Date }) {
    return this.db.transaction(async tx => {
      const [row] = await tx.select({
        id: ticketTransfers.id, ticketId: ticketTransfers.ticketId, fromIdentityId: ticketTransfers.fromIdentityId
      }).from(ticketTransfers).where(and(eq(ticketTransfers.id, input.transferId),
        eq(ticketTransfers.fromIdentityId, input.fromIdentityId), eq(ticketTransfers.status, "PENDING")))
        .for("update");
      if (!row) throw new Error("Pending transfer not found.");
      return this.restoreTransfer(tx, row, "CANCELLED", input.now ?? new Date());
    });
  }

  async expireStaleTransfers(now = new Date()) {
    return this.db.transaction(async tx => {
      // Skip rows held by an acceptance, a gate transaction or another worker.
      // Never reactivate a revoked, admitted or differently owned ticket.
      const due = await tx.select({
        id: ticketTransfers.id, ticketId: ticketTransfers.ticketId, fromIdentityId: ticketTransfers.fromIdentityId
      }).from(ticketTransfers).innerJoin(tickets, and(
        eq(tickets.id, ticketTransfers.ticketId), eq(tickets.ownerIdentityId, ticketTransfers.fromIdentityId),
        eq(tickets.status, "TRANSFER_PENDING")
      )).where(and(eq(ticketTransfers.status, "PENDING"), lte(ticketTransfers.expiresAt, now)))
        .orderBy(asc(ticketTransfers.expiresAt), asc(ticketTransfers.id)).limit(100)
        .for("update", { skipLocked: true });
      for (const transfer of due) await this.restoreTransfer(tx, transfer, "EXPIRED", now);
      return { expiredCount: due.length };
    });
  }

  async acceptControlledTransfer(input: {
    transferId: string;
    recipientIdentityId: string;
    now?: Date;
  }) {
    return this.db.transaction(async (tx) => {
      const [recipient] = await tx.select().from(identities)
        .where(eq(identities.id, input.recipientIdentityId)).for("update");
      if (!recipient || recipient.role !== "FAN" || recipient.isBanned)
        throw new Error("Recipient identity not found.");
      const [xfr] = await tx.select().from(ticketTransfers)
        .where(eq(ticketTransfers.id, input.transferId)).for("update");
      if (!xfr || xfr.status !== "PENDING") throw new Error("Pending transfer not found.");
      const now = input.now ?? new Date();
      if (xfr.expiresAt.getTime() <= now.getTime()) throw new Error("Transfer claim window has expired.");
      if (recipient.id === xfr.fromIdentityId || recipient.email.toLowerCase() !== xfr.toEmail.toLowerCase()) {
        throw new Error("Matching email rule violation: recipient account email must exactly match the transfer email.");
      }

      const [oldTicket] = await tx.select().from(tickets).where(and(eq(tickets.id, xfr.ticketId),
        eq(tickets.status, "TRANSFER_PENDING"), eq(tickets.ownerIdentityId, xfr.fromIdentityId))).for("update");
      if (!oldTicket) throw new Error("Ticket unavailable.");
      const [ev] = await tx.select().from(events).where(eq(events.id, oldTicket.eventId));
      if (!ev || ev.freeAdmission || ev.paidAdmission || ev.policyConfig.transferMode !== "DIRECT_TRANSFER_ALLOWED" ||
          oldTicket.transferCount >= ev.policyConfig.maxTransferHops ||
          !await new ExchangeService(tx, this.paymentAdapter).canReceive(ev, recipient.id))
        throw new Error("Transfer is not permitted for this recipient.");

      const newTicketId = uid("tkt");
      await tx
        .update(ticketTransfers)
        .set({ status: "ACCEPTED" })
        .where(eq(ticketTransfers.id, xfr.id));

      await tx
        .update(tickets)
        .set({
          status: "TRANSFERRED_OUT",
          credentialVersion: oldTicket.credentialVersion + 1,
          updatedAt: now
        })
        .where(eq(tickets.id, oldTicket.id));

      await tx.insert(tickets).values({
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
      });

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
      const [newTicket] = await tx.select().from(tickets).where(eq(tickets.id, newTicketId));
      return { revokedTicketId: oldTicket.id, newTicket: newTicket! };
    });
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
  async expireStaleOffers(now = new Date()) {
    const expiredListings = await this.db
      .select()
      .from(exchangeListings)
      .where(and(eq(exchangeListings.status, "LOCKED"), lte(exchangeListings.lockExpiresAt, now)));

    let expiredCount = 0;
    let rematchedCount = 0;

    for (const listing of expiredListings) {
      if (!listing.lockedByWaitlistId) continue;
      const offerId = listing.lockedByWaitlistId;
      const released = await this.db.transaction(async (tx) => {
        const [row] = await tx
          .update(exchangeListings)
          .set({ status: "OPEN", lockedByWaitlistId: null, lockExpiresAt: null })
          .where(and(eq(exchangeListings.id, listing.id), eq(exchangeListings.status, "LOCKED"),
            eq(exchangeListings.lockedByWaitlistId, offerId), lte(exchangeListings.lockExpiresAt, now))).returning();
        if (!row) return false;

        await tx
          .update(tickets)
          .set({ status: "LISTED_IN_POOL", updatedAt: now })
          .where(eq(tickets.id, listing.ticketId));

        if (listing.lockedByWaitlistId) {
          await tx
            .update(waitlistEntries)
            .set({ status: "EXPIRED" })
            .where(eq(waitlistEntries.id, listing.lockedByWaitlistId));
        }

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
      });
      if (!released) continue;

      expiredCount++;
      const rematch = await this.tryMatchPool(listing.eventId, listing.tierId, now);
      if (rematch.matched) rematchedCount++;
    }

    return { expiredCount, rematchedCount };
  }

  /**
   * Background worker method: releases post-event deferred seller refunds once releaseAt passes
   * and no chargeback dispute froze the settlement.
   */
  async processDueSettlements(now = new Date()) {
    const due = await this.db
      .select({ id: pendingSettlements.id })
      .from(pendingSettlements)
      .where(and(eq(pendingSettlements.status, "HELD"), lte(pendingSettlements.releaseAt, now)));

    let releasedCount = 0;
    for (const candidate of due) {
      try {
        if (await this.releaseSettlement(candidate.id, now)) releasedCount++;
      } catch (error) {
        if (!(error instanceof PaymentUnconfirmed || error instanceof ChargeDeclined)) throw error;
        // Keep this obligation held. Other sellers should still be processed.
      }
    }
    return { releasedCount };
  }

  private async releaseSettlement(id: string, now: Date) {
    // Both the immediate path and maintenance may attempt the same obligation.
    return this.db.transaction(async (tx) => {
      const [item] = await tx.select().from(pendingSettlements)
        .where(and(
          eq(pendingSettlements.id, id),
          eq(pendingSettlements.status, "HELD"),
          lte(pendingSettlements.releaseAt, now)
        ))
        .for("update", { skipLocked: true });
      if (!item) return null;
      // Changing the configured provider must never reinterpret an old payment reference.
      const [origin] = await tx.select({ provider: orders.paymentProvider, intent: orders.paymentIntentId })
        .from(exchangeListings).innerJoin(tickets, eq(tickets.id, exchangeListings.ticketId))
        .innerJoin(orders, eq(orders.id, tickets.orderId)).where(eq(exchangeListings.id, item.listingId));
      if (!origin || origin.provider !== this.paymentAdapter.providerName || origin.intent !== item.originalPaymentIntentId)
        return null;
      let settlementRefId: string;
      let applyStoreCredit = false;
      if (item.settlementRoute === "NATIVE_REFUND") {
        const refund = await this.paymentAdapter.refundOriginalCharge({
          originalPaymentIntentId: item.originalPaymentIntentId,
          amountCents: item.amountCents,
          currency: item.currency,
          idempotencyKey: `deferred-refund:${item.id}`
        });
        if (!refund.refundId?.trim() || refund.amountCents !== item.amountCents) throw new PaymentUnconfirmed();
        settlementRefId = refund.refundId;
      } else {
        const payout = await this.paymentAdapter.issueFallbackPayout({
          identityId: item.sellerIdentityId,
          amountCents: item.amountCents,
          currency: item.currency,
          reason: "Exchange settlement release",
          idempotencyKey: `exchange-credit:${item.id}`
        });
        if (!payout.payoutId?.trim() || payout.amountCents !== item.amountCents ||
            !["ORGANIZER_STORE_CREDIT", "BANK_TRANSFER_ADAPTER"].includes(payout.method))
          throw new PaymentUnconfirmed();
        applyStoreCredit = payout.method === "ORGANIZER_STORE_CREDIT";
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
      if (applyStoreCredit) {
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
      return settlementRefId;
    });
  }

  private async canReceive(ev: typeof events.$inferSelect, identityId: string, lock = false) {
    const query = this.db.select().from(identities).where(eq(identities.id, identityId));
    const [buyer] = await (lock ? query.for("update") : query);
    return !!buyer && buyer.role === "FAN" && !buyer.isBanned &&
      meetsVerificationLevel(buyer.verificationLevel as IdentityVerificationLevel, ev.policyConfig.identityVerificationLevel) &&
      await this.countHeldTickets(ev.id, identityId) < ev.policyConfig.maxTicketsPerIdentity;
  }

  private async countHeldTickets(eventId: string, identityId: string): Promise<number> {
    const res = await this.db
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
