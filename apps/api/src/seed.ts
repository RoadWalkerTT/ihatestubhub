import { randomUUID } from "node:crypto";
import { POLICY_PRESETS } from "@ihatestubhub/core";
import { isSandboxDatabase, type AppDb } from "./db/client.js";
import { events, identities, staffAssignments, ticketAuditEvents } from "./db/schema.js";
import { ExchangeService } from "./services/exchange.service.js";
import { TicketingService } from "./services/ticketing.service.js";
import type { IdentityVerificationAdapter } from "./adapters/identity.js";
import { MockPaymentAdapter } from "./adapters/payment.js";

export const DEMO_PERSONAS = {
  organizer: "organizer@bananas.example",
  gate: "gate@grayson.example",
  alice: "alice.chen@fans.example",
  bob: "bob.lin@fans.example",
  carol: "carol.wu@fans.example",
  dave: "dave.huang@fans.example"
};

// Keep the deletion and every seed write on the same transaction, including nested
// exchange reservations. A failed seed must leave the previous demo usable.
export async function resetDemoSandbox(
  db: AppDb,
  payment: MockPaymentAdapter,
  identity: IdentityVerificationAdapter
) {
  if (!isSandboxDatabase(db) || !(payment instanceof MockPaymentAdapter)) {
    throw new Error("Reset requires disposable sandbox storage and mock payments.");
  }
  await db.transaction(async (tx) => {
    await tx.delete(ticketAuditEvents);
    await tx.delete(events);
    await tx.delete(identities);
    await seedDemoData({
      db: tx,
      ticketing: new TicketingService(tx, payment, identity),
      exchange: new ExchangeService(tx, payment)
    });
  });
}

/**
 * Seeds 6 global multi-country compliance & currency scenarios plus role-separated accounts:
 * 1. US-GA (USD): Savannah Banana Ball Exhibition (Strict Zero-Fee Closed-Loop + FTC All-In Pricing)
 * 2. US-NY (USD): Brooklyn Fair-Value Arena Showcase (US 6-State Mandatory Transfer Compliance)
 * 3. EU-FR (EUR): Paris Accor Arena Electronic Night (French Penal Code Art. 313-6-2 + PSD2 SCA + GDPR)
 * 4. UK    (GBP): London O2 Brixton Fair Gig (UK Face-Value Cap + CMA Compliance + UK GDPR)
 * 5. TW    (TWD): Taipei Dome Indie Festival (0-Decimal TWD + Cultural Creative Act §10-1 KYC)
 * 6. JP    (JPY): Tokyo Budokan Live (0-Decimal JPY + Japan Ticket Resale Prohibition Act Notice)
 */
export async function seedDemoData(services: {
  db: AppDb;
  ticketing: TicketingService;
  exchange: ExchangeService;
}) {
  const existing = await services.ticketing.listEvents();
  if (existing.length > 0) return;

  await services.ticketing.registerIdentity({
    email: DEMO_PERSONAS.organizer,
    displayName: "Jesse Cole Ops (Organizer Admin)",
    phoneNumber: "+14158820001",
    govIdToken: "US-ADMIN-001",
    passkeyRegistered: true,
    role: "ORGANIZER_ADMIN"
  });

  const gate = await services.ticketing.registerIdentity({
    email: DEMO_PERSONAS.gate,
    displayName: "Turnstile Gate Staff (Global Ops)",
    phoneNumber: "+14158820002",
    govIdToken: "US-GATE-001",
    passkeyRegistered: true,
    role: "GATE_STAFF"
  });

  const alice = await services.ticketing.registerIdentity({
    email: DEMO_PERSONAS.alice,
    displayName: "Alice Chen (Verified Fan)",
    phoneNumber: "+14158821001",
    govIdToken: "DEMO-ID-001",
    passkeyRegistered: true,
    role: "FAN"
  });

  const bob = await services.ticketing.registerIdentity({
    email: DEMO_PERSONAS.bob,
    displayName: "Bob Lin (Season Family)",
    phoneNumber: "+33612345678",
    govIdToken: "EU-FR-998811",
    passkeyRegistered: true,
    role: "FAN"
  });

  const carol = await services.ticketing.registerIdentity({
    email: DEMO_PERSONAS.carol,
    displayName: "Carol Wu (Waitlist Fan)",
    phoneNumber: "+447700900123",
    govIdToken: "UK-GB-445566",
    passkeyRegistered: true,
    role: "FAN"
  });

  const dave = await services.ticketing.registerIdentity({
    email: DEMO_PERSONAS.dave,
    displayName: "Dave Huang (Verified Fan)",
    phoneNumber: "+819012345678",
    passkeyRegistered: false,
    role: "FAN"
  });

  const now = new Date();
  const inDays = (d: number) => new Date(now.getTime() + d * 24 * 60 * 60 * 1000);

  // 1. US-GA (USD): Savannah Banana Ball Exhibition
  const banana = await services.ticketing.createEvent({
    slug: "banana-ball-savannah-2026",
    name: "Savannah Banana Ball Exhibition",
    venueName: "Grayson Stadium",
    city: "Savannah, GA (USA)",
    startsAt: inDays(3),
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
      const claim = await services.ticketing.claimLotteryWin({ lotteryEntryId: ent.id, identityId: ent.identityId });
      for (const t of claim.tickets) {
        claimedTicketIds.push({ ticketId: t.id, ownerId: t.ownerIdentityId });
      }
    }
  }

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

  // Ensure default demo persona (Alice) always holds an active Savannah ticket + Bob waits on Outfield Lawn
  const bananaTickets = await services.ticketing.listTickets({ eventId: banana.event.id });
  const aliceHasBananaActive = bananaTickets.some(
    (t) => t.ownerIdentityId === alice.id && t.status === "ACTIVE"
  );
  if (!aliceHasBananaActive && banana.tiers[1]) {
    await services.ticketing.issuePrimaryOrder({
      eventId: banana.event.id,
      tierId: banana.tiers[1].id,
      identityId: alice.id,
      quantity: 1
    });
    await services.exchange.joinWaitlist({
      eventId: banana.event.id,
      tierId: banana.tiers[1].id,
      identityId: bob.id,
      requestedQuantity: 1,
      autoBuy: true
    });
  }

  // 2. US-NY (USD): Brooklyn Fair-Value Arena Showcase (US 6-State Transfer Compliance)
  const nyc = await services.ticketing.createEvent({
    slug: "nyc-fair-arena-2026",
    name: "Brooklyn Fair-Value Arena Showcase",
    venueName: "Barclays Center",
    city: "New York, NY (USA)",
    startsAt: inDays(4),
    currency: "USD",
    policyConfig: POLICY_PRESETS.US_TRANSFER_COMPLIANT,
    tiers: [{ name: "General Admission", faceValueCents: 6000, totalCapacity: 8 }]
  });
  await services.ticketing.issuePrimaryOrder({
    eventId: nyc.event.id,
    tierId: nyc.tiers[0]!.id,
    identityId: alice.id,
    quantity: 2
  });
  await services.exchange.joinWaitlist({
    eventId: nyc.event.id,
    tierId: nyc.tiers[0]!.id,
    identityId: carol.id,
    requestedQuantity: 1,
    autoBuy: true
  });

  // 3. EU-FR (EUR): Paris Accor Arena Electronic Night (France Penal Code Art. 313-6-2 + PSD2 + GDPR)
  const paris = await services.ticketing.createEvent({
    slug: "paris-accor-fair-night-2026",
    name: "Paris Electronic Fair-Value Night",
    venueName: "Accor Arena",
    city: "Paris (France / EU)",
    startsAt: inDays(5),
    currency: "EUR",
    policyConfig: POLICY_PRESETS.EU_FRANCE_STRICT,
    tiers: [
      { name: "Fosse Or / Floor", faceValueCents: 5500, totalCapacity: 6 },
      { name: "Balcon Cat. 1", faceValueCents: 8500, totalCapacity: 8 }
    ]
  });
  const parisPrimary = await services.ticketing.issuePrimaryOrder({
    eventId: paris.event.id,
    tierId: paris.tiers[0]!.id,
    identityId: bob.id,
    quantity: 2
  });
  await services.exchange.joinWaitlist({
    eventId: paris.event.id,
    tierId: paris.tiers[0]!.id,
    identityId: carol.id,
    requestedQuantity: 1,
    autoBuy: true
  });
  await services.exchange.listTicketInPool({
    ticketId: parisPrimary.tickets[0]!.id,
    sellerIdentityId: bob.id
  });
  await services.ticketing.issuePrimaryOrder({
    eventId: paris.event.id,
    tierId: paris.tiers[1]!.id,
    identityId: alice.id,
    quantity: 1
  });
  await services.exchange.joinWaitlist({
    eventId: paris.event.id,
    tierId: paris.tiers[1]!.id,
    identityId: dave.id,
    requestedQuantity: 1,
    autoBuy: true
  });

  // 4. UK (GBP): London O2 Brixton Fair Gig (UK Face-Value Cap + CMA + UK GDPR)
  const london = await services.ticketing.createEvent({
    slug: "london-brixton-fair-gig-2026",
    name: "London Brixton Fair-Value Live",
    venueName: "O2 Academy Brixton",
    city: "London (United Kingdom)",
    startsAt: inDays(6),
    currency: "GBP",
    policyConfig: POLICY_PRESETS.UK_FACE_VALUE_CAP,
    tiers: [
      { name: "Stalls Standing", faceValueCents: 4800, totalCapacity: 6 },
      { name: "Circle Seated", faceValueCents: 6200, totalCapacity: 8 }
    ]
  });
  await services.ticketing.issuePrimaryOrder({
    eventId: london.event.id,
    tierId: london.tiers[0]!.id,
    identityId: alice.id,
    quantity: 1
  });
  await services.exchange.joinWaitlist({
    eventId: london.event.id,
    tierId: london.tiers[0]!.id,
    identityId: carol.id,
    requestedQuantity: 1,
    autoBuy: true
  });

  // 5. TW (TWD 0-decimal): Taipei Dome Indie Festival (文創法 §10-1 實名制)
  const taipei = await services.ticketing.createEvent({
    slug: "taipei-dome-fair-concert-2026",
    name: "Taipei Dome Indie Festival (實名制原價專場)",
    venueName: "Taipei Dome 臺北大巨蛋",
    city: "Taipei (Taiwan)",
    startsAt: inDays(7),
    currency: "TWD",
    policyConfig: POLICY_PRESETS.TW_REAL_NAME_STRICT,
    tiers: [
      { name: "搖滾特區 VIP", faceValueCents: 4200, totalCapacity: 4 },
      { name: "看台對號席", faceValueCents: 2800, totalCapacity: 10 }
    ]
  });
  await services.ticketing.issuePrimaryOrder({
    eventId: taipei.event.id,
    tierId: taipei.tiers[0]!.id,
    identityId: alice.id,
    quantity: 1
  });
  await services.exchange.joinWaitlist({
    eventId: taipei.event.id,
    tierId: taipei.tiers[0]!.id,
    identityId: bob.id,
    requestedQuantity: 1,
    autoBuy: true
  });

  // 6. JP (JPY 0-decimal): Tokyo Budokan Live (チケット不正転売禁止法)
  const tokyo = await services.ticketing.createEvent({
    slug: "tokyo-budokan-fair-live-2026",
    name: "Tokyo Budokan Fair-Value Concert (日本武道館)",
    venueName: "Nippon Budokan",
    city: "Tokyo (Japan)",
    startsAt: inDays(8),
    currency: "JPY",
    policyConfig: POLICY_PRESETS.JP_ANTI_SCALP_ACT,
    tiers: [{ name: "アリーナ指定席", faceValueCents: 8800, totalCapacity: 6 }]
  });
  await services.ticketing.issuePrimaryOrder({
    eventId: tokyo.event.id,
    tierId: tokyo.tiers[0]!.id,
    identityId: alice.id,
    quantity: 1
  });
  await services.exchange.joinWaitlist({
    eventId: tokyo.event.id,
    tierId: tokyo.tiers[0]!.id,
    identityId: dave.id,
    requestedQuantity: 1,
    autoBuy: true
  });

  // The demo scanner uses the same grant checks as an invited operator.
  const acceptedAt = new Date();
  await services.db.insert(staffAssignments).values([banana, nyc, paris, london, taipei, tokyo].flatMap(({ event }) =>
    ["GATE-1", "EAST-02", "NORTH-03"].map(gateId => ({
      id: "staff_" + randomUUID(), identityId: gate.id, eventId: event.id, gateId, status: "ACTIVE",
      acceptedAt, expiresAt: new Date(acceptedAt.getTime() + 48 * 3600_000)
    }))
  ));
}
