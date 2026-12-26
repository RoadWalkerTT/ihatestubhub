import crypto from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  createLotteryCommitment,
  IDENTITY_VERIFICATION_LEVELS,
  generateEventKeyPair,
  PolicyConfigSchema,
  runVerifiableLotteryDraw,
  validatePolicyForJurisdiction,
  type PolicyConfig
} from "@ihatestubhub/core";
import { databaseCompany, type AppDb } from "../db/client.js";
import { activeSession, InvalidSessionError } from "./auth.service.js";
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
  isVerifiedFan,
  type IdentityVerificationAdapter,
  type VerifiedIdentityInput
} from "../adapters/identity.js";
import type { ChargeResult, PaymentAdapter } from "../adapters/payment.js";

function uid(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

type QuoteMode = "issue" | "reserve" | "settle";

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
      if (!(input.startsAt.getTime() > Date.now())) throw new Error("Event start must be in the future.");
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
    requestedQuantity: number;
  } & ({ identityId: string } | { sessionToken: string })) {
    // HTTP requests always supply a session. Only trusted in-process callers
    // such as the demo seeder can register by identity directly.
    const applicant = "sessionToken" in input
      ? sql`SELECT identities.* FROM identities
            JOIN auth_sessions ON auth_sessions.identity_id = identities.id
            WHERE ${activeSession(input.sessionToken)}`
      : sql`SELECT * FROM identities WHERE id = ${input.identityId}`;
    // One statement holds a shared lock through the insert. A competing draw
    // takes FOR UPDATE and must either include this entry or close it out.
    // Use the same ordered levels as isVerifiedFan. Unknown ranks fail closed.
    const levels = sql`ARRAY[${sql.join(IDENTITY_VERIFICATION_LEVELS.map(level => sql`${level}`), sql`, `)}]::text[]`;
    const id = uid("lot");
    // Keep out-of-range quantities on the normal quota rejection path even
    // when the value would overflow a PostgreSQL integer parameter.
    const quantity = Number.isInteger(input.requestedQuantity) && input.requestedQuantity <= 2147483647
      && input.requestedQuantity > 0 ? input.requestedQuantity : 0;
    const [row] = (await this.db.execute(sql`
      WITH locked AS (
        SELECT id, starts_at, allocation, lottery_status, policy_config FROM events
        WHERE id = ${input.eventId} FOR SHARE
      ), candidate AS MATERIALIZED (
        SELECT e.id AS event_id, e.allocation, e.lottery_status, t.id AS tier_id,
          e.starts_at > clock_timestamp() AS before_start,
          i.id AS fan_id, i.role, i.is_banned,
          (e.policy_config->>'maxTicketsPerIdentity')::int AS quota,
          e.policy_config->>'identityVerificationLevel' AS required,
          CASE WHEN i.verification_expires_at <= clock_timestamp()
               THEN 'EMAIL_ONLY' ELSE i.verification_level END AS actual
        FROM (${applicant}) i
        LEFT JOIN locked e ON true
        LEFT JOIN ticket_tiers t ON t.event_id = e.id AND t.id = ${input.tierId}
      ), checked AS (
        SELECT *, role = 'FAN' AND array_position(${levels}, actual) >= array_position(${levels}, required) AS verified
        FROM candidate
      ), inserted AS (
        INSERT INTO lottery_entries (id, event_id, tier_id, identity_id, requested_quantity)
        SELECT ${id}, event_id, tier_id, fan_id, ${quantity}
        FROM checked
        WHERE allocation = 'LOTTERY' AND lottery_status = 'OPEN' AND before_start AND NOT is_banned AND verified
          AND tier_id IS NOT NULL AND ${quantity} BETWEEN 1 AND quota
        ON CONFLICT (event_id, identity_id) DO NOTHING
        RETURNING created_at
      )
      SELECT checked.*, inserted.created_at FROM checked LEFT JOIN inserted ON true
    `)).rows;
    if (!row) {
      if ("sessionToken" in input) throw new InvalidSessionError();
      throw new Error("Identity not found.");
    }
    if (row.event_id == null) throw new Error(`Event not found: ${input.eventId}`);
    if (row.allocation !== "LOTTERY" || row.lottery_status !== "OPEN" || !row.before_start)
      throw new Error("Lottery registration window is already closed for this event.");
    if (row.is_banned) throw new Error("Identity is suspended by anti-scalping risk controls.");
    if (!row.verified) throw new Error(`Event requires ${row.required}, identity has ${row.actual}.`);
    if (quantity < 1 || quantity > Number(row.quota))
      throw new Error(`Requested quantity must be between 1 and ${row.quota}.`);
    if (row.tier_id == null) throw new Error("Ticket tier not found for event.");
    if (!row.created_at) throw new Error("Identity already entered this event's verified lottery.");
    return {
      id, eventId: input.eventId, tierId: input.tierId, identityId: row.fan_id as string,
      requestedQuantity: input.requestedQuantity, allocatedQuantity: 0, status: "PENDING",
      createdAt: new Date(row.created_at as string)
    };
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

      if (ev.startsAt.getTime() <= Date.now()) throw new Error("Lottery draw closed at event start.");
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
    // A verified checkout can arrive after the deadline. Only a new claim
    // (including a free claim) needs to start before the event.
    if (!confirmed && ev.startsAt.getTime() <= Date.now()) throw new Error("Lottery claims are closed.");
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

  private async primaryQuote(input: PrimaryOrderInput, mode: QuoteMode = "issue") {
    const [quote] = await this.db
      .select({
        ev: {
          id: events.id, allocation: events.allocation, startsAt: events.startsAt,
          policyConfig: events.policyConfig, currency: events.currency
        },
        tier: ticketTiers
      })
      .from(ticketTiers)
      .innerJoin(events, eq(ticketTiers.eventId, events.id))
      .where(and(eq(ticketTiers.id, input.tierId), eq(ticketTiers.eventId, input.eventId)))
      .for("update", { of: ticketTiers });
    if (!quote) {
      await this.getEventOrThrow(input.eventId);
      throw new Error("Tier not found.");
    }

    const { ev, tier } = quote;
    // Start a new statement after waiting for the tier. At READ COMMITTED
    // this sees the previous holder's committed tickets. Reservations check
    // both the buyer (any unresolved tier) and inventory (unexpired seats on
    // this tier only) in the same snapshot. Settlement already owns its hold.
    const [counts] = await this.db
      .select({
        active: sql<number>`count(*)::int`,
        pending: mode === "reserve"
          ? sql<boolean>`exists(select 1 from ${directSales}
              where identity_id = ${input.identityId} and event_id = ${ev.id} and status = 'PENDING')`
          : sql<boolean>`false`,
        held: mode === "reserve"
          ? sql<number>`(select coalesce(sum(quantity), 0)::int from ${directSales}
              where tier_id = ${tier.id} and status = 'PENDING' and expires_at > ${new Date().toISOString()})`
          : sql<number>`0`
      })
      .from(tickets)
      .where(
        and(
          eq(tickets.eventId, input.eventId),
          eq(tickets.ownerIdentityId, input.identityId),
          inArray(tickets.status, ["RESERVED", "ACTIVE", "LISTED_IN_POOL", "MATCHING_LOCKED", "TRANSFER_PENDING"])
        )
      );
    const currentCount = counts!.active;
    const withinLimit = currentCount + input.quantity <= ev.policyConfig.maxTicketsPerIdentity;
    if (!withinLimit && mode !== "settle") {
      throw new Error(
        `Per-identity ticket limit exceeded (${ev.policyConfig.maxTicketsPerIdentity} max per event).`
      );
    }

    const subtotalCents = tier.faceValueCents * input.quantity;
    return { ev, tier, subtotalCents, withinLimit, pending: counts!.pending, held: counts!.held };
  }

  // Only use inside the transaction holding the tier lock. Bind issuance to
  // this selection so a caller cannot substitute a different buyer or price.
  async directQuote(input: PrimaryOrderInput, mode: QuoteMode = "issue") {
    const selection = { ...input };
    const quote = await this.primaryQuote(selection, mode);
    let used = false;
    const issue = async (charge?: ChargeResult) => {
      if (mode !== "settle" && quote.ev.startsAt.getTime() <= Date.now())
        throw new Error("Direct sales are closed.");
      if (used || !quote.withinLimit) throw new Error("Invalid ticket reservation.");
      if (quote.tier.allocatedCount + selection.quantity > quote.tier.totalCapacity)
        throw new Error("Not enough tickets available.");
      used = true;
      return this.mintPrimaryOrder(selection, quote, charge);
    };
    return { ...quote, issue };
  }

  async issuePrimaryOrder(input: PrimaryOrderInput, confirmedCharge?: ChargeResult) {
    return this.db.transaction(async tx => {
      const ticketing = new TicketingService(tx, this.paymentAdapter, this.identityAdapter);
      const quote = await ticketing.directQuote(input);
      return quote.issue(confirmedCharge);
    });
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

    const created = this.db.$with("created_order").as(this.db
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
      .returning());
    // Count issued seats only on fulfillment. Lottery allocations include
    // unclaimed wins, so the tier counter is not a seat number.
    const seats = this.db.select({ issued: sql<number>`count(*)::int`.as("issued") })
      .from(tickets).where(eq(tickets.tierId, tier.id)).as("seats");
    const [inserted] = await this.db.with(created).select().from(created).crossJoin(seats);
    const { created_order: createdOrder, seats: { issued } } = inserted!;

    const rows = Array.from({ length: input.quantity }, (_, index) => {
      const seat = issued + index;
      const seatLabel = `${tier.name.slice(0, 3).toUpperCase()}-R${Math.floor(seat / 10) + 1}-S${seat % 10 + 1}`;
      return {
        id: uid("tkt"), eventId: ev.id, tierId: tier.id, orderId,
        ownerIdentityId: input.identityId, seatLabel, faceValueCents: tier.faceValueCents,
        status: "ACTIVE", credentialVersion: 1, transferCount: 0, parentTicketId: null
      };
    });
    // PostgreSQL executes both write CTEs exactly once, even when their
    // results are unused. Keep one round trip per batch under the tier lock.
    const audit = this.db.$with("issuance_audit").as(
      this.db.insert(ticketAuditEvents).values(rows.map(({ id, seatLabel }) => ({
        id: uid("aud"), ticketId: id, eventId: ev.id,
        actorIdentityId: input.identityId, action: "TICKET_ISSUED_PRIMARY",
        metadata: { orderId, faceValueCents: tier.faceValueCents, seatLabel }
      })))
    );
    const allocation = input.lotteryEntryId
      ? this.db.$with("claim").as(this.db.update(lotteryEntries)
          .set({ status: "CLAIMED" }).where(eq(lotteryEntries.id, input.lotteryEntryId)))
      : this.db.$with("allocate").as(this.db.update(ticketTiers)
          .set({ allocatedCount: tier.allocatedCount + input.quantity }).where(eq(ticketTiers.id, tier.id)));
    const mintedTickets = await this.db.with(allocation, audit).insert(tickets).values(rows).returning();

    return { order: createdOrder, tickets: mintedTickets };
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
