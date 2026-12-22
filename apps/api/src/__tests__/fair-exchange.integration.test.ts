import { afterEach, describe, expect, it } from "vitest";
import { POLICY_PRESETS } from "@ihatestubhub/core";
import { createApp } from "../app.js";
import { WebhookExternalIssuerAdapter } from "../adapters/external-issuer.js";
import { DefaultIdentityAdapter } from "../adapters/identity.js";
import { MockPaymentAdapter } from "../adapters/payment.js";
import { createDatabase, type DatabaseHandle } from "../db/client.js";
import { pendingSettlements } from "../db/schema.js";
import { PaymentReviewService } from "../services/payment-review.service.js";
import { seedDemoData } from "../seed.js";

describe("Fair-Value Exchange & Anti-Scalping Integration Suite (PostgreSQL / PGlite)", () => {
  const handles: DatabaseHandle[] = [];

  afterEach(async () => {
    while (handles.length > 0) {
      await handles.pop()!.close();
    }
  });

  async function setup() {
    const dbHandle = await createDatabase();
    handles.push(dbHandle);
    const paymentAdapter = new MockPaymentAdapter();
    const identityAdapter = new DefaultIdentityAdapter("test-pepper");
    const externalIssuerAdapter = new WebhookExternalIssuerAdapter();
    const { app, services } = createApp({
      db: dbHandle.db,
      paymentAdapter,
      identityAdapter,
      externalIssuerAdapter
    });
    return { app, db: dbHandle.db, services, paymentAdapter, externalIssuerAdapter };
  }

  it("blocks VoIP burner numbers and duplicate identities", async () => {
    const { services } = await setup();

    await expect(
      services.ticketing.registerIdentity({
        email: "scalper@example.invalid",
        displayName: "Bot 1",
        phoneNumber: "+15551234567"
      })
    ).rejects.toThrow(/VoIP burner/);

    await services.ticketing.registerIdentity({
      email: "fan1@example.com",
      displayName: "Real Fan",
      phoneNumber: "+14158881111"
    });

    await expect(
      services.ticketing.registerIdentity({
        email: "fan1-alt@example.com",
        displayName: "Same Phone Alt",
        phoneNumber: "+14158881111"
      })
    ).rejects.toThrow(/Duplicate verified identity/);
  });

  it("enforces US 6-state transferability compliance at event creation", async () => {
    const { services } = await setup();

    await expect(
      services.ticketing.createEvent({
        slug: "illegal-ny-lock",
        name: "NY Locked Show",
        venueName: "MSG",
        city: "New York, NY",
        startsAt: new Date(Date.now() + 5 * 86400_000),
        policyConfig: {
          ...POLICY_PRESETS.STRICT_FACE_VALUE,
          jurisdictionCode: "US-NY",
          transferMode: "EXCHANGE_POOL_ONLY"
        },
        tiers: [{ name: "Floor", faceValueCents: 10000, totalCapacity: 10 }]
      })
    ).rejects.toThrow(/US-NY/);
  });

  it.each([false, true])("lottery through exchange, gate and telemetry with refund review %s", async (review) => {
    const { db, services, paymentAdapter, externalIssuerAdapter } = await setup();
    if (review) Object.assign(paymentAdapter, { refundRequiresReview: true });

    const seller = await services.ticketing.registerIdentity({
      email: "seller@fans.test",
      displayName: "Seller Fan",
      phoneNumber: "+14159990001"
    });
    const buyer = await services.ticketing.registerIdentity({
      email: "buyer@fans.test",
      displayName: "Buyer Fan",
      phoneNumber: "+14159990002"
    });

    const startsIn3Hours = new Date(Date.now() + 3 * 3600_000);
    const created = await services.ticketing.createEvent({
      slug: "banana-ball-test",
      name: "Banana Ball Test Game",
      venueName: "Grayson Stadium",
      city: "Savannah, GA",
      startsAt: startsIn3Hours,
      policyConfig: POLICY_PRESETS.STRICT_FACE_VALUE,
      externalIssuerWebhookUrl: "mock://pretix-bridge.local/hooks",
      tiers: [{ name: "Club", faceValueCents: 5000, totalCapacity: 1 }]
    });

    const tierId = created.tiers[0]!.id;

    // Both fans enter verified lottery (capacity is 1 seat -> 1 wins, 1 waitlisted)
    await services.ticketing.enterLottery({
      eventId: created.event.id,
      tierId,
      identityId: seller.id,
      requestedQuantity: 1
    });
    await services.ticketing.enterLottery({
      eventId: created.event.id,
      tierId,
      identityId: buyer.id,
      requestedQuantity: 1
    });

    const draw = await services.ticketing.runLotteryDraw({
      eventId: created.event.id,
      publicBeacon: "beacon-2026-test"
    });
    expect(draw.tierProofs[0]!.proof.winners).toHaveLength(1);
    expect(draw.tierProofs[0]!.proof.waitlistOrder).toHaveLength(1);

    const winnerId = draw.tierProofs[0]!.proof.winners[0]!.identityId;
    const loserId = draw.tierProofs[0]!.proof.waitlistOrder[0]!.identityId;
    const winnerEntryId = draw.tierProofs[0]!.proof.winners[0]!.entryId;

    const claim = await services.ticketing.claimLotteryWin({ lotteryEntryId: winnerEntryId });
    const originalTicket = claim.tickets[0]!;
    expect(originalTicket.faceValueCents).toBe(5000);

    // Issue a live FairPass BEFORE listing (within 4h reveal window) to prove it gets revoked on resale!
    const oldPass = await services.gate.issueLiveFairPass({
      ticketId: originalTicket.id,
      ownerIdentityId: winnerId
    });

    // Scalping attempt: listing $50 ticket for $500 MUST fail
    await expect(
      services.exchange.listTicketInPool({
        ticketId: originalTicket.id,
        sellerIdentityId: winnerId,
        requestedPriceCents: 50000
      })
    ).rejects.toThrow(/Anti-scalping violation/);

    // Non-winner upgrades their lottery-seeded FIFO waitlist slot to Auto-Buy (zero escrow SetupIntent)
    const wlUpgrade = await services.exchange.joinWaitlist({
      eventId: created.event.id,
      tierId,
      identityId: loserId,
      requestedQuantity: 1,
      autoBuy: true
    });
    expect(wlUpgrade.waitlistEntry.autoBuySetupIntentId).toBeTruthy();

    // Duplicate waitlist spam attempt must be rejected
    await expect(
      services.exchange.joinWaitlist({
        eventId: created.event.id,
        tierId,
        identityId: loserId,
        requestedQuantity: 1,
        autoBuy: true
      })
    ).rejects.toThrow(/already holds an active waitlist position/);

    // Winner returns ticket to Face-Value Pool -> instant atomic Auto-Buy Refund-and-Reissue!
    const listRes = await services.exchange.listTicketInPool({
      ticketId: originalTicket.id,
      sellerIdentityId: winnerId
    });
    expect(listRes.matchOutcome.mode).toBe("AUTO_BUY_SETTLED");
    expect(listRes.matchOutcome.settlementRoute).toBe("NATIVE_REFUND");
    expect(listRes.matchOutcome.breakdown?.buyerPaysCents).toBe(5000);
    expect(listRes.matchOutcome.breakdown?.sellerReceivesCents).toBe(5000);
    const settledTicketId = listRes.matchOutcome.newTicketId!;

    if (review) {
      expect(await db.select().from(pendingSettlements)).toMatchObject([{ status: "REFUND_REVIEW" }]);
      // A previously held item also needs review. Neither maintenance run may send money.
      await db.update(pendingSettlements).set({ status: "HELD", releaseAt: new Date(0) });
      for (let i = 0; i < 2; i++)
        expect(await services.exchange.processDueSettlements()).toEqual({ releasedCount: 0 });
      expect(paymentAdapter.refunds).toHaveLength(0);
      const dashboard = new PaymentReviewService(db, undefined, services.exchange, services.direct);
      const report = await dashboard.list({ view: "refunds", q: "", page: 1 }, true);
      expect(report.items).toMatchObject([
        { kind: "REFUND", status: "REFUND_REVIEW", amountCents: 5000, canRecheck: false }
      ]);
    } else {
      expect(paymentAdapter.refunds).toHaveLength(1);
      expect(paymentAdapter.refunds[0]!.amountCents).toBe(5000);
    }

    // Verify External Issuer Bridge HMAC-signed hooks fired for both revocation and reissuance
    expect(externalIssuerAdapter.dispatchedEvents.map((e) => e.payload.type)).toEqual([
      "ticket.revoked",
      "ticket.reissued"
    ]);
    expect(externalIssuerAdapter.dispatchedEvents[0]?.signatureHeader).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);

    // Seller's old FairPass MUST be rejected at venue gate!
    const oldGateAttempt = await services.gate.checkInAtGate({
      eventId: created.event.id,
      token: oldPass.token,
      gateId: "GATE-01"
    });
    expect(oldGateAttempt.admitted).toBe(false);
    expect(oldGateAttempt.reasonCode).toBe("TICKET_REVOKED");

    // Buyer's freshly reissued FairPass MUST be admitted and produce a signed check-in receipt
    const buyerPass = await services.gate.issueLiveFairPass({
      ticketId: settledTicketId,
      ownerIdentityId: loserId
    });
    const gateAdmit = await services.gate.checkInAtGate({
      eventId: created.event.id,
      token: buyerPass.token,
      gateId: "GATE-01"
    });
    expect(gateAdmit.admitted).toBe(true);
    expect(gateAdmit.receipt?.signatureHex).toHaveLength(128);

    // Re-scanning the same ticket MUST be blocked (anti pass-back)
    const doubleScan = await services.gate.checkInAtGate({
      eventId: created.event.id,
      token: buyerPass.token,
      gateId: "GATE-02"
    });
    expect(doubleScan.admitted).toBe(false);
    expect(doubleScan.reasonCode).toBe("DUPLICATE_SCAN");

    // Organizer telemetry must reflect 1 resale, fan savings, 100% attendance, $0 platform profit
    const telemetry = await services.analytics.getEventTelemetry(created.event.id);
    expect(telemetry.metrics.faceValueResalesCompleted).toBe(1);
    expect(telemetry.metrics.estimatedFanSavingsCents).toBeGreaterThan(0);
    expect(telemetry.metrics.attendanceRatePct).toBe(100);
    expect(telemetry.metrics.platformProfitCents).toBe(0);
  });

  it("routes settlements older than 170 days to Fallback Store Credit/Payout and recovers from declined Auto-Buy cards", async () => {
    const { services, paymentAdapter } = await setup();

    const seller = await services.ticketing.registerIdentity({
      email: "season@fans.test",
      displayName: "Season Holder",
      phoneNumber: "+14159991001"
    });
    const declinedBuyer = await services.ticketing.registerIdentity({
      email: "declined@fans.test",
      displayName: "Declined Card Fan",
      phoneNumber: "+14159991002"
    });
    const secondBuyer = await services.ticketing.registerIdentity({
      email: "backup@fans.test",
      displayName: "Second In Line",
      phoneNumber: "+14159991003"
    });

    const created = await services.ticketing.createEvent({
      slug: "season-game-old-purchase",
      name: "Season Opener",
      venueName: "Ballpark",
      city: "Savannah, GA",
      startsAt: new Date(Date.now() + 2 * 86400_000),
      policyConfig: POLICY_PRESETS.STRICT_FACE_VALUE,
      tiers: [{ name: "Field", faceValueCents: 6000, totalCapacity: 5 }]
    });

    // Primary purchase backdated 185 days ago (past Stripe's 180-day refund cliff)
    const purchased185DaysAgo = new Date(Date.now() - 185 * 86400_000);
    const primary = await services.ticketing.issuePrimaryOrder({
      eventId: created.event.id,
      tierId: created.tiers[0]!.id,
      identityId: seller.id,
      quantity: 1,
      paidAtOverride: purchased185DaysAgo
    });

    await services.exchange.joinWaitlist({
      eventId: created.event.id,
      tierId: created.tiers[0]!.id,
      identityId: declinedBuyer.id,
      autoBuy: true
    });
    await services.exchange.joinWaitlist({
      eventId: created.event.id,
      tierId: created.tiers[0]!.id,
      identityId: secondBuyer.id,
      autoBuy: true
    });

    // Simulate first waitlist buyer's off-session card failing -> engine must skip and settle with secondBuyer!
    paymentAdapter.failNextOffSessionCharge = true;

    const listed = await services.exchange.listTicketInPool({
      ticketId: primary.tickets[0]!.id,
      sellerIdentityId: seller.id
    });

    expect(listed.matchOutcome.matched).toBe(true);
    expect(listed.matchOutcome.mode).toBe("AUTO_BUY_SETTLED");
    expect(listed.matchOutcome.settlementRoute).toBe("FALLBACK_PAYOUT_OR_CREDIT");
    expect(paymentAdapter.refunds).toHaveLength(0);
    expect(paymentAdapter.fallbackPayouts).toHaveLength(1);

    // Verify seller received store credit and secondBuyer owns the reissued ticket
    const allIdents = await services.ticketing.listIdentities();
    const updatedSeller = allIdents.find((i) => i.id === seller.id);
    expect(updatedSeller?.storeCreditCents).toBe(6000);

    const secondBuyerTickets = await services.ticketing.listTickets({
      ownerIdentityId: secondBuyer.id
    });
    expect(secondBuyerTickets).toHaveLength(1);
    expect(secondBuyerTickets[0]!.status).toBe("ACTIVE");
  });

  it("enforces delayed reveal lock and US-NY controlled matching-email transfers", async () => {
    const { services } = await setup();

    const alice = await services.ticketing.registerIdentity({
      email: "alice@ny.test",
      displayName: "Alice NY",
      phoneNumber: "+12125551001"
    });
    const bob = await services.ticketing.registerIdentity({
      email: "bob@ny.test",
      displayName: "Bob NY",
      phoneNumber: "+12125551002"
    });
    const wrongPerson = await services.ticketing.registerIdentity({
      email: "intruder@ny.test",
      displayName: "Intruder",
      phoneNumber: "+12125551003"
    });

    const created = await services.ticketing.createEvent({
      slug: "ny-compliant-event",
      name: "Brooklyn Fair Night",
      venueName: "Barclays Center",
      city: "New York, NY",
      startsAt: new Date(Date.now() + 72 * 3600_000), // 72h away -> locked behind 4h reveal gate
      policyConfig: POLICY_PRESETS.US_TRANSFER_COMPLIANT,
      tiers: [{ name: "GA", faceValueCents: 6000, totalCapacity: 5 }]
    });

    const primary = await services.ticketing.issuePrimaryOrder({
      eventId: created.event.id,
      tierId: created.tiers[0]!.id,
      identityId: alice.id,
      quantity: 1
    });

    // Delayed reveal lock MUST reject issuing FairPass 72h before event
    await expect(
      services.gate.issueLiveFairPass({
        ticketId: primary.tickets[0]!.id,
        ownerIdentityId: alice.id
      })
    ).rejects.toThrow(/Delayed reveal lock active/);

    // Controlled transfer allowed in US-NY with exact email matching
    const transfer = await services.exchange.initiateControlledTransfer({
      ticketId: primary.tickets[0]!.id,
      fromIdentityId: alice.id,
      toEmail: "bob@ny.test"
    });

    await expect(
      services.exchange.acceptControlledTransfer({
        transferId: transfer.id,
        recipientIdentityId: wrongPerson.id
      })
    ).rejects.toThrow(/Matching email rule violation/);

    const accepted = await services.exchange.acceptControlledTransfer({
      transferId: transfer.id,
      recipientIdentityId: bob.id
    });
    expect(accepted.newTicket.ownerIdentityId).toBe(bob.id);
    expect(accepted.newTicket.transferCount).toBe(1);
  });

  it("seeds demo scenarios and serves HTTP API endpoints cleanly", async () => {
    const { app, services } = await setup();
    await seedDemoData({ ticketing: services.ticketing, exchange: services.exchange });

    const healthRes = await app.request("/health");
    expect(healthRes.status).toBe(200);

    const eventsRes = await app.request("/api/events");
    expect(eventsRes.status).toBe(200);
    const eventsJson = (await eventsRes.json()) as { events: Array<{ id: string; slug: string }> };
    expect(eventsJson.events).toHaveLength(6);

    const bananaEvent = eventsJson.events.find((e) => e.slug === "banana-ball-savannah-2026");
    expect(bananaEvent).toBeDefined();

    const organizer = (await services.ticketing.listIdentities()).find(i => i.role === "ORGANIZER_ADMIN")!;
    const session = await services.auth.mintSession(organizer.id);
    const telRes = await app.request(`/api/events/${bananaEvent!.id}/telemetry`, {
      headers: { authorization: "Bearer " + session.sessionToken }
    });
    expect(telRes.status).toBe(200);
    const telJson = (await telRes.json()) as {
      metrics: { faceValueResalesCompleted: number; platformProfitCents: number };
    };
    expect(telJson.metrics.faceValueResalesCompleted).toBe(1);
    expect(telJson.metrics.platformProfitCents).toBe(0);
  });
});
