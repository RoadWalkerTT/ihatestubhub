import { Hono } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";
import { POLICY_PRESETS, PolicyConfigSchema } from "@ihatestubhub/core";
import type { AppDb } from "./db/client.js";
import type { ExternalIssuerAdapter } from "./adapters/external-issuer.js";
import type { IdentityVerificationAdapter } from "./adapters/identity.js";
import type { PaymentAdapter } from "./adapters/payment.js";
import { AnalyticsService } from "./services/analytics.service.js";
import { ExchangeService } from "./services/exchange.service.js";
import { GateService } from "./services/gate.service.js";
import { TicketingService } from "./services/ticketing.service.js";

export interface AppDependencies {
  db: AppDb;
  paymentAdapter: PaymentAdapter;
  identityAdapter: IdentityVerificationAdapter;
  externalIssuerAdapter?: ExternalIssuerAdapter;
}

export function createApp(deps: AppDependencies) {
  const ticketing = new TicketingService(deps.db, deps.paymentAdapter, deps.identityAdapter);
  const exchange = new ExchangeService(deps.db, deps.paymentAdapter, deps.externalIssuerAdapter);
  const gate = new GateService(deps.db);
  const analytics = new AnalyticsService(deps.db);

  const app = new Hono();
  app.use("*", cors());

  app.onError((err, c) => {
    const message = err instanceof Error ? err.message : "Unexpected server error";
    return c.json({ error: message }, 400);
  });

  app.get("/health", (c) =>
    c.json({
      status: "ok",
      service: "ihatestubhub-api",
      paymentProvider: deps.paymentAdapter.providerName,
      presets: Object.keys(POLICY_PRESETS)
    })
  );

  // --- Identities ---
  app.get("/api/identities", async (c) => c.json({ identities: await ticketing.listIdentities() }));

  app.post("/api/identities", async (c) => {
    const body = z
      .object({
        email: z.string().email(),
        displayName: z.string().min(1),
        phoneNumber: z.string().min(8),
        govIdToken: z.string().optional(),
        passkeyRegistered: z.boolean().optional()
      })
      .parse(await c.req.json());

    const identity = await ticketing.registerIdentity(body);
    return c.json({ identity }, 201);
  });

  // --- Events & Lottery ---
  app.get("/api/events", async (c) => c.json({ events: await ticketing.listEvents() }));

  app.post("/api/events", async (c) => {
    const body = z
      .object({
        slug: z.string().min(2),
        name: z.string().min(2),
        venueName: z.string().min(2),
        city: z.string().min(2),
        startsAt: z.string().datetime(),
        currency: z.string().default("USD"),
        policyConfig: PolicyConfigSchema.partial(),
        externalIssuerWebhookUrl: z.string().url().optional(),
        tiers: z
          .array(
            z.object({
              name: z.string().min(1),
              faceValueCents: z.number().int().nonnegative(),
              totalCapacity: z.number().int().positive()
            })
          )
          .min(1)
      })
      .parse(await c.req.json());

    const result = await ticketing.createEvent({
      ...body,
      startsAt: new Date(body.startsAt)
    });
    return c.json(result, 201);
  });

  app.get("/api/events/:eventId/lottery", async (c) => {
    const entries = await ticketing.listLotteryEntries(c.req.param("eventId"));
    return c.json({ entries });
  });

  app.post("/api/events/:eventId/lottery/entries", async (c) => {
    const body = z
      .object({
        tierId: z.string(),
        identityId: z.string(),
        requestedQuantity: z.number().int().min(1)
      })
      .parse(await c.req.json());

    const entry = await ticketing.enterLottery({
      eventId: c.req.param("eventId"),
      ...body
    });
    return c.json({ entry }, 201);
  });

  app.post("/api/events/:eventId/lottery/draw", async (c) => {
    const body = z
      .object({ publicBeacon: z.string().min(3) })
      .parse(await c.req.json());
    const result = await ticketing.runLotteryDraw({
      eventId: c.req.param("eventId"),
      publicBeacon: body.publicBeacon
    });
    return c.json(result);
  });

  app.post("/api/lottery/:entryId/claim", async (c) => {
    const result = await ticketing.claimLotteryWin({
      lotteryEntryId: c.req.param("entryId")
    });
    return c.json(result, 201);
  });

  // --- Tickets ---
  app.get("/api/tickets", async (c) => {
    const eventId = c.req.query("eventId");
    const ownerIdentityId = c.req.query("ownerIdentityId");
    const list = await ticketing.listTickets({ eventId, ownerIdentityId });
    return c.json({ tickets: list });
  });

  // --- Face-Value Exchange Pool & Anonymous Waitlist ---
  app.get("/api/events/:eventId/exchange", async (c) => {
    const state = await exchange.listPoolState(c.req.param("eventId"));
    return c.json(state);
  });

  app.post("/api/exchange/listings", async (c) => {
    const body = z
      .object({
        ticketId: z.string(),
        sellerIdentityId: z.string(),
        requestedPriceCents: z.number().int().positive().optional()
      })
      .parse(await c.req.json());

    const result = await exchange.listTicketInPool(body);
    return c.json(result, 201);
  });

  app.post("/api/exchange/listings/:listingId/withdraw", async (c) => {
    const body = z.object({ sellerIdentityId: z.string() }).parse(await c.req.json());
    const result = await exchange.withdrawListing({
      listingId: c.req.param("listingId"),
      sellerIdentityId: body.sellerIdentityId
    });
    return c.json(result);
  });

  app.post("/api/events/:eventId/waitlist", async (c) => {
    const body = z
      .object({
        tierId: z.string(),
        identityId: z.string(),
        requestedQuantity: z.number().int().min(1).default(1),
        autoBuy: z.boolean().default(true)
      })
      .parse(await c.req.json());

    const result = await exchange.joinWaitlist({
      eventId: c.req.param("eventId"),
      ...body
    });
    return c.json(result, 201);
  });

  app.post("/api/waitlist/:entryId/claim", async (c) => {
    const body = z.object({ buyerIdentityId: z.string() }).parse(await c.req.json());
    const outcome = await exchange.claimManualWaitlistOffer({
      waitlistEntryId: c.req.param("entryId"),
      buyerIdentityId: body.buyerIdentityId
    });
    return c.json({ outcome });
  });

  // --- Controlled Direct Transfers (US 6-State Compliance) ---
  app.post("/api/transfers", async (c) => {
    const body = z
      .object({
        ticketId: z.string(),
        fromIdentityId: z.string(),
        toEmail: z.string().email()
      })
      .parse(await c.req.json());
    const transfer = await exchange.initiateControlledTransfer(body);
    return c.json({ transfer }, 201);
  });

  app.post("/api/transfers/:transferId/accept", async (c) => {
    const body = z.object({ recipientIdentityId: z.string() }).parse(await c.req.json());
    const result = await exchange.acceptControlledTransfer({
      transferId: c.req.param("transferId"),
      recipientIdentityId: body.recipientIdentityId
    });
    return c.json(result);
  });

  // --- Open FairPass Credentials & Offline Gate Scanner ---
  app.post("/api/tickets/:ticketId/fairpass", async (c) => {
    const body = z
      .object({
        ownerIdentityId: z.string(),
        bypassDelayForDemo: z.boolean().optional()
      })
      .parse(await c.req.json());

    const pass = await gate.issueLiveFairPass({
      ticketId: c.req.param("ticketId"),
      ownerIdentityId: body.ownerIdentityId,
      bypassDelayForDemo: body.bypassDelayForDemo
    });
    return c.json(pass);
  });

  app.get("/api/events/:eventId/gate/bundle", async (c) => {
    const bundle = await gate.getOfflineGateBundle(c.req.param("eventId"));
    return c.json(bundle);
  });

  app.post("/api/events/:eventId/gate/checkin", async (c) => {
    const body = z
      .object({
        token: z.string().min(10),
        gateId: z.string().min(1).default("GATE-NORTH-01")
      })
      .parse(await c.req.json());

    const result = await gate.checkInAtGate({
      eventId: c.req.param("eventId"),
      token: body.token,
      gateId: body.gateId
    });
    return c.json(result, result.admitted ? 200 : 409);
  });

  // --- Organizer Anti-Scalping Telemetry & Audit Trail ---
  app.get("/api/events/:eventId/telemetry", async (c) => {
    const telemetry = await analytics.getEventTelemetry(c.req.param("eventId"));
    return c.json(telemetry);
  });

  return { app, services: { ticketing, exchange, gate, analytics } };
}
