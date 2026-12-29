import crypto from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  createLotteryCommitment,
  generateEventKeyPair,
  PolicyConfigSchema,
  runVerifiableLotteryDraw,
  validatePolicyForJurisdiction,
  type IdentityVerificationLevel,
  type PolicyConfig
} from "@ihatestubhub/core";
import type { AppDb } from "../db/client.js";
import {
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
  meetsVerificationLevel,
  type IdentityVerificationAdapter,
  type VerifiedIdentityInput
} from "../adapters/identity.js";
import { assertConfirmedCharge, ChargeDeclined, MockPaymentAdapter, PaymentUnconfirmed, type PaymentAdapter } from "../adapters/payment.js";

function uid(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

interface PrimarySelection {
  eventId: string;
  tierId: string;
  identityId: string;
  quantity: number;
}

export class TicketingService {
  constructor(
    private readonly db: AppDb,
    private readonly paymentAdapter: PaymentAdapter,
    private readonly identityAdapter: IdentityVerificationAdapter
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
    currency?: string;
    policyConfig: Partial<PolicyConfig>;
    externalIssuerWebhookUrl?: string;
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

    return this.db.transaction(async tx => {
      const [createdEvent] = await tx
        .insert(events)
        .values({
          id: eventId,
          slug: input.slug,
          name: input.name,
          venueName: input.venueName,
          city: input.city,
          startsAt: input.startsAt,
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
      for (const tier of input.tiers) {
        const [row] = await tx
          .insert(ticketTiers)
          .values({
            id: uid("tier"),
            eventId,
            name: tier.name,
            faceValueCents: tier.faceValueCents,
            totalCapacity: tier.totalCapacity,
            allocatedCount: 0
          })
          .returning();
        createdTiers.push(row!);
      }

      await tx.insert(ticketAuditEvents).values({
        id: uid("aud"),
        eventId,
        ticketId: null,
        actorIdentityId: null,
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
    const allTiers = await this.db.select().from(ticketTiers);
    // The catalog needs totals only. Avoid loading every fan's entry for
    // each public event list or embedded widget.
    const counts = await this.db
      .select({ eventId: lotteryEntries.eventId, total: sql<number>`count(*)::int` })
      .from(lotteryEntries)
      .groupBy(lotteryEntries.eventId);
    const entryCounts = new Map(counts.map(row => [row.eventId, row.total]));

    return allEvents.map((ev) => ({
      ...this.sanitizeEvent(ev),
      tiers: allTiers.filter((t) => t.eventId === ev.id),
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
    return this.db.transaction(tx =>
      new TicketingService(tx, this.paymentAdapter, this.identityAdapter).registerEntry(input)
    );
  }

  private async registerEntry(input: {
    eventId: string; tierId: string; identityId: string; requestedQuantity: number;
  }) {
    // The draw takes an exclusive lock before reading entrants and inventory.
    const [ev] = await this.db.select().from(events).where(eq(events.id, input.eventId)).for("share");
    if (!ev || ev.lotteryStatus !== "OPEN") {
      throw new Error("Lottery registration window is already closed for this event.");
    }

    const [ident] = await this.db
      .select()
      .from(identities)
      .where(eq(identities.id, input.identityId));
    if (!ident) throw new Error("Identity not found.");
    if (ident.role !== "FAN" || ident.isBanned) throw new Error("Identity is suspended by anti-scalping risk controls.");

    if (
      !meetsVerificationLevel(
        ident.verificationLevel as IdentityVerificationLevel,
        ev.policyConfig.identityVerificationLevel
      )
    ) {
      throw new Error(
        `Event requires ${ev.policyConfig.identityVerificationLevel}, identity has ${ident.verificationLevel}.`
      );
    }

    if (
      !Number.isSafeInteger(input.requestedQuantity) || input.requestedQuantity < 1 ||
      input.requestedQuantity > ev.policyConfig.maxTicketsPerIdentity
    ) {
      throw new Error(
        `Requested quantity must be between 1 and ${ev.policyConfig.maxTicketsPerIdentity}.`
      );
    }

    const [tier] = await this.db
      .select()
      .from(ticketTiers)
      .where(and(eq(ticketTiers.id, input.tierId), eq(ticketTiers.eventId, input.eventId)));
    if (!tier) throw new Error("Ticket tier not found for event.");

    const existing = await this.db
      .select()
      .from(lotteryEntries)
      .where(
        and(eq(lotteryEntries.eventId, input.eventId), eq(lotteryEntries.identityId, input.identityId))
      );
    if (existing.length > 0) {
      throw new Error("Identity already entered this event's verified lottery.");
    }

    const [entry] = await this.db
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
      .returning();

    return entry!;
  }

  async runLotteryDraw(input: { eventId: string; publicBeacon: string }) {
    return this.db.transaction(tx =>
      new TicketingService(tx, this.paymentAdapter, this.identityAdapter).draw(input)
    );
  }

  private async draw(input: { eventId: string; publicBeacon: string }) {
    const [ev] = await this.db.select().from(events).where(eq(events.id, input.eventId)).for("update");
    if (!ev || ev.lotteryStatus !== "OPEN") {
      throw new Error("Lottery has already been drawn.");
    }

    const tiers = await this.db
      .select()
      .from(ticketTiers)
      .where(eq(ticketTiers.eventId, input.eventId)).for("update");

    const proofs = [];

    for (const tier of tiers) {
      const entries = await this.db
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
        await this.db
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
        await this.db
          .update(lotteryEntries)
          .set({ status: "WAITLISTED", allocatedQuantity: 0 })
          .where(eq(lotteryEntries.id, wl.entryId));

        await this.db.insert(waitlistEntries).values({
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

      await this.db
        .update(ticketTiers)
        .set({ allocatedCount: tier.allocatedCount + proof.totalAllocatedSeats })
        .where(eq(ticketTiers.id, tier.id));

      proofs.push({ tierId: tier.id, tierName: tier.name, proof });
    }

    await this.db
      .update(events)
      .set({ lotteryStatus: "DRAWN", lotteryBeacon: input.publicBeacon })
      .where(eq(events.id, input.eventId));

    await this.db.insert(ticketAuditEvents).values({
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
  }

  async claimLotteryWin(input: { lotteryEntryId: string; identityId: string }) {
    return this.db.transaction(async tx => {
      const [entry] = await tx.select().from(lotteryEntries)
        .where(and(eq(lotteryEntries.id, input.lotteryEntryId), eq(lotteryEntries.identityId, input.identityId)))
        .for("update");
      if (!entry) throw new Error("Lottery entry not found for this identity.");
      if (entry.status !== "WON" || entry.allocatedQuantity <= 0 || entry.allocatedQuantity > entry.requestedQuantity)
        throw new Error("Lottery entry is not claimable.");
      return new TicketingService(tx, this.paymentAdapter, this.identityAdapter).issueLocked({
        eventId: entry.eventId, tierId: entry.tierId, identityId: entry.identityId, quantity: entry.allocatedQuantity
      }, entry.id);
    });
  }

  // Internal inventory issuance for seeds and rehearsals. An arbitrary entry ID
  // must never turn this into a claim for seats already reserved by a draw.
  async issuePrimaryOrder(input: PrimarySelection & { paidAtOverride?: Date }) {
    if ("lotteryEntryId" in input || (input.paidAtOverride && !(this.paymentAdapter instanceof MockPaymentAdapter)))
      throw new Error("Invalid primary order.");
    return this.db.transaction(tx =>
      new TicketingService(tx, this.paymentAdapter, this.identityAdapter).issueLocked(input)
    );
  }

  private async issueLocked(input: PrimarySelection & { paidAtOverride?: Date }, lotteryEntryId?: string) {
    if (!Number.isSafeInteger(input.quantity) || input.quantity <= 0) throw new Error("Invalid ticket quantity.");
    // Lock the buyer across tiers, then the tier across buyers. The subsequent
    // count sees tickets committed by the previous lock holder at READ COMMITTED.
    const [buyer] = await this.db.select().from(identities).where(eq(identities.id, input.identityId)).for("update");
    const ev = await this.getEventOrThrow(input.eventId);
    if (!buyer || buyer.role !== "FAN" || buyer.isBanned ||
        !meetsVerificationLevel(buyer.verificationLevel as IdentityVerificationLevel, ev.policyConfig.identityVerificationLevel))
      throw new Error("A verified fan account is required.");
    const [tier] = await this.db.select().from(ticketTiers)
      .where(and(eq(ticketTiers.id, input.tierId), eq(ticketTiers.eventId, input.eventId))).for("update");
    if (!tier) throw new Error("Tier not found.");
    if (lotteryEntryId ? ev.lotteryStatus !== "DRAWN" || tier.allocatedCount < input.quantity
      : tier.allocatedCount + input.quantity > tier.totalCapacity)
      throw new Error("Insufficient ticket inventory.");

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
    if (currentCount + input.quantity > ev.policyConfig.maxTicketsPerIdentity) {
      throw new Error(
        `Per-identity ticket limit exceeded (${ev.policyConfig.maxTicketsPerIdentity} max per event).`
      );
    }

    const subtotalCents = tier.faceValueCents * input.quantity;
    if (!Number.isSafeInteger(subtotalCents) || subtotalCents < 0 || subtotalCents > 2147483647)
      throw new Error("Invalid order total.");
    const existingTicketsCount = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(tickets)
      .where(and(eq(tickets.tierId, tier.id), sql`${tickets.parentTicketId} IS NULL`));
    const issued = existingTicketsCount[0]!.count;
    if (issued + input.quantity > (lotteryEntryId ? tier.allocatedCount : tier.totalCapacity))
      throw new Error("Insufficient ticket inventory.");

    const orderId = uid("ord");
    const expected = {
      amountCents: subtotalCents, currency: ev.currency, identityId: input.identityId, eventId: ev.id,
      idempotencyKey: `primary:${lotteryEntryId ?? orderId}`
    };
    let paymentProvider = "free";
    let paymentIntentId = orderId;
    let paidAt = new Date();
    if (subtotalCents > 0) {
      if (!lotteryEntryId && !(this.paymentAdapter instanceof MockPaymentAdapter))
        throw new Error("Direct paid checkout is unavailable.");
      const charge = await this.paymentAdapter.createPrimaryCharge({ ...expected }).catch(error => {
        if (error instanceof ChargeDeclined) throw error;
        throw new PaymentUnconfirmed();
      });
      assertConfirmedCharge(charge, expected);
      paymentProvider = this.paymentAdapter.providerName;
      paymentIntentId = charge.paymentIntentId;
      paidAt = input.paidAtOverride ?? charge.paidAt;
    }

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
        paymentProvider,
        paymentIntentId,
        paidAt,
        status: "PAID"
      })
      .returning();

    let seatNum = issued + 1;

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

    if (lotteryEntryId) {
      await this.db
        .update(lotteryEntries)
        .set({ status: "CLAIMED" })
        .where(eq(lotteryEntries.id, lotteryEntryId));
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
