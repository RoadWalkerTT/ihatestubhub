import { Hono, type Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { cors } from "hono/cors";
import { bodyLimit } from "hono/body-limit";
import type { DeliverCode } from "./adapters/code-delivery.js";
import { PaymentReviewService, paymentQuery, paymentTarget } from "./services/payment-review.service.js";
import { HostingError, readHosting, type HostingSource } from "./hosting.js";
import { organizerRoutes, publishedConfig } from "./organizer.js";
import { assignedGates } from "./services/staff.service.js";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { can, permissions, companyPath, sessionCookieName, type SiteConfig, POLICY_PRESETS, PolicyConfigSchema, type SupportedCurrency } from "@ihatestubhub/core";
import { databaseCompany, isSandboxDatabase, type AppDb } from "./db/client.js";
import type { DistributedLock, RateLimitMiddlewareProvider } from "./adapters/cache.js";
import { validIssuerUrl, type ExternalIssuerAdapter } from "./adapters/external-issuer.js";
import { effectiveVerificationLevel, type IdentityVerificationAdapter } from "./adapters/identity.js";
import { verificationMethod, type VerificationConfig } from "./adapters/hosted-identity.js";
import { VerificationService, verificationResult } from "./services/verification.service.js";
import { MockPaymentAdapter, type PaymentAdapter } from "./adapters/payment.js";
import { InMemoryRateLimiter } from "./middleware/rate-limit.js";
import { OPENAPI_SPEC } from "./openapi.js";
import { AnalyticsService } from "./services/analytics.service.js";
import { AuthService, InvalidSessionError, type UserRole } from "./services/auth.service.js";
import { ExchangeService } from "./services/exchange.service.js";
import { GateService } from "./services/gate.service.js";
import { PrivacyService } from "./services/privacy.service.js";
import { TicketingService } from "./services/ticketing.service.js";
import { DirectSalesService } from "./services/direct-sales.service.js";
import { CheckoutService } from "./services/checkout.service.js";
import { receiptQuery, type ProviderPilot } from "./services/provider-pilot.js";
import { WebhookService } from "./services/webhook.service.js";
import { readWallet } from "./services/wallet.js";
import { resetDemoSandbox } from "./seed.js";

export interface AppDependencies {
  db: AppDb;
  hosting?: HostingSource;
  defaultCurrency?: SupportedCurrency;
  siteDefaults?: SiteConfig;
  paymentAdapter: PaymentAdapter;
  identityAdapter: IdentityVerificationAdapter;
  externalIssuerAdapter?: ExternalIssuerAdapter;
  distributedLock?: DistributedLock;
  rateLimiter?: RateLimitMiddlewareProvider;
  dbDriver?: "postgres" | "pglite";
  pingCoordinator?: () => Promise<void>;
  coordinatorDriver?: "redis" | "memory";
  webhookSecret?: string;
  demoSandboxMode?: boolean;
  deliverCode?: DeliverCode;
  verification?: VerificationConfig;
  pilot?: ProviderPilot;
}

class HttpError extends Error {
  constructor(
    public readonly statusCode: 400 | 401 | 403 | 404 | 409 | 429,
    message: string
  ) {
    super(message);
  }
}

// Reuse the request parsers across concurrent registrations, purchases and scans.
const lotteryRegistration = z.object({
  tierId: z.string(),
  requestedQuantity: z.number().int().min(1)
});
const directPurchase = z.object({
  tierId: z.string().min(1), quantity: z.number().int().positive(), requestId: z.string().uuid(),
  amountCents: z.number().int().nonnegative(), currency: z.string().min(1)
}).strict();
const scannerContext = {
  expectedOperatorId: z.string().min(1).max(128).optional(),
  assignmentId: z.string().min(1).max(128).optional()
};
const gateAdmission = z.object({
  ...scannerContext,
  token: z.string().min(10),
  gateId: z.string().trim().min(1).max(64).default("GATE-NORTH-01")
});

// Share a running job between an administrator and the timer on this instance.
// Other jobs can keep progressing, even if one provider read spans several ticks.
// Cross-instance correctness still relies on the database and provider records.
function maintenanceJob<T>(work: () => Promise<T>) {
  let active: Promise<T> | undefined;
  const run = () => active ??= Promise.resolve().then(work).finally(() => { active = undefined; });
  return {
    run,
    schedule(done?: (result: T) => void) {
      if (!active) void run().then(done).catch(() => {
        console.warn("[ihatestubhub-worker] maintenance job deferred.");
      });
    }
  };
}

export function createApp(deps: AppDependencies) {
  const company = databaseCompany(deps.db);
  const sessionCookie = sessionCookieName(company);
  const ticketing = new TicketingService(deps.db, deps.paymentAdapter, deps.identityAdapter, deps.hosting);
  const exchange = new ExchangeService(
    deps.db,
    deps.paymentAdapter,
    deps.externalIssuerAdapter,
    deps.distributedLock
  );
  const gate = new GateService(deps.db);
  const privacy = new PrivacyService(deps.db);
  const analytics = new AnalyticsService(deps.db);
  const demoSandboxMode = deps.demoSandboxMode === true;
  if (demoSandboxMode && (!isSandboxDatabase(deps.db) || !(deps.paymentAdapter instanceof MockPaymentAdapter))) {
    throw new Error("Sandbox mode requires isolated sandbox storage and mock payments.");
  }
  const privateVenue = !demoSandboxMode;
  const verification = new VerificationService(deps.db, privateVenue ? deps.verification : undefined);
  const auth = new AuthService(deps.db, {
    isProduction: privateVenue && deps.verification ? true : undefined,
    allowSandboxOtpPreview: demoSandboxMode,
    deliverCode: deps.deliverCode
  });
  const direct = new DirectSalesService(deps.db, deps.paymentAdapter, deps.identityAdapter);
  const checkout = deps.paymentAdapter.hostedCheckout && new CheckoutService(
    deps.db, deps.paymentAdapter.hostedCheckout, deps.paymentAdapter, deps.identityAdapter
  );
  const offers = maintenanceJob(() => exchange.expireStaleOffers());
  const directChecks = maintenanceJob(() => direct.sweep());
  const lotteryChecks = maintenanceJob(async () => checkout?.sweep());
  const chargeChecks = maintenanceJob(() => exchange.recoverInterruptedCharges());
  const settlements = maintenanceJob(() => exchange.processDueSettlements());
  async function expireOffers() {
    const [result, ...other] = await Promise.allSettled([
      offers.run(), directChecks.run(), lotteryChecks.run(), chargeChecks.run()
    ]);
    if (result.status === "rejected") throw result.reason;
    for (const job of other) if (job.status === "rejected") throw job.reason;
    return result.value;
  }
  function scheduleMaintenance() {
    offers.schedule(result => {
      if (result.expiredTransferCount || result.expiredCount) {
        console.log(
          `[ihatestubhub-worker] expiredTransfers=${result.expiredTransferCount} restoredTickets=${result.restoredTicketCount} ` +
          `expiredOffers=${result.expiredCount} rematched=${result.rematchedCount}`
        );
      }
    });
    directChecks.schedule();
    lotteryChecks.schedule();
    chargeChecks.schedule();
    settlements.schedule(({ releasedCount }) => {
      if (releasedCount) console.log(`[ihatestubhub-worker] releasedSettlements=${releasedCount}`);
    });
  }
  const webhooks = new WebhookService(
    deps.db,
    deps.webhookSecret,
    checkout &&
      (async (sessionId, reference, failed) => {
        if (await direct.webhook(sessionId, reference, failed)) return;
        if (!(await exchange.checkout?.webhook(sessionId, reference, failed))) {
          await checkout.webhook(sessionId, reference, failed);
        }
      }),
    checkout && (async (reference, refundId, kind) => {
      if (kind === "direct") await direct.reconcileRefund(reference, refundId);
      else await exchange.reconcileRefund(reference, refundId);
    }),
    deps.pilot ? false : deps.paymentAdapter.stripeLiveMode,
    deps.pilot
  );
  const rateLimiter = deps.rateLimiter ?? new InMemoryRateLimiter();

  const app = new Hono();
  app.use(
    "*",
    cors({
      origin: (origin) => origin === process.env.WEB_ORIGIN ? origin : null,
      credentials: true
    })
  );

  app.use("/api/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    const origin = c.req.header("origin");
    if (origin && c.req.method !== "GET" && origin !== new URL(c.req.url).origin && origin !== process.env.WEB_ORIGIN) {
      return c.json({ error: "Disallowed request origin." }, 403);
    }
    await next();
  });
  app.use("/api/organizer/*", bodyLimit({ maxSize: 1_500_000 }));
  app.onError((err, c) => {
    if (err instanceof z.ZodError) return c.json({ error: "Invalid request fields." }, 400);
    if (err.message.startsWith("Failed query:")) return c.json({ error: "Unable to complete database operation." }, 400);
    if (err instanceof HostingError) return c.json({ error: err.message }, err.status);
    if (err instanceof InvalidSessionError) return c.json({ error: err.message }, 401);
    if (err instanceof HttpError) {
      return c.json({ error: err.message }, err.statusCode);
    }
    const message = err instanceof Error ? err.message : "Unexpected server error";
    return c.json({ error: message }, 400);
  });

  function extractToken(c: Context): string | null {
    const authHeader = c.req.header("authorization");
    if (authHeader?.toLowerCase().startsWith("bearer ")) {
      return authHeader.slice(7).trim();
    }
    return getCookie(c, sessionCookie) ?? null;
  }

  function requireToken(c: Context) {
    const token = extractToken(c);
    if (!token) {
      throw new HttpError(401, "Authentication required. Sign in via OTP or Passkey first.");
    }
    return token;
  }

  async function requireAuth(c: Context) {
    const resolved = await auth.resolveSession(requireToken(c));
    if (!resolved) throw new InvalidSessionError();
    return resolved.identity;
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

  organizerRoutes(app, deps.db, requireRole, company ? deps.siteDefaults : undefined);
  app.get("/api/organizer/issuer", async (c) => {
    c.header("Cache-Control", "private, no-store");
    await requireRole(c, ["ORGANIZER_ADMIN"]);
    return c.json({ pending: await exchange.issuer.pending() });
  });
  app.post("/api/organizer/issuer/:ticketId/retry", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const actor = await requireRole(c, ["ORGANIZER_ADMIN"]);
    const ticketId = c.req.param("ticketId");
    if (!await exchange.issuer.deliver(ticketId, actor.id).catch(() => false))
      throw new HttpError(409, "Issuer sync unavailable. Check pending tickets and issuer records before retrying.");
    return c.json({ issuerSync: "CONFIRMED" });
  });
  app.get("/api/organizer/hosting", async (c) => {
    c.header("Cache-Control", "private, no-store");
    await requireRole(c, permissions.finance);
    const hosting = deps.hosting ? await readHosting(deps.db, deps.hosting, company, Date.now()) : null;
    return c.json({ hosting });
  });

  const payments = new PaymentReviewService(deps.db, checkout, exchange, direct);
  app.get("/api/organizer/payments", async (c) => {
    const actor = await requireRole(c, permissions.finance);
    return c.json(await payments.list(paymentQuery.parse(c.req.query()), can(actor.role, "recheck")));
  });
  app.post("/api/organizer/payments/:kind/:id/recheck", async (c) => {
    const operator = await requireRole(c, permissions.recheck);
    const result = await payments.recheck(paymentTarget.parse(c.req.param()), operator.id);
    if (result.code) throw new HttpError(result.code, result.error);
    return c.json(result);
  });

  async function checkScope(
    staff: { id: string; role: string; email: string }, eventId: string, gates: string[],
    expected?: { expectedOperatorId?: string; assignmentId?: string }
  ) {
    // A shared browser may have switched its session since the queue opened.
    // This precondition can only narrow the authenticated actor's permissions.
    if (expected?.expectedOperatorId && expected.expectedOperatorId !== staff.id)
      throw new HttpError(403, "The scanner session changed. Sign in again.");
    if (!expected?.assignmentId &&
        (staff.role === "ORGANIZER_ADMIN" || (demoSandboxMode && staff.email === "gate@grayson.example"))) return false;
    const allowed = await assignedGates(deps.db, staff.id, eventId, expected?.assignmentId);
    if (!allowed.size || gates.some(id => !allowed.has(id))) {
      throw new HttpError(403, "No active assignment for this event and gate.");
    }
    return true;
  }

  // Sliding-window anti-abuse rate limits
  app.use(
    "/api/auth/*",
    rateLimiter.middleware({ keyPrefix: "auth", windowMs: 60_000, maxRequests: 60 })
  );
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
      dbDriver: deps.dbDriver ?? "pglite",
      coordinator: deps.coordinatorDriver ?? "memory",
      paymentProvider: deps.paymentAdapter.providerName,
      demoSandboxMode,
      hostedVerification: privateVenue && !!deps.verification,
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

  const pilot = deps.pilot;
  if (pilot) {
    if (!privateVenue || deps.paymentAdapter.stripeLiveMode === true)
      throw new Error("Invalid provider pilot configuration.");
    app.get("/api/pilot", (c) =>
      c.json({
        origin: pilot.origin,
        email: !!deps.deliverCode,
        stripe: deps.paymentAdapter.stripeLiveMode === false
      })
    );
    app.post(
      "/api/pilot/receipts",
      bodyLimit({ maxSize: 2048 }),
      rateLimiter.middleware({ keyPrefix: "pilot", windowMs: 60_000, maxRequests: 60 }),
      async (c) => c.json(await pilot.receipts(receiptQuery.parse(await c.req.json().catch(() => null))))
    );
  }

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
    deleteCookie(c, sessionCookie, { path: "/" });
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
    verificationExpiresAt: Date | null;
    passkeyRegistered: boolean;
    storeCreditCents: number;
    riskScore: number;
  }) {
    return {
      id: i.id,
      email: i.email,
      displayName: i.displayName,
      role: i.role,
      verificationLevel: effectiveVerificationLevel(i),
      verificationExpiresAt: i.verificationExpiresAt,
      passkeyRegistered: i.passkeyRegistered,
      storeCreditCents: i.storeCreditCents,
      riskScore: i.riskScore
    };
  }

  function setSessionCookie(c: Context, sessionToken: string) {
    setCookie(c, sessionCookie, sessionToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "Lax",
      path: "/",
      maxAge: 7 * 24 * 60 * 60
    });
  }

  // --- Authentication (OTP & Passkey Sessions) ---
  app.post("/api/auth/fan/request", async (c) => {
    const body = z.strictObject({ email: z.string().trim().email().max(254) }).parse(await c.req.json());
    return c.json(await auth.requestFanCode(body.email), 201);
  });

  app.post("/api/auth/otp/request", async (c) => {
    const body = z.object({ email: z.string().email() }).parse(await c.req.json());
    const challenge = await auth.requestOtp(body.email);
    return c.json(challenge, 201);
  });

  app.post("/api/auth/otp/verify", async (c) => {
    const body = z
      .object({ challengeId: z.string(), code: z.string().min(6) })
      .parse(await c.req.json());
    const session = await auth.verifyOtp(body);
    setSessionCookie(c, session.sessionToken);
    return c.json({
      sessionToken: session.sessionToken,
      expiresAt: session.expiresAt,
      identity: sanitizeIdentity(session.identity)
    });
  });

  app.post("/api/auth/passkey/register", async (c) => {
    const identity = await requireAuth(c);
    const body = z.object({ publicKeyHex: z.string().length(64) }).parse(await c.req.json());
    const updated = await auth.registerPasskey({
      identityId: identity.id,
      accessRevision: identity.accessRevision,
      publicKeyHex: body.publicKeyHex
    });
    return c.json({ identity: sanitizeIdentity(updated) });
  });

  app.post("/api/auth/passkey/challenge", async (c) => {
    const body = z.object({ email: z.string().email() }).parse(await c.req.json());
    const challenge = await auth.requestPasskeyChallenge(body.email);
    return c.json(challenge, 201);
  });

  app.post("/api/auth/passkey/verify", async (c) => {
    const body = z
      .object({ challengeId: z.string(), signatureHex: z.string().length(128) })
      .parse(await c.req.json());
    const session = await auth.verifyPasskeyLogin(body);
    setSessionCookie(c, session.sessionToken);
    return c.json({
      sessionToken: session.sessionToken,
      expiresAt: session.expiresAt,
      identity: sanitizeIdentity(session.identity)
    });
  });

  app.get("/api/auth/session", async (c) => {
    const token = extractToken(c);
    const session = token ? await auth.resolveSession(token) : null;
    return c.json({ identity: session ? sanitizeIdentity(session.identity) : null });
  });

  app.get("/api/auth/me", async (c) => {
    const identity = await requireAuth(c);
    return c.json({ identity: sanitizeIdentity(identity) });
  });

  app.post("/api/auth/logout", async (c) => {
    const token = extractToken(c);
    if (token) await auth.revokeSession(token);
    deleteCookie(c, sessionCookie, { path: "/" });
    return c.json({ loggedOut: true });
  });

  app.get("/api/auth/verification", async (c) => {
    const fan = await requireRole(c, ["FAN"]);
    return c.json({ identity: sanitizeIdentity(fan), ...(await verification.status(fan)) });
  });
  app.post("/api/auth/verification",
    rateLimiter.middleware({ keyPrefix: "verification", windowMs: 60_000, maxRequests: 6 }),
    async (c) => {
      const fan = await requireRole(c, ["FAN"]);
      const { method } = z.strictObject({ method: verificationMethod }).parse(await c.req.json().catch(() => null));
      return c.json(await verification.start(fan, method), 201);
    }
  );
  app.post("/api/auth/verification/cancel", async (c) => {
    const fan = await requireRole(c, ["FAN"]);
    const { checkId } = z.strictObject({ checkId: z.uuid() }).parse(await c.req.json().catch(() => null));
    await verification.cancel(fan, checkId);
    return c.json({ received: true });
  });
  app.post("/webhooks/identity", bodyLimit({ maxSize: 4096 }), async (c) => {
    c.header("Cache-Control", "no-store");
    const token = /^Bearer ([a-f0-9]{64})$/.exec(c.req.header("authorization") ?? "")?.[1];
    if (!token || !privateVenue) throw new HttpError(401, "Missing verification credential.");
    const body = verificationResult.parse(await c.req.json().catch(() => null));
    await verification.receive(token, body);
    return c.json({ received: true });
  });

  // --- Identities ---
  app.get("/api/identities", async (c) => {
    // This directory powers the local persona switcher. Never enumerate real accounts.
    if (privateVenue) return c.json({ identities: [] });
    const list = await ticketing.listIdentities();
    return c.json({
      identities: list.filter((item) => item.role !== "INACTIVE").map(sanitizeIdentity)
    });
  });

  app.post("/api/identities", async (c) => {
    if (privateVenue && (deps.verification || process.env.NODE_ENV === "production")) {
      return c.json({ error: "Request a customer sign-in code to enroll." }, 403);
    }
    const body = z
      .object({
        email: z.string().email(),
        displayName: z.string().min(1),
        phoneNumber: z.string().min(8),
        govIdToken: z.string().optional(),
        passkeyRegistered: z.boolean().optional()
      })
      .parse(await c.req.json());

    // Public self-registration ALWAYS creates role="FAN" (prevents privilege escalation)
    const identity = await ticketing.registerIdentity({ ...body, role: "FAN", passkeyRegistered: false });
    return c.json({ identity: sanitizeIdentity(identity) }, 201);
  });

  // --- Events & Lottery ---
  // A burst of identical public catalog reads shares only the current query on
  // this company's API. Never retain a completed result or share private reads.
  let catalog: Promise<string> | undefined;
  app.get("/api/events", async (c) => {
    catalog ??= ticketing.listEvents().then(events => JSON.stringify({ events })).finally(() => { catalog = undefined; });
    return c.body(await catalog, 200, { "Content-Type": "application/json" });
  });

  app.post("/api/events", async (c) => {
    const actor = await requireRole(c, permissions.events);
    const body = z
      .object({
        slug: z.string().min(2),
        name: z.string().min(2),
        venueName: z.string().min(2),
        city: z.string().min(2),
        startsAt: z.string().datetime(),
        allocation: z.enum(["LOTTERY", "DIRECT"]).default("LOTTERY"),
        timeZone: z.string().max(80).refine(zone => {
          // Numeric offsets are accepted by some runtimes but cannot represent
          // a venue's daylight saving rules.
          if (/^[+-]/.test(zone)) return false;
          try { new Intl.DateTimeFormat("en", { timeZone: zone }); return true; }
          catch { return false; }
        }).optional(),
        currency: z.string().default((await publishedConfig(deps.db))?.site.currency ?? deps.defaultCurrency ?? "USD"),
        policyConfig: PolicyConfigSchema.partial(),
        externalIssuerWebhookUrl: z.string().refine(validIssuerUrl).optional(),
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

    if (body.externalIssuerWebhookUrl) {
      if (actor.role !== "ORGANIZER_ADMIN") {
        throw new HttpError(403, "Only administrators can configure issuer integrations.");
      }
      try {
        exchange.issuer.requireAdapter(body.externalIssuerWebhookUrl);
      } catch {
        throw new HttpError(400, "Configure an approved issuer destination and compatible payment adapter first.");
      }
    }
    const result = await ticketing.createEvent({
      ...body,
      actorIdentityId: actor.id,
      startsAt: new Date(body.startsAt)
    });
    return c.json(result, 201);
  });

  // Only the disposable demo exposes whole collections. Real sites use the
  // authenticated wallet, regardless of caller role or supplied filters.
  if (demoSandboxMode) {
    app.get("/api/events/:eventId/lottery", async (c) => {
      const entries = await ticketing.listLotteryEntries(c.req.param("eventId"));
      return c.json({ entries });
    });

    app.get("/api/tickets", async (c) => {
      const eventId = c.req.query("eventId");
      const ownerIdentityId = c.req.query("ownerIdentityId");
      const list = await ticketing.listTickets({ eventId, ownerIdentityId });
      return c.json({ tickets: list });
    });

    app.get("/api/events/:eventId/transfers", async (c) => {
      const transfers = await exchange.listTransfers(c.req.param("eventId"));
      return c.json({ transfers });
    });
  }

  app.post("/api/events/:eventId/lottery/entries", async (c) => {
    const sessionToken = requireToken(c);
    const body = lotteryRegistration.parse(await c.req.json());

    const entry = await ticketing.enterLottery({
      eventId: c.req.param("eventId"),
      tierId: body.tierId,
      sessionToken,
      requestedQuantity: body.requestedQuantity
    });
    return c.json({ entry }, 201);
  });

  app.post("/api/events/:eventId/lottery/draw", async (c) => {
    await requireRole(c, ["ORGANIZER_ADMIN"]);
    const body = z.object({ publicBeacon: z.string().min(3) }).parse(await c.req.json());
    const result = await ticketing.runLotteryDraw({
      eventId: c.req.param("eventId"),
      publicBeacon: body.publicBeacon
    });
    return c.json(result);
  });

  app.post("/api/lottery/:entryId/claim", async (c) => {
    const actor = await requireAuth(c);
    const entryId = c.req.param("entryId");
    if (checkout) {
      const result = await checkout.start(entryId, actor.id);
      return c.json(result, "tickets" in result ? 201 : 202);
    }
    const result = await ticketing.claimLotteryWin({
      lotteryEntryId: entryId,
      identityId: actor.role === "ORGANIZER_ADMIN" ? undefined : actor.id
    });
    return c.json(result, 201);
  });

  app.post("/api/events/:eventId/purchase", async c => {
    const actor = await requireRole(c, ["FAN"]);
    const body = directPurchase.parse(await c.req.json());
    const result = await direct.start({ ...body, eventId: c.req.param("eventId"), identityId: actor.id });
    return c.json(result, result.status === "PENDING" ? 202 : 200);
  });

  app.post("/api/checkout/:id/cancel", async c => {
    const actor = await requireAuth(c);
    const result = await direct.status(c.req.param("id"), actor.id, true);
    if (!result) throw new HttpError(404, "Purchase unavailable.");
    return c.json(result);
  });

  app.post("/api/checkout/:id/status", async (c) => {
    const actor = await requireAuth(c);
    const id = c.req.param("id");
    const sale = await direct.status(id, actor.id);
    if (sale) return c.json(sale);
    if (!checkout) throw new HttpError(404, "Hosted checkout unavailable.");
    return c.json(await exchange.checkout?.status(id, actor.id) ?? await checkout.status(id, actor.id));
  });

  app.get("/api/wallet", async (c) => {
    const actor = await requireAuth(c);
    return c.json(await readWallet(deps.db, actor));
  });

  // --- Face-Value Exchange Pool & Anonymous Waitlist ---
  app.get("/api/events/:eventId/exchange", async (c) => {
    const eventId = c.req.param("eventId");
    if (demoSandboxMode) return c.json(await exchange.listPoolState(eventId));
    return c.json(await exchange.poolSummary(eventId));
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
    return c.json(result, 201);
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
        autoBuy: z.boolean().default(false),
        autoBuyMaxCents: z.number().int().positive().optional()
      })
      .parse(await c.req.json());

    if (exchange.checkout) {
      if (body.autoBuy !== (body.autoBuyMaxCents !== undefined))
        throw new HttpError(400, "Confirm the Auto-Buy maximum.");
      const result = await exchange.checkout.join(
        c.req.param("eventId"),
        body.tierId,
        actor.id,
        body.autoBuyMaxCents
      );
      return c.json(result, "checkoutId" in result ? 202 : 201);
    }
    const result = await exchange.joinWaitlist({
      eventId: c.req.param("eventId"),
      tierId: body.tierId,
      identityId: actor.id,
      requestedQuantity: body.requestedQuantity,
      autoBuy: body.autoBuy
    });
    return c.json(result, 201);
  });

  app.post("/api/waitlist/:entryId/cancel", async (c) => {
    const actor = await requireAuth(c);
    if (!exchange.checkout) throw new HttpError(404, "No hosted waitlist.");
    await exchange.checkout.cancel(c.req.param("entryId"), actor.id);
    return c.json({ cancelled: true });
  });

  app.post("/api/waitlist/:entryId/claim", async (c) => {
    const actor = await requireAuth(c);
    if (exchange.checkout)
      return c.json(await exchange.checkout.startManual(c.req.param("entryId"), actor.id), 202);
    const outcome = await exchange.claimManualWaitlistOffer({
      waitlistEntryId: c.req.param("entryId"),
      buyerIdentityId: actor.id
    });
    return c.json({ outcome });
  });

  // --- Controlled Direct Transfers (US 6-State Compliance) ---
  app.post("/api/transfers", async (c) => {
    const actor = await requireAuth(c);
    const body = z
      .object({
        ticketId: z.string(),
        toEmail: z.string().email()
      })
      .parse(await c.req.json());
    const transfer = await exchange.initiateControlledTransfer({
      ticketId: body.ticketId,
      fromIdentityId: actor.id,
      toEmail: body.toEmail
    });
    const { id, status, expiresAt } = transfer;
    return c.json({ transfer: { id, status, expiresAt } }, 201);
  });

  app.post("/api/transfers/:transferId/accept", async (c) => {
    const actor = await requireAuth(c);
    const result = await exchange.acceptControlledTransfer({
      transferId: c.req.param("transferId"),
      recipientIdentityId: actor.id
    });
    return c.json(result);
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
    if (privateVenue) {
      const staff = await requireRole(c, ["GATE_STAFF", "ORGANIZER_ADMIN"]);
      await checkScope(staff, c.req.param("eventId"), []);
    }
    const bundle = await gate.getOfflineGateBundle(c.req.param("eventId"));
    return c.json(bundle);
  });

  app.post("/api/events/:eventId/gate/checkin", async (c) => {
    const staff = await requireRole(c, ["GATE_STAFF", "ORGANIZER_ADMIN"]);
    const body = gateAdmission.parse(await c.req.json());

    const result = await gate.checkInAtGate({
      scoped: await checkScope(staff, c.req.param("eventId"), [body.gateId], body),
      assignmentId: body.assignmentId,
      staffId: staff.id,
      eventId: c.req.param("eventId"),
      token: body.token,
      gateId: body.gateId
    });
    return c.json(result, result.admitted ? 200 : 409);
  });

  app.post("/api/events/:eventId/gate/sync-batch", async (c) => {
    const staff = await requireRole(c, ["GATE_STAFF", "ORGANIZER_ADMIN"]);
    const body = z
      .object({
        ...scannerContext,
        scans: z
          .array(
            z.object({
              token: z.string().min(10),
              gateId: z.string().trim().min(1).max(64),
              scanId: z.string().uuid().optional(),
              scannedAtUnixSec: z.number().int().positive()
            })
          )
          .min(1)
      })
      .parse(await c.req.json());

    const summary = await gate.syncOfflineCheckInBatch({
      scoped: await checkScope(staff, c.req.param("eventId"), body.scans.map(scan => scan.gateId), body),
      assignmentId: body.assignmentId,
      staffId: staff.id,
      eventId: c.req.param("eventId"),
      scans: body.scans
    });
    return c.json(summary);
  });

  // --- Admin Maintenance Workers & Stripe Webhooks ---
  app.post("/api/admin/jobs/expire-offers", async (c) => {
    await requireRole(c, ["ORGANIZER_ADMIN"]);
    return c.json(await expireOffers());
  });

  app.post("/api/admin/jobs/release-settlements", async (c) => {
    await requireRole(c, ["ORGANIZER_ADMIN"]);
    const result = await settlements.run();
    return c.json(result);
  });

  app.post("/webhooks/stripe", async (c) => {
    const rawBody = await c.req.text();
    const sig = c.req.header("stripe-signature");
    const result = await webhooks.handleStripeWebhook(rawBody, sig);
    return c.json(result);
  });

  // --- GDPR Article 17 Privacy & Right-to-Erasure ---
  app.post("/api/privacy/gdpr-erase", async (c) => {
    const actor = await requireAuth(c);
    const result = await privacy.eraseIdentityGdpr({ identityId: actor.id });
    deleteCookie(c, sessionCookie, { path: "/" });
    return c.json(result);
  });

  // --- Organizer Anti-Scalping Telemetry & Audit Trail ---
  app.get("/api/events/:eventId/telemetry", async (c) => {
    if (privateVenue) await requireRole(c, ["ORGANIZER_ADMIN"]);
    const telemetry = await analytics.getEventTelemetry(c.req.param("eventId"));
    return c.json(telemetry);
  });

  // Scope every business route (including webhooks) to the database identity.
  // A mismatched gateway route never reaches the other company's handlers.
  const services = { ticketing, direct, exchange, expireOffers, scheduleMaintenance, gate, privacy, analytics, auth, webhooks };
  if (!company) return { app, services };
  const scoped = new Hono();
  scoped.get("/health", () => app.request("/health"));
  scoped.get("/ready", () => app.request("/ready"));
  scoped.route(companyPath(company), app);
  return { app: scoped, services };
}
