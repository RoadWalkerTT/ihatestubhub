import { Hono, type Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { POLICY_PRESETS, PolicyConfigSchema, type SupportedCurrency } from "@ihatestubhub/core";
import { isSandboxDatabase, type AppDb } from "./db/client.js";
import type { DistributedLock, RateLimitMiddlewareProvider } from "./adapters/cache.js";
import type { ExternalIssuerAdapter } from "./adapters/external-issuer.js";
import type { IdentityVerificationAdapter } from "./adapters/identity.js";
import { ChargeDeclined, MockPaymentAdapter, PaymentUnconfirmed, type PaymentAdapter } from "./adapters/payment.js";
import { InMemoryRateLimiter } from "./middleware/rate-limit.js";
import { OPENAPI_SPEC } from "./openapi.js";
import { AnalyticsService } from "./services/analytics.service.js";
import { AuthService, type UserRole } from "./services/auth.service.js";
import { ExchangeService } from "./services/exchange.service.js";
import type { MailDelivery } from "./adapters/mail.js";
import {
  gateLabel, InvitationUnavailable, MailUnavailable, StaffAccessDenied, staffEmail, StaffService
} from "./services/staff.service.js";
import { GateService } from "./services/gate.service.js";
import { PrivacyService } from "./services/privacy.service.js";
import { FreeEventConflict, TicketingService } from "./services/ticketing.service.js";
import { bodyLimit } from "hono/body-limit";
import { CheckoutConflict, CheckoutService } from "./services/checkout.service.js";
import type { HostedProvider } from "./adapters/hosted.js";
import { RetryWebhook, WebhookService } from "./services/webhook.service.js";
import {
  listingView, readEntries, readExchange, readOwnedTickets, readTransfers, readWallet, waitlistView
} from "./services/wallet.js";
import { DEMO_PERSONAS, resetDemoSandbox } from "./seed.js";

export interface AppDependencies {
  db: AppDb;
  defaultCurrency?: SupportedCurrency;
  paymentAdapter: PaymentAdapter;
  identityAdapter: IdentityVerificationAdapter;
  externalIssuerAdapter?: ExternalIssuerAdapter;
  distributedLock?: DistributedLock;
  rateLimiter?: RateLimitMiddlewareProvider;
  dbDriver?: "postgres" | "pglite";
  pingCoordinator?: () => Promise<void>;
  coordinatorDriver?: "redis" | "memory";
  webhookSecret?: string;
  hostedProvider?: HostedProvider;
  demoSandboxMode?: boolean;
  localDemoSignIn?: boolean;
  mail?: MailDelivery;
}

class HttpError extends Error {
  constructor(
    public readonly statusCode: 400 | 401 | 403 | 404 | 409 | 429,
    message: string
  ) {
    super(message);
  }
}

const eventLabel = z.string().trim().min(1).max(100).regex(/^[^\x00-\x1f\x7f]+$/);
const venueZone = z.string().max(80).regex(/^(?:UTC|[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+)$/).refine(zone => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
});
const guidedDraft = z.object({
  priceCents: z.number().int().min(100).max(9_999_999).optional(),
  requestId: z.string().uuid().optional(),
  name: eventLabel, city: eventLabel, venueName: eventLabel, venueTimeZone: venueZone,
  startsAt: z.string().max(40).datetime().transform(value => new Date(value)),
  allocationMode: z.enum(["DIRECT", "LOTTERY"]), capacity: z.number().int().min(1).max(10000)
}).strict();

export function createApp(deps: AppDependencies) {
  const demoSandboxMode = deps.demoSandboxMode === true;
  const disposableDemo = isSandboxDatabase(deps.db) && deps.paymentAdapter instanceof MockPaymentAdapter;
  if (demoSandboxMode && !disposableDemo) {
    throw new Error("Sandbox mode requires isolated sandbox storage and mock payments.");
  }
  const production = process.env.NODE_ENV === "production";
  // The zero-config local dev server can use seed personas without enabling reset.
  const demoSignIn = demoSandboxMode || (deps.localDemoSignIn === true && !production && disposableDemo);
  const paymentAdapter = production && !demoSandboxMode && deps.paymentAdapter instanceof MockPaymentAdapter
    ? new MockPaymentAdapter({ disabled: true }) : deps.paymentAdapter;
  const ticketing = new TicketingService(deps.db, paymentAdapter, deps.identityAdapter);
  const exchange = new ExchangeService(
    deps.db,
    paymentAdapter,
    deps.externalIssuerAdapter,
    deps.distributedLock
  );
  const gate = new GateService(deps.db);
  const privacy = new PrivacyService(deps.db);
  const analytics = new AnalyticsService(deps.db);
  const mail = isSandboxDatabase(deps.db) ? undefined : deps.mail;
  const auth = new AuthService(deps.db, { allowSandboxOtpPreview: demoSignIn, mail });
  const staffAccess = new StaffService(deps.db, mail, demoSignIn);
  const checkout = new CheckoutService(deps.db, deps.hostedProvider);
  const defaultCurrency = deps.defaultCurrency ?? "USD";
  const webhooks = new WebhookService(deps.db, deps.webhookSecret,
    paymentAdapter instanceof MockPaymentAdapter && (!production || demoSandboxMode) ? "mock-psp" : "stripe", deps.hostedProvider ? checkout : undefined);
  const rateLimiter = deps.rateLimiter ?? new InMemoryRateLimiter();

  const app = new Hono();
  // Browser traffic uses the same-origin web proxy. Never reflect arbitrary credentialed origins.
  app.use("/api/*", async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    const origin = c.req.header("origin");
    const site = c.req.header("sec-fetch-site");
    if ((origin !== undefined && origin !== new URL(c.req.url).origin) ||
        site === "cross-site" || site === "same-site") {
      throw new HttpError(403, "Cross-origin requests are not allowed.");
    }
    await next();
  });

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message }, err.statusCode);
    if (err instanceof CheckoutConflict) return c.json({ error: "Checkout unavailable. Refresh payment status." }, 409);
    if (err instanceof RetryWebhook) return c.json({ error: "Payment reconciliation pending." }, 503);
    if (err instanceof FreeEventConflict) return c.json({ error: "This event action is no longer available." }, 409);
    if (err instanceof StaffAccessDenied) return c.json({ error: "This event or gate is not assigned." }, 403);
    if (err instanceof InvitationUnavailable) return c.json({ error: "The staff invitation is unavailable." }, 409);
    if (err instanceof MailUnavailable) return c.json({ error: "Email delivery is unavailable." }, 503);
    if (err instanceof PaymentUnconfirmed) {
      return c.json({ error: "Payment not confirmed. Check payment status before retrying." }, 409);
    }
    if (err instanceof ChargeDeclined) return c.json({ error: "Payment declined or unavailable." }, 400);
    if (err.message.startsWith("Delayed reveal lock active:")) {
      return c.json({ error: "Delayed reveal lock active. Check the event's reveal window." }, 400);
    }
    if (err.message.startsWith("GDPR erasure deferred:")) {
      return c.json({ error: "Erasure deferred until outstanding tickets, winning entries or offers are settled." }, 400);
    }
    // Driver exceptions may contain SQL parameters, personal data or provider credentials.
    return c.json({ error: "Request could not be completed." }, 400);
  });

  async function currentSession(c: Context) {
    const cookie = getCookie(c, "fth_session");
    const authorization = c.req.header("authorization");
    const bearer = authorization?.match(/^Bearer (\S+)$/i)?.[1];
    if (authorization !== undefined && (!bearer || (cookie && bearer !== cookie))) {
      throw new HttpError(401, "Invalid or conflicting session credentials.");
    }
    const token = bearer ?? cookie;
    const session = token ? await auth.resolveSession(token) : null;
    // An old browser tab may now send a different account's shared HttpOnly cookie.
    // The header can reject that session, never select or authorize another identity.
    const expected = c.req.header("x-expected-identity-id");
    if (expected !== undefined && expected !== session?.identity.id) {
      throw new HttpError(401, "Session changed. Sign in again.");
    }
    return session ? { identity: session.identity, token } : null;
  }

  async function requireAuth(c: Context) {
    const session = await currentSession(c);
    if (!session) throw new HttpError(401, "A valid session is required.");
    return session.identity;
  }

  async function requireRole(c: Context, allowed: readonly UserRole[]) {
    const identity = await requireAuth(c);
    if (!allowed.includes(identity.role as UserRole)) {
      throw new HttpError(
        403,
        `Forbidden: requires role ${allowed.join(" or ")}, current role is ${identity.role}.`
      );
    }
    return identity;
  }

  // Sliding-window anti-abuse rate limits
  // Sign-out must remain available even after repeated sign-in attempts.
  for (const path of ["/api/auth/otp/*", "/api/auth/passkey/*"]) {
    app.use(path, rateLimiter.middleware({ keyPrefix: "auth", windowMs: 60_000, maxRequests: 60 }));
  }
  app.use(
    "/api/exchange/*",
    rateLimiter.middleware({ keyPrefix: "exchange", windowMs: 60_000, maxRequests: 60 })
  );

  app.get("/health", (c) =>
    c.json({
      status: "ok",
      service: "ihatestubhub-api",
      version: OPENAPI_SPEC.info.version,
      authMode: "session-otp-passkey",
      defaultCurrency, hostedCheckout: checkout.enabled(defaultCurrency),
      emailSignInEnabled: !!mail,
      dbDriver: deps.dbDriver ?? "pglite",
      coordinator: deps.coordinatorDriver ?? "memory",
      paymentProvider: deps.paymentAdapter.providerName,
      demoSandboxMode,
      presets: Object.keys(POLICY_PRESETS)
    })
  );

  app.get("/ready", async (c) => {
    c.header("Cache-Control", "no-store");
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.all([deps.db.execute(sql`SELECT 1`), deps.pingCoordinator?.()]),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error("Readiness timeout")), 2000);
        })
      ]);
      return c.json({ status: "ready" });
    } catch {
      return c.json({ status: "unavailable" }, 503);
    } finally {
      clearTimeout(timeout);
    }
  });

  app.get("/openapi.json", (c) => c.json(OPENAPI_SPEC));

  // --- Interactive Public Sandbox Reset (ONLY enabled when DEMO_SANDBOX_MODE=true) ---
  app.use(
    "/api/demo/*",
    rateLimiter.middleware({ keyPrefix: "demo", windowMs: 60_000, maxRequests: 12 })
  );
  app.post("/api/demo/reset", async (c) => {
    if (!demoSandboxMode || !(deps.paymentAdapter instanceof MockPaymentAdapter)) {
      throw new HttpError(404, "Demo sandbox reset is disabled outside DEMO_SANDBOX_MODE.");
    }
    await resetDemoSandbox(deps.db, deps.paymentAdapter, deps.identityAdapter);
    deleteCookie(c, "fth_session", { path: "/" });
    const seededEvents = await ticketing.listEvents();
    return c.json({
      reset: true,
      eventsCount: seededEvents.length,
      message: "Sandbox restored to clean 6-country seeded state."
    });
  });

  function sanitizeIdentity(i: {
    id: string;
    email: string;
    displayName: string;
    role: string;
    verificationLevel: string;
    passkeyRegistered: boolean;
    storeCreditCents: number;
    riskScore: number;
  }) {
    return {
      id: i.id,
      email: i.email,
      displayName: i.displayName,
      role: i.role,
      verificationLevel: i.verificationLevel,
      passkeyRegistered: i.passkeyRegistered,
      storeCreditCents: i.storeCreditCents,
      riskScore: i.riskScore
    };
  }

  function setSessionCookie(c: Context, sessionToken: string) {
    setCookie(c, "fth_session", sessionToken, {
      httpOnly: true,
      secure: production,
      sameSite: "Lax",
      path: "/",
      maxAge: 7 * 24 * 60 * 60
    });
  }

  function signIn(c: Context, session: Awaited<ReturnType<AuthService["mintSession"]>>) {
    setSessionCookie(c, session.sessionToken);
    const cookieOnly = c.req.header("x-session-mode") === "cookie" || c.req.header("sec-fetch-site");
    return c.json({
      sessionToken: cookieOnly ? undefined : session.sessionToken,
      expiresAt: session.expiresAt,
      identity: sanitizeIdentity(session.identity)
    });
  }

  // --- Authentication (OTP & Passkey Sessions) ---
  app.post("/api/auth/otp/request", async (c) => {
    const body = z.object({ email: z.string().max(254).email() }).parse(await c.req.json());
    const challenge = await auth.requestOtp(body.email);
    return c.json(challenge, 201);
  });

  app.post("/api/auth/otp/verify", async (c) => {
    const body = z
      .object({ challengeId: z.string().max(64), code: z.string().regex(/^[0-9]{6}$/) })
      .parse(await c.req.json());
    const replaceToken = (await currentSession(c))?.token;
    return signIn(c, await auth.verifyOtp({ ...body, replaceToken }));
  });

  app.post("/api/auth/passkey/register", async (c) => {
    const identity = await requireAuth(c);
    const body = z.object({ publicKeyHex: z.string().length(64) }).parse(await c.req.json());
    const updated = await auth.registerPasskey({
      identityId: identity.id,
      publicKeyHex: body.publicKeyHex
    });
    return c.json({ identity: sanitizeIdentity(updated) });
  });

  app.post("/api/auth/passkey/challenge", async (c) => {
    const body = z.object({ email: z.string().max(254).email() }).parse(await c.req.json());
    const challenge = await auth.requestPasskeyChallenge(body.email);
    return c.json(challenge, 201);
  });

  app.post("/api/auth/passkey/verify", async (c) => {
    const body = z
      .object({ challengeId: z.string().max(64), signatureHex: z.string().regex(/^[0-9a-f]{128}$/i) })
      .parse(await c.req.json());
    const replaceToken = (await currentSession(c))?.token;
    return signIn(c, await auth.verifyPasskeyLogin({ ...body, replaceToken }));
  });

  app.get("/api/auth/session", async (c) => {
    const session = await currentSession(c);
    return c.json({ identity: session ? sanitizeIdentity(session.identity) : null });
  });

  app.get("/api/auth/me", async (c) => {
    const identity = await requireAuth(c);
    return c.json({ identity: sanitizeIdentity(identity) });
  });

  app.post("/api/auth/logout", async (c) => {
    const session = await currentSession(c);
    if (session?.token) await auth.revokeSession(session.token);
    deleteCookie(c, "fth_session", { path: "/" });
    return c.json({ loggedOut: true });
  });

  // --- Identities ---
  app.get("/api/identities", async (c) => {
    // This directory powers the local persona switcher. Never enumerate real accounts.
    if (!demoSignIn) return c.json({ identities: [] });
    const list = await ticketing.listIdentities();
    const personas = Object.values(DEMO_PERSONAS);
    return c.json({
      identities: list.filter(i => !i.isBanned && personas.includes(i.email))
        .map(({ id, email, displayName, role }) => ({ id, email, displayName, role }))
    });
  });

  app.post("/api/identities", async (c) => {
    const body = z
      .object({
        email: z.string().max(254).email(),
        displayName: z.string().trim().min(1).max(100),
        phoneNumber: z.string().min(8).max(32),
        govIdToken: z.string().max(256).optional()
      })
      .parse(await c.req.json());

    // Public self-registration ALWAYS creates role="FAN" (prevents privilege escalation)
    const identity = await ticketing.registerIdentity({ ...body, role: "FAN" });
    return c.json({ identity: sanitizeIdentity(identity) }, 201);
  });

  // --- Events & Lottery ---
  app.get("/api/events", async (c) => c.json({ events: await ticketing.listEvents() }));

  app.get("/api/organizer/events", async c => {
    await requireRole(c, ["ORGANIZER_ADMIN"]);
    return c.json({ events: await ticketing.listEvents("organizer") });
  });

  app.post("/api/organizer/events", async c => {
    const actor = await requireRole(c, ["ORGANIZER_ADMIN"]);
    const body = guidedDraft.parse(await c.req.json());
    if (body.priceCents && !checkout.enabled(defaultCurrency)) throw new CheckoutConflict();
    const event = await ticketing.createGuidedDraft({ ...body, actorId: actor.id, currency: deps.defaultCurrency });
    return c.json({ event }, 201);
  });

  app.post("/api/organizer/events/:eventId/publish", async c => {
    const actor = await requireRole(c, ["ORGANIZER_ADMIN"]);
    const event = await ticketing.publishGuidedEvent(c.req.param("eventId"), actor.id, checkout.enabled(defaultCurrency));
    return c.json({ event });
  });

  app.post("/api/events", async (c) => {
    await requireRole(c, ["ORGANIZER_ADMIN"]);
    const body = z
      .object({
        slug: z.string().min(2),
        name: z.string().min(2),
        venueName: z.string().min(2),
        city: z.string().min(2),
        startsAt: z.string().datetime(),
        currency: z.string().default(deps.defaultCurrency ?? "USD"),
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
      }).strict()
      .parse(await c.req.json());

    const result = await ticketing.createEvent({
      ...body,
      startsAt: new Date(body.startsAt)
    });
    return c.json(result, 201);
  });

  // A draft and a missing event look identical on every operational endpoint,
  // including invitations, telemetry and scanner bundles for administrators.
  app.use("/api/events/:eventId/*", async (c, next) => {
    if (!await ticketing.isPublished(c.req.param("eventId")!)) {
      await requireAuth(c);
      throw new HttpError(404, "Event unavailable.");
    }
    await next();
  });

  app.post("/api/events/:eventId/direct-claim", async c => {
    const actor = await requireRole(c, ["FAN"]);
    const { tierId } = z.object({ tierId: z.string().min(1).max(80) }).strict().parse(await c.req.json());
    const { tickets } = await ticketing.claimFreeDirect({
      eventId: c.req.param("eventId"), identityId: actor.id, tierId
    });
    return c.json({ tickets }, 201);
  });

  app.get("/api/events/:eventId/lottery", async (c) => {
    const actor = await requireAuth(c);
    const entries = await readEntries(deps.db, actor, c.req.param("eventId"));
    return c.json({ entries });
  });

  app.post("/api/events/:eventId/lottery/entries", async (c) => {
    const actor = await requireAuth(c);
    const body = z
      .object({
        tierId: z.string(),
        requestedQuantity: z.number().int().min(1)
      })
      .parse(await c.req.json());

    const entry = await ticketing.enterLottery({
      eventId: c.req.param("eventId"),
      tierId: body.tierId,
      identityId: actor.id,
      requestedQuantity: body.requestedQuantity
    });
    return c.json({ entry }, 201);
  });

  app.post("/api/events/:eventId/lottery/draw", async (c) => {
    const actor = await requireRole(c, ["ORGANIZER_ADMIN"]);
    const body = z.object({ publicBeacon: z.string().min(3).max(200) }).parse(await c.req.json());
    const result = await ticketing.runLotteryDraw({
      actorId: actor.id,
      eventId: c.req.param("eventId"),
      publicBeacon: body.publicBeacon
    });
    // Keep the entry order independently verifiable without revealing account IDs.
    return c.json({
      ...result,
      tierProofs: result.tierProofs.map(({ proof, ...tier }) => ({
        ...tier,
        proof: {
          ...proof,
          winners: proof.winners.map(({ entryId, allocatedQuantity, rank }) => ({ entryId, allocatedQuantity, rank })),
          waitlistOrder: proof.waitlistOrder.map(({ entryId, requestedQuantity }) => ({ entryId, requestedQuantity }))
        }
      }))
    });
  });

  app.post("/api/lottery/:entryId/claim", async (c) => {
    const actor = await requireAuth(c);
    const entryId = c.req.param("entryId");
    const result = await ticketing.claimLotteryWin({
      lotteryEntryId: entryId,
      identityId: actor.id
    });
    const { id, subtotalCents, serviceFeeCents, totalChargedCents, paidAt, status } = result.order;
    return c.json({
      order: { id, subtotalCents, serviceFeeCents, totalChargedCents, paidAt, status },
      tickets: result.tickets
    }, 201);
  });

  for (const path of ["/api/checkouts", "/api/checkouts/*", "/api/organizer/payments/*"]) {
    app.use(path, rateLimiter.middleware({ keyPrefix: "checkout", windowMs: 60_000, maxRequests: 90 }));
  }

  app.post("/api/checkouts", async c => {
    const actor = await requireRole(c, ["FAN"]);
    const selection = z.object({
      requestId: z.string().uuid(), eventId: z.string().min(1).max(80),
      tierId: z.string().min(1).max(80), lotteryEntryId: z.string().min(1).max(80).optional()
    }).strict().parse(await c.req.json());
    return c.json(await checkout.start(actor.id, selection));
  });
  app.get("/api/checkouts", async c => {
    const actor = await requireRole(c, ["FAN"]);
    return c.json({ checkouts: await checkout.list(actor.id) });
  });
  app.post("/api/checkouts/:id/sync", async c => {
    const actor = await requireRole(c, ["FAN"]);
    return c.json(await checkout.sync(c.req.param("id"), actor.id));
  });
  app.post("/api/checkouts/:id/cancel", async c => {
    const actor = await requireRole(c, ["FAN"]);
    return c.json(await checkout.cancel(c.req.param("id"), actor.id));
  });
  app.get("/api/organizer/payments", async c => {
    await requireRole(c, ["ORGANIZER_ADMIN"]);
    return c.json({ checkouts: await checkout.list() });
  });
  app.post("/api/organizer/payments/:id/sync", async c => {
    await requireRole(c, ["ORGANIZER_ADMIN"]);
    return c.json(await checkout.sync(c.req.param("id")));
  });
  app.post("/api/organizer/payments/:id/refund", async c => {
    const actor = await requireRole(c, ["ORGANIZER_ADMIN"]);
    return c.json(await checkout.refund(c.req.param("id"), actor.id));
  });

  app.get("/api/wallet", async (c) => {
    const actor = await requireAuth(c);
    return c.json(await readWallet(deps.db, actor));
  });

  // --- Tickets ---
  app.get("/api/tickets", async (c) => {
    const actor = await requireAuth(c);
    const ownerIdentityId = c.req.query("ownerIdentityId");
    if (ownerIdentityId !== undefined && ownerIdentityId !== actor.id) {
      throw new HttpError(403, "Tickets are only available for the signed-in account.");
    }
    const list = await readOwnedTickets(deps.db, actor, c.req.query("eventId"));
    return c.json({ tickets: list });
  });

  // --- Face-Value Exchange Pool & Anonymous Waitlist ---
  app.get("/api/events/:eventId/exchange", async (c) => {
    const actor = await requireAuth(c);
    const state = await readExchange(deps.db, actor, c.req.param("eventId"));
    return c.json(state);
  });

  app.post("/api/exchange/listings", async (c) => {
    const actor = await requireAuth(c);
    const body = z
      .object({
        ticketId: z.string(),
        requestedPriceCents: z.number().int().positive().optional()
      })
      .parse(await c.req.json());

    const result = await exchange.listTicketInPool({
      ticketId: body.ticketId,
      sellerIdentityId: actor.id,
      requestedPriceCents: body.requestedPriceCents
    });
    const { listing, matchOutcome } = result;
    return c.json({
      listing: listingView(listing),
      matchOutcome: matchOutcome.listingId === listing.id
        ? { matched: matchOutcome.matched, mode: matchOutcome.mode } : { matched: false }
    }, 201);
  });

  app.post("/api/exchange/listings/:listingId/withdraw", async (c) => {
    const actor = await requireAuth(c);
    const result = await exchange.withdrawListing({
      listingId: c.req.param("listingId"),
      sellerIdentityId: actor.id
    });
    return c.json(result);
  });

  app.post("/api/events/:eventId/waitlist", async (c) => {
    const actor = await requireAuth(c);
    const body = z
      .object({
        tierId: z.string(),
        requestedQuantity: z.literal(1).default(1),
        autoBuy: z.boolean().default(true)
      })
      .parse(await c.req.json());

    const result = await exchange.joinWaitlist({
      eventId: c.req.param("eventId"),
      tierId: body.tierId,
      identityId: actor.id,
      requestedQuantity: body.requestedQuantity,
      autoBuy: body.autoBuy
    });
    const { waitlistEntry, matchOutcome } = result;
    return c.json({
      waitlistEntry: waitlistView(waitlistEntry),
      matchOutcome: matchOutcome.waitlistEntryId === waitlistEntry.id
        ? { matched: matchOutcome.matched, mode: matchOutcome.mode } : { matched: false }
    }, 201);
  });

  app.post("/api/waitlist/:entryId/claim", async (c) => {
    const actor = await requireAuth(c);
    const outcome = await exchange.claimManualWaitlistOffer({
      waitlistEntryId: c.req.param("entryId"),
      buyerIdentityId: actor.id
    });
    const { matched, mode, newTicketId, buyerOrderId } = outcome;
    return c.json({ outcome: { matched, mode, newTicketId, buyerOrderId } });
  });

  // --- Controlled Direct Transfers (US 6-State Compliance) ---
  app.get("/api/events/:eventId/transfers", async (c) => {
    const actor = await requireAuth(c);
    const transfers = await readTransfers(deps.db, actor, c.req.param("eventId"));
    return c.json({ transfers });
  });

  app.post("/api/transfers", async (c) => {
    const actor = await requireAuth(c);
    const body = z
      .object({
        ticketId: z.string(),
        toEmail: z.string().max(254).email()
      })
      .parse(await c.req.json());
    const transfer = await exchange.initiateControlledTransfer({
      ticketId: body.ticketId,
      fromIdentityId: actor.id,
      toEmail: body.toEmail
    });
    const { id, ticketId, fromIdentityId, status, expiresAt } = transfer;
    return c.json({ transfer: { id, ticketId, fromIdentityId, status, expiresAt } }, 201);
  });

  app.post("/api/transfers/:transferId/cancel", async c => {
    const actor = await requireAuth(c);
    await exchange.cancelControlledTransfer({ transferId: c.req.param("transferId"), fromIdentityId: actor.id });
    return c.json({ cancelled: true });
  });

  app.post("/api/transfers/:transferId/accept", async (c) => {
    const actor = await requireAuth(c);
    const result = await exchange.acceptControlledTransfer({
      transferId: c.req.param("transferId"),
      recipientIdentityId: actor.id
    });
    const { orderId, parentTicketId, ...newTicket } = result.newTicket;
    return c.json({ newTicket: { ...newTicket, orderId: null } });
  });

  // The organizer manages the installation. Staff authority is always scoped to a grant.
  app.get("/api/staff/me", async c => {
    const actor = await requireAuth(c);
    return c.json({ assignments: await staffAccess.mine(actor.id) });
  });

  app.post("/api/staff/:id/accept", async c => {
    const actor = await requireAuth(c);
    return c.json({ assignment: await staffAccess.accept(actor.id, c.req.param("id")) });
  });

  app.get("/api/events/:eventId/staff", async c => {
    await requireRole(c, ["ORGANIZER_ADMIN"]);
    return c.json({ assignments: await staffAccess.roster(c.req.param("eventId")) });
  });

  app.post("/api/events/:eventId/staff",
    rateLimiter.middleware({ keyPrefix: "staff-invite", windowMs: 60_000, maxRequests: 20 }), async c => {
      const actor = await requireRole(c, ["ORGANIZER_ADMIN"]);
      const { email, gateId } = z.object({ email: staffEmail, gateId: gateLabel }).strict().parse(await c.req.json());
      const assignment = await staffAccess.invite(actor.id, c.req.param("eventId")!, email, gateId);
      return c.json({ assignment }, 201);
    });

  app.post("/api/events/:eventId/staff/:id/revoke", async c => {
    const actor = await requireRole(c, ["ORGANIZER_ADMIN"]);
    return c.json(await staffAccess.revoke(actor.id, c.req.param("eventId"), c.req.param("id")));
  });

  // --- Open FairPass Credentials & Offline Gate Scanner ---
  app.post("/api/tickets/:ticketId/fairpass", async (c) => {
    const actor = await requireAuth(c);
    const body = z
      .object({
        bypassDelayForDemo: z.boolean().optional()
      })
      .parse(await c.req.json());

    const pass = await gate.issueLiveFairPass({
      ticketId: c.req.param("ticketId"),
      ownerIdentityId: actor.id,
      bypassDelayForDemo: demoSandboxMode && body.bypassDelayForDemo
    });
    return c.json(pass);
  });

  app.get("/api/events/:eventId/gate/bundle", async (c) => {
    const actor = await requireAuth(c);
    const eventId = c.req.param("eventId");
    const bundle = await staffAccess.withGateAccess(actor.id, eventId, { kind: "bundle" },
      service => service.getOfflineGateBundle(eventId));
    return c.json(bundle);
  });

  app.post("/api/events/:eventId/gate/checkin", async (c) => {
    const staff = await requireAuth(c);
    const eventId = c.req.param("eventId");
    const body = z
      .object({
        token: z.string().min(10).max(4096),
        gateId: gateLabel
      })
      .parse(await c.req.json());

    const result = await staffAccess.withGateAccess(staff.id, eventId, { kind: "online", gateId: body.gateId },
      service => service.checkInAtGate({ staffId: staff.id, eventId, token: body.token, gateId: body.gateId }));
    return c.json(result, result.admitted ? 200 : 409);
  });

  app.post("/api/events/:eventId/gate/sync-batch", async (c) => {
    const staff = await requireAuth(c);
    const eventId = c.req.param("eventId");
    const body = z
      .object({
        scans: z
          .array(
            z.object({
              token: z.string().min(10).max(4096),
              gateId: gateLabel,
              assignmentId: z.string().min(1).max(64).optional(),
              scannedAtUnixSec: z.number().int().positive().max(Math.floor(Date.now() / 1000) + 60)
            })
          )
          .min(1).max(200)
      })
      .parse(await c.req.json());

    const summary = await staffAccess.withGateAccess(staff.id, eventId, { kind: "batch", scans: body.scans },
      service => service.syncOfflineCheckInBatch({ staffId: staff.id, eventId, scans: body.scans }));
    return c.json(summary);
  });

  // --- Admin Maintenance Workers & Stripe Webhooks ---
  app.post("/api/admin/jobs/expire-offers", async (c) => {
    await requireRole(c, ["ORGANIZER_ADMIN"]);
    const result = await exchange.expireStaleOffers();
    return c.json(result);
  });

  app.post("/api/admin/jobs/release-settlements", async (c) => {
    await requireRole(c, ["ORGANIZER_ADMIN"]);
    const result = await exchange.processDueSettlements();
    return c.json(result);
  });

  app.post("/webhooks/stripe", bodyLimit({
    maxSize: 512 * 1024, onError: c => c.json({ error: "Notification too large." }, 413)
  }), async (c) => {
    const rawBody = await c.req.text();
    const sig = c.req.header("stripe-signature");
    const result = await webhooks.handleStripeWebhook(rawBody, sig);
    return c.json(result);
  });

  // --- GDPR Article 17 Privacy & Right-to-Erasure ---
  app.post("/api/privacy/gdpr-erase", async (c) => {
    const actor = await requireAuth(c);
    const result = await privacy.eraseIdentityGdpr({ identityId: actor.id });
    deleteCookie(c, "fth_session", { path: "/" });
    return c.json(result);
  });

  // --- Organizer Anti-Scalping Telemetry & Audit Trail ---
  app.get("/api/events/:eventId/telemetry", async (c) => {
    await requireRole(c, ["ORGANIZER_ADMIN"]);
    const telemetry = await analytics.getEventTelemetry(c.req.param("eventId"));
    return c.json({
      ...telemetry,
      recentAuditTrail: telemetry.recentAuditTrail.map(({ id, action, createdAt }) => ({
        id, action, createdAt, actorIdentityId: null, ticketId: null, metadata: {}
      }))
    });
  });

  return { app, services: { ticketing, exchange, gate, privacy, analytics, auth, webhooks, staffAccess, checkout } };
}
