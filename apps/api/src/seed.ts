import { POLICY_PRESETS } from "@ihatestubhub/core";
import type { ExchangeService } from "./services/exchange.service.js";
import type { TicketingService } from "./services/ticketing.service.js";

/**
 * Seeds three realistic real-world scenarios plus role-separated accounts:
 * - ORGANIZER_ADMIN (runs draws, creates events, executes settlement/expiry jobs)
 * - GATE_STAFF (operates venue offline/online FairPass gate scanners)
 * - 4 Verified Fans (Alice, Bob, Carol, Dave)
 */
export async function seedDemoData(services: {
  ticketing: TicketingService;
  exchange: ExchangeService;
}) {
  const existing = await services.ticketing.listEvents();
  if (existing.length > 0) return;

  await services.ticketing.registerIdentity({
    email: "organizer@bananas.example",
    displayName: "Jesse Cole Ops (Organizer Admin)",
    phoneNumber: "+14158820001",
    govIdToken: "US-ADMIN-001",
    passkeyRegistered: true,
    role: "ORGANIZER_ADMIN"
  });

  await services.ticketing.registerIdentity({
    email: "gate@grayson.example",
    displayName: "Grayson Turnstile A1 (Gate Staff)",
    phoneNumber: "+14158820002",
    govIdToken: "US-GATE-001",
    passkeyRegistered: true,
    role: "GATE_STAFF"
  });

  const alice = await services.ticketing.registerIdentity({
    email: "alice.chen@fans.example",
    displayName: "Alice Chen (Verified Fan)",
    phoneNumber: "+14158821001",
    govIdToken: "TW-A123456789",
    passkeyRegistered: true,
    role: "FAN"
  });

  const bob = await services.ticketing.registerIdentity({
    email: "bob.lin@fans.example",
    displayName: "Bob Lin (Season Family)",
    phoneNumber: "+14158821002",
    govIdToken: "TW-B223456789",
    passkeyRegistered: true,
    role: "FAN"
  });

  const carol = await services.ticketing.registerIdentity({
    email: "carol.wu@fans.example",
    displayName: "Carol Wu (Waitlist Fan)",
    phoneNumber: "+14158821003",
    govIdToken: "TW-C323456789",
    passkeyRegistered: true,
    role: "FAN"
  });

  const dave = await services.ticketing.registerIdentity({
    email: "dave.huang@fans.example",
    displayName: "Dave Huang (Verified Fan)",
    phoneNumber: "+14158821004",
    passkeyRegistered: false,
    role: "FAN"
  });

  const now = new Date();
  const inThreeDays = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000);
  const inFiveDays = new Date(now.getTime() + 5 * 24 * 60 * 60 * 1000);
  const inSevenDays = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

  // Event 1: Banana Ball Strict Closed-Loop ($45 face value, $0 fees, organizer absorbs gateway costs)
  const banana = await services.ticketing.createEvent({
    slug: "banana-ball-savannah-2026",
    name: "Savannah Banana Ball Exhibition",
    venueName: "Grayson Stadium",
    city: "Savannah, GA",
    startsAt: inThreeDays,
    currency: "USD",
    policyConfig: POLICY_PRESETS.STRICT_FACE_VALUE,
    tiers: [
      { name: "Lower Bowl Club", faceValueCents: 4500, totalCapacity: 4 },
      { name: "Outfield Lawn", faceValueCents: 3500, totalCapacity: 6 }
    ]
  });

  const lowerBowl = banana.tiers[0]!;

  for (const fan of [alice, bob, carol, dave]) {
    await services.ticketing.enterLottery({
      eventId: banana.event.id,
      tierId: lowerBowl.id,
      identityId: fan.id,
      requestedQuantity: 2
    });
  }

  await services.ticketing.runLotteryDraw({
    eventId: banana.event.id,
    publicBeacon: "drand-savannah-2026-round-8812"
  });

  const entriesAfterDraw = await services.ticketing.listLotteryEntries(banana.event.id);
  const claimedTicketIds: Array<{ ticketId: string; ownerId: string }> = [];
  for (const ent of entriesAfterDraw) {
    if (ent.status === "WON") {
      const claim = await services.ticketing.claimLotteryWin({ lotteryEntryId: ent.id });
      for (const t of claim.tickets) {
        claimedTicketIds.push({ ticketId: t.id, ownerId: t.ownerIdentityId });
      }
    }
  }

  // Upgrade the #1 FIFO waitlisted fan to Auto-Buy and have a winner return 1 ticket -> instant Refund-and-Reissue!
  const poolState = await services.exchange.listPoolState(banana.event.id);
  const firstInWaitlist = poolState.waitlist[0];
  if (firstInWaitlist && claimedTicketIds[0]) {
    await services.exchange.joinWaitlist({
      eventId: banana.event.id,
      tierId: lowerBowl.id,
      identityId: firstInWaitlist.identityId,
      requestedQuantity: 1,
      autoBuy: true
    });
    await services.exchange.listTicketInPool({
      ticketId: claimedTicketIds[0].ticketId,
      sellerIdentityId: claimedTicketIds[0].ownerId
    });
  }

  // Event 2: Taipei Dome Live Concert (TW Real-Name Strict, Open Lottery ready for interactive demo)
  await services.ticketing.createEvent({
    slug: "taipei-dome-fair-concert-2026",
    name: "Taipei Dome Indie Festival (實名制原價專場)",
    venueName: "Taipei Dome 臺北大巨蛋",
    city: "Taipei, TW",
    startsAt: inFiveDays,
    currency: "USD",
    policyConfig: POLICY_PRESETS.TW_REAL_NAME_STRICT,
    tiers: [
      { name: "VIP Floor Standing", faceValueCents: 12000, totalCapacity: 4 },
      { name: "Level 2 Reserved", faceValueCents: 6800, totalCapacity: 10 }
    ]
  });

  // Event 3: New York Compliant Show (US-NY Mandatory Transfer Allowed + Official Zero-Fee Pool)
  const nyc = await services.ticketing.createEvent({
    slug: "nyc-fair-arena-2026",
    name: "Brooklyn Fair-Value Arena Showcase",
    venueName: "Barclays Center",
    city: "New York, NY",
    startsAt: inSevenDays,
    currency: "USD",
    policyConfig: POLICY_PRESETS.US_TRANSFER_COMPLIANT,
    tiers: [{ name: "General Admission", faceValueCents: 6000, totalCapacity: 8 }]
  });

  // Issue 2 primary tickets to Alice on NY event so users can test US-NY controlled matching-email transfer immediately
  await services.ticketing.issuePrimaryOrder({
    eventId: nyc.event.id,
    tierId: nyc.tiers[0]!.id,
    identityId: alice.id,
    quantity: 2
  });
}
