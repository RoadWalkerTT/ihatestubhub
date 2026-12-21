import crypto from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  createLotteryCommitment,
  generateEventKeyPair,
  PolicyConfigSchema,
  runVerifiableLotteryDraw,
  validatePolicyForJurisdiction,
  type PolicyConfig
} from "@ihatestubhub/core";
import { databaseCompany, type AppDb } from "../db/client.js";
import { checkEventAllowance, type HostingSource } from "../hosting.js";
import {
  directSales,
  events,
  identities,
  lotteryEntries,
  orders,
  ticketAuditEvents,
  tickets,
  ticketTiers,
  waitlistEntries
} from "../db/schema.js";
import {
  effectiveVerificationLevel,
  isVerifiedFan,
  type IdentityVerificationAdapter,
  type VerifiedIdentityInput
} from "../adapters/identity.js";
import type { ChargeResult, PaymentAdapter } from "../adapters/payment.js";

function uid(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

interface PrimaryOrderInput {
  eventId: string;
  tierId: string;
  identityId: string;
  quantity: number;
  lotteryEntryId?: string;
  paidAtOverride?: Date;
}

export class TicketingService {
  constructor(
    private readonly db: AppDb,
    private readonly paymentAdapter: PaymentAdapter,
    private readonly identityAdapter: IdentityVerificationAdapter,
    private readonly hosting?: HostingSource
  ) {}

  async registerIdentity(
    input: VerifiedIdentityInput & { role?: "FAN" | "ORGANIZER_ADMIN" | "GATE_STAFF" }
  ) {
    const verified = await this.identityAdapter.verifyAndHash(input);
    const id = uid("ident");

    const existingByDedup = await this.db
      .select()
      .from(identities)
      .where(eq(identities.identityDedupHash, verified.identityDedupHash));
    if (existingByDedup.length > 0) {
      throw new Error(
        "Duplicate verified identity detected: one account per verified phone/government ID."
      );
    }

    const [created] = await this.db
      .insert(identities)
      .values({
        id,
        email: input.email.trim().toLowerCase(),
        displayName: input.displayName.trim(),
        role: input.role ?? "FAN",
        phoneHash: verified.phoneHash,
        identityDedupHash: verified.identityDedupHash,
        verificationLevel: verified.verificationLevel,
        passkeyRegistered: input.passkeyRegistered ?? false
      })
      .returning();

    return created!;
  }

  async listIdentities() {
    return this.db.select().from(identities).orderBy(desc(identities.createdAt));
  }

  async createEvent(input: {
    slug: string;
    name: string;
    venueName: string;
    city: string;
    startsAt: Date;
    allocation?: "LOTTERY" | "DIRECT";
    timeZone?: string;
    currency?: string;
    policyConfig: Partial<PolicyConfig>;
    externalIssuerWebhookUrl?: string;
    actorIdentityId?: string;
    tiers: Array<{ name: string; faceValueCents: number; totalCapacity: number }>;
  }) {
    const policy = PolicyConfigSchema.parse(input.policyConfig);
    const compliance = validatePolicyForJurisdiction(policy);
    if (!compliance.compliant) {
      throw new Error(`Policy compliance error: ${compliance.errors.join(" ")}`);
    }

    const keys = generateEventKeyPair();
    const secretSeedHex = crypto.randomBytes(32).toString("hex");
    const commitmentHash = createLotteryCommitment(secretSeedHex);
    const eventId = uid("evt");

    return this.db.transaction(async (tx) => {
      const createdAt = this.hosting
        ? await checkEventAllowance(tx, this.hosting, databaseCompany(this.db))
        : undefined;
      const [createdEvent] = await tx
        .insert(events)
        .values({
          id: eventId,
          createdAt,
          slug: input.slug,
          name: input.name,
          venueName: input.venueName,
          city: input.city,
          startsAt: input.startsAt,
          allocation: input.allocation,
          timeZone: input.timeZone,
          currency: input.currency ?? "USD",
          policyConfig: policy,
          ed25519PublicKeyHex: keys.publicKeyHex,
          ed25519PrivateKeyHex: keys.privateKeyHex,
          lotteryCommitmentHash: commitmentHash,
          lotterySecretSeedHex: secretSeedHex,
          lotteryStatus: "OPEN",
          externalIssuerWebhookUrl: input.externalIssuerWebhookUrl ?? null
        })
        .returning();

      const createdTiers = [];
      for (const [displayOrder, tier] of input.tiers.entries()) {
        const [row] = await tx
          .insert(ticketTiers)
          .values({
            id: uid("tier"),
            eventId,
            name: tier.name,
            faceValueCents: tier.faceValueCents,
            totalCapacity: tier.totalCapacity,
            displayOrder,
            allocatedCount: 0
          })
          .returning();
        createdTiers.push(row!);
      }

      await tx.insert(ticketAuditEvents).values({
        id: uid("aud"),
        eventId,
        ticketId: null,
        actorIdentityId: input.actorIdentityId ?? null,
        action: "EVENT_CREATED",
        metadata: {
          jurisdictionCode: policy.jurisdictionCode,
          transferMode: policy.transferMode,
          feeAbsorptionPolicy: policy.feeAbsorptionPolicy,
          lotteryCommitmentHash: commitmentHash
        }
      });

      return {
        event: this.sanitizeEvent(createdEvent!),
        tiers: createdTiers,
        complianceWarnings: compliance.warnings
      };
    });
  }

  async listEvents() {
    const allEvents = await this.db.select().from(events).orderBy(events.startsAt);
    const allTiers = await this.db.select({
      tier: ticketTiers,
      held: sql<number>`(select coalesce(sum(quantity), 0)::int from ${directSales}
        where tier_id = ticket_tiers.id and status = 'PENDING' and expires_at > now())`
    }).from(ticketTiers).orderBy(ticketTiers.displayOrder, ticketTiers.id);
    // The catalog needs totals only. Avoid loading every fan's entry for
    // each public event list or embedded widget.
    const counts = await this.db
      .select({ eventId: lotteryEntries.eventId, total: sql<number>`count(*)::int` })
      .from(lotteryEntries)
      .groupBy(lotteryEntries.eventId);
    const entryCounts = new Map(counts.map(row => [row.eventId, row.total]));

    return allEvents.map((ev) => ({
      ...this.sanitizeEvent(ev),
      tiers: allTiers.filter(({ tier }) => tier.eventId === ev.id).map(({ tier, held }) =>
        ev.allocation === "DIRECT" ? { ...tier, heldCount: held } : tier),
      lotteryEntryCount: entryCounts.get(ev.id) ?? 0
    }));
  }

  async getEventOrThrow(eventId: string) {
    const [ev] = await this.db.select().from(events).where(eq(events.id, eventId));
    if (!ev) throw new Error(`Event not found: ${eventId}`);
    return ev;
  }

  async enterLottery(input: {
    eventId: string;
    tierId: string;
    identityId: string;
    requestedQuantity: number;
  }) {
    // Registrations run together but must commit before a draw reads its entrants.
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .select({
          allocation: events.allocation, lotteryStatus: events.lotteryStatus, policyConfig: events.policyConfig,
          tierId: ticketTiers.id,
          fan: {
            role: identities.role,
            isBanned: identities.isBanned,
            verificationLevel: identities.verificationLevel,
            verificationExpiresAt: identities.verificationExpiresAt
          }
        })
        .from(events)
        .leftJoin(ticketTiers, and(eq(ticketTiers.eventId, events.id), eq(ticketTiers.id, input.tierId)))
        .leftJoin(identities, eq(identities.id, input.identityId))
        .where(eq(events.id, input.eventId))
        .for("share", { of: events });
      if (!row) throw new Error(`Event not found: ${input.eventId}`);
      const { fan: ident, tierId, ...ev } = row;
      if (ev.allocation !== "LOTTERY" || ev.lotteryStatus !== "OPEN") {
        throw new Error("Lottery registration window is already closed for this event.");
      }

      if (!ident) throw new Error("Identity not found.");
      if (ident.isBanned) throw new Error("Identity is suspended by anti-scalping risk controls.");

      if (!isVerifiedFan(ident, ev.policyConfig.identityVerificationLevel)) {
        throw new Error(
          `Event requires ${ev.policyConfig.identityVerificationLevel}, identity has ${effectiveVerificationLevel(ident)}.`
        );
      }

      if (
        input.requestedQuantity < 1 ||
        input.requestedQuantity > ev.policyConfig.maxTicketsPerIdentity
      ) {
        throw new Error(
          `Requested quantity must be between 1 and ${ev.policyConfig.maxTicketsPerIdentity}.`
        );
      }

      if (!tierId) throw new Error("Ticket tier not found for event.");

      const [entry] = await tx
        .insert(lotteryEntries)
        .values({
          id: uid("lot"),
          eventId: input.eventId,
          tierId: input.tierId,
          identityId: input.identityId,
          requestedQuantity: input.requestedQuantity,
          allocatedQuantity: 0,
          status: "PENDING"
        })
        .onConflictDoNothing({ target: [lotteryEntries.eventId, lotteryEntries.identityId] })
        .returning();
      if (!entry) throw new Error("Identity already entered this event's verified lottery.");
      return entry;
    });
  }

  async runLotteryDraw(input: { eventId: string; publicBeacon: string }) {
    // Keep registration closed until winners, waitlists, inventory and audit commit together.
    return this.db.transaction(async (tx) => {
      const [ev] = await tx.select().from(events).where(eq(events.id, input.eventId)).for("update");
      if (!ev) throw new Error(`Event not found: ${input.eventId}`);
      if (ev.allocation !== "LOTTERY" || ev.lotteryStatus !== "OPEN") {
        throw new Error("Lottery has already been drawn.");
      }

      const tiers = await tx
        .select()
        .from(ticketTiers)
        .where(eq(ticketTiers.eventId, input.eventId))
        .orderBy(ticketTiers.id)
        .for("update");

      const proofs = [];

      for (const tier of tiers) {
        const entries = await tx
          .select()
          .from(lotteryEntries)
          .where(and(eq(lotteryEntries.eventId, input.eventId), eq(lotteryEntries.tierId, tier.id)));

        const availableCapacity = Math.max(0, tier.totalCapacity - tier.allocatedCount);
        const proof = runVerifiableLotteryDraw({
          secretSeedHex: ev.lotterySecretSeedHex,
          expectedCommitmentHash: ev.lotteryCommitmentHash,
          publicBeacon: `${input.publicBeacon}:${tier.id}`,
          entries: entries.map((e) => ({
            entryId: e.id,
            identityId: e.identityId,
            requestedQuantity: e.requestedQuantity
          })),
          totalCapacity: availableCapacity
        });

        for (const winner of proof.winners) {
          await tx
            .update(lotteryEntries)
            .set({
              allocatedQuantity: winner.allocatedQuantity,
              status: "WON"
            })
            .where(eq(lotteryEntries.id, winner.entryId));
        }

        // Non-winners are automatically seeded into the deterministic FIFO waitlist
        let pos = 1;
        for (const wl of proof.waitlistOrder) {
          await tx
            .update(lotteryEntries)
            .set({ status: "WAITLISTED", allocatedQuantity: 0 })
            .where(eq(lotteryEntries.id, wl.entryId));

          await tx.insert(waitlistEntries).values({
            id: uid("wl"),
            eventId: input.eventId,
            tierId: tier.id,
            identityId: wl.identityId,
            // An exchange entry always reserves one seat, even after a group draw.
            requestedQuantity: 1,
            autoBuySetupIntentId: null,
            status: "WAITING",
            fifoPosition: pos++
          });
        }

        await tx
          .update(ticketTiers)
          .set({ allocatedCount: tier.allocatedCount + proof.totalAllocatedSeats })
          .where(eq(ticketTiers.id, tier.id));

        proofs.push({ tierId: tier.id, tierName: tier.name, proof });
      }

      await tx
        .update(events)
        .set({ lotteryStatus: "DRAWN", lotteryBeacon: input.publicBeacon })
        .where(eq(events.id, input.eventId));

      await tx.insert(ticketAuditEvents).values({
        id: uid("aud"),
        eventId: input.eventId,
        ticketId: null,
        actorIdentityId: null,
        action: "LOTTERY_DRAWN",
        metadata: {
          commitmentHash: ev.lotteryCommitmentHash,
          revealedSeedHex: ev.lotterySecretSeedHex,
          publicBeacon: input.publicBeacon,
          tierProofSummaries: proofs.map((p) => ({
            tierId: p.tierId,
            winners: p.proof.winners.length,
            waitlisted: p.proof.waitlistOrder.length,
            allocatedSeats: p.proof.totalAllocatedSeats
          }))
        }
      });

      return {
        eventId: input.eventId,
        commitmentHash: ev.lotteryCommitmentHash,
        revealedSeedHex: ev.lotterySecretSeedHex,
        publicBeacon: input.publicBeacon,
        tierProofs: proofs
      };
    });
  }

  // Call within a transaction. Both checkout preparation and issuance
  // serialize on the winning entry before checking ownership and price.
  async lotteryQuote(input: { lotteryEntryId: string; identityId?: string }) {
    const [entry] = await this.db
      .select()
      .from(lotteryEntries)
      .where(eq(lotteryEntries.id, input.lotteryEntryId))
      .for("update");
    if (!entry || (input.identityId && input.identityId !== entry.identityId)) {
      throw new Error("Lottery entry not found for this identity.");
    }
    if (entry.status !== "WON" || entry.allocatedQuantity <= 0) {
      throw new Error(`Lottery entry is not claimable (status=${entry.status}).`);
    }
    const quote = await this.primaryQuote({
      eventId: entry.eventId,
      tierId: entry.tierId,
      identityId: entry.identityId,
      quantity: entry.allocatedQuantity
    });
    const [fan] = await this.db.select().from(identities).where(eq(identities.id, entry.identityId)).for("update");
    if (!isVerifiedFan(fan, quote.ev.policyConfig.identityVerificationLevel))
      throw new Error("The winner no longer meets the event verification requirement.");
    return { entry, ...quote };
  }

  async claimLotteryWin(input: { lotteryEntryId: string; paidAtOverride?: Date; identityId?: string }) {
    return this.db.transaction(async (tx) =>
      new TicketingService(tx, this.paymentAdapter, this.identityAdapter).issueLotteryWin(input)
    );
  }

  async issueLotteryWin(
    input: { lotteryEntryId: string; paidAtOverride?: Date; identityId?: string },
    confirmed?: { amountCents: number; currency: string; charge: ChargeResult }
  ) {
    const quote = await this.lotteryQuote(input);
    const { entry, ev, subtotalCents } = quote;
    if (confirmed && (confirmed.amountCents !== subtotalCents || confirmed.currency !== ev.currency)) {
      throw new Error("Reservation price has changed.");
    }
    return this.mintPrimaryOrder(
      {
        eventId: entry.eventId,
        tierId: entry.tierId,
        identityId: entry.identityId,
        quantity: entry.allocatedQuantity,
        lotteryEntryId: entry.id,
        paidAtOverride: input.paidAtOverride
      },
      quote,
      confirmed?.charge
    );
  }

  async primaryQuote(input: PrimaryOrderInput, settling = false) {
    const ev = await this.getEventOrThrow(input.eventId);
    const [tier] = await this.db
      .select()
      .from(ticketTiers)
      .where(and(eq(ticketTiers.id, input.tierId), eq(ticketTiers.eventId, input.eventId)))
      .for("update");
    if (!tier) throw new Error("Tier not found.");

    const activeHeld = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(tickets)
      .where(
        and(
          eq(tickets.eventId, input.eventId),
          eq(tickets.ownerIdentityId, input.identityId),
          inArray(tickets.status, ["RESERVED", "ACTIVE", "LISTED_IN_POOL", "MATCHING_LOCKED", "TRANSFER_PENDING"])
        )
      );
    const currentCount = activeHeld[0]?.count ?? 0;
    const withinLimit = currentCount + input.quantity <= ev.policyConfig.maxTicketsPerIdentity;
    if (!withinLimit && !settling) {
      throw new Error(
        `Per-identity ticket limit exceeded (${ev.policyConfig.maxTicketsPerIdentity} max per event).`
      );
    }

    const subtotalCents = tier.faceValueCents * input.quantity;
    return { ev, tier, subtotalCents, withinLimit };
  }

  async issuePrimaryOrder(input: PrimaryOrderInput, confirmedCharge?: ChargeResult) {
    const quote = await this.primaryQuote(input);
    if (quote.tier.allocatedCount + input.quantity > quote.tier.totalCapacity)
      throw new Error("Not enough tickets available.");
    return this.mintPrimaryOrder(input, quote, confirmedCharge);
  }

  private async mintPrimaryOrder(
    input: PrimaryOrderInput,
    { ev, tier, subtotalCents }: Awaited<ReturnType<TicketingService["primaryQuote"]>>,
    confirmedCharge?: ChargeResult
  ) {
    const orderId = uid("ord");
    const charge =
      confirmedCharge ??
      (subtotalCents === 0
        ? { paymentIntentId: "free_" + orderId, paidAt: new Date(), gatewayFeeCents: 0 }
        : await this.paymentAdapter.createPrimaryCharge({
            amountCents: subtotalCents,
            currency: ev.currency,
            identityId: input.identityId,
            eventId: ev.id,
            idempotencyKey: `primary:${input.lotteryEntryId ?? orderId}`
          }));

    const paidAt = input.paidAtOverride ?? charge.paidAt;

    const [createdOrder] = await this.db
      .insert(orders)
      .values({
        id: orderId,
        eventId: ev.id,
        identityId: input.identityId,
        orderType: "PRIMARY",
        subtotalCents,
        serviceFeeCents: 0,
        totalChargedCents: subtotalCents,
        organizerSubsidyCents: 0,
        paymentProvider: this.paymentAdapter.providerName,
        paymentIntentId: charge.paymentIntentId,
        paidAt,
        status: "PAID"
      })
      .returning();

    const existingTicketsCount = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(tickets)
      .where(eq(tickets.tierId, tier.id));
    let seatNum = (existingTicketsCount[0]?.count ?? 0) + 1;

    const mintedTickets = [];
    for (let i = 0; i < input.quantity; i++) {
      const seatLabel = `${tier.name.slice(0, 3).toUpperCase()}-R${Math.ceil(seatNum / 10)}-S${((seatNum - 1) % 10) + 1}`;
      seatNum++;

      const [tkt] = await this.db
        .insert(tickets)
        .values({
          id: uid("tkt"),
          eventId: ev.id,
          tierId: tier.id,
          orderId,
          ownerIdentityId: input.identityId,
          seatLabel,
          faceValueCents: tier.faceValueCents,
          status: "ACTIVE",
          credentialVersion: 1,
          transferCount: 0,
          parentTicketId: null
        })
        .returning();

      mintedTickets.push(tkt!);

      await this.db.insert(ticketAuditEvents).values({
        id: uid("aud"),
        ticketId: tkt!.id,
        eventId: ev.id,
        actorIdentityId: input.identityId,
        action: "TICKET_ISSUED_PRIMARY",
        metadata: {
          orderId,
          faceValueCents: tier.faceValueCents,
          seatLabel
        }
      });
    }

    if (input.lotteryEntryId) {
      await this.db
        .update(lotteryEntries)
        .set({ status: "CLAIMED" })
        .where(eq(lotteryEntries.id, input.lotteryEntryId));
    } else {
      await this.db
        .update(ticketTiers)
        .set({ allocatedCount: tier.allocatedCount + input.quantity })
        .where(eq(ticketTiers.id, tier.id));
    }

    return { order: createdOrder!, tickets: mintedTickets };
  }

  async listLotteryEntries(eventId: string) {
    return this.db
      .select()
      .from(lotteryEntries)
      .where(eq(lotteryEntries.eventId, eventId))
      .orderBy(lotteryEntries.createdAt);
  }

  async listTickets(filter?: { eventId?: string; ownerIdentityId?: string }) {
    if (filter?.eventId && filter?.ownerIdentityId) {
      return this.db
        .select()
        .from(tickets)
        .where(
          and(
            eq(tickets.eventId, filter.eventId),
            eq(tickets.ownerIdentityId, filter.ownerIdentityId)
          )
        )
        .orderBy(desc(tickets.createdAt));
    }
    if (filter?.eventId) {
      return this.db
        .select()
        .from(tickets)
        .where(eq(tickets.eventId, filter.eventId))
        .orderBy(desc(tickets.createdAt));
    }
    if (filter?.ownerIdentityId) {
      return this.db
        .select()
        .from(tickets)
        .where(eq(tickets.ownerIdentityId, filter.ownerIdentityId))
        .orderBy(desc(tickets.createdAt));
    }
    return this.db.select().from(tickets).orderBy(desc(tickets.createdAt));
  }

  private sanitizeEvent(ev: typeof events.$inferSelect) {
    return {
      id: ev.id,
      slug: ev.slug,
      name: ev.name,
      venueName: ev.venueName,
      city: ev.city,
      startsAt: ev.startsAt,
      allocation: ev.allocation,
      timeZone: ev.timeZone,
      currency: ev.currency,
      policyConfig: ev.policyConfig,
      ed25519PublicKeyHex: ev.ed25519PublicKeyHex,
      lotteryCommitmentHash: ev.lotteryCommitmentHash,
      lotteryStatus: ev.lotteryStatus,
      lotteryBeacon: ev.lotteryBeacon,
      revealedSeedHex: ev.lotteryStatus === "DRAWN" ? ev.lotterySecretSeedHex : null,
      createdAt: ev.createdAt
    };
  }
}
