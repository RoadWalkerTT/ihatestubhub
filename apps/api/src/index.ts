import { readinessProblems } from "./readiness.js";
import { ProviderPilot } from "./services/provider-pilot.js";
import { verificationFromEnvironment } from "./adapters/hosted-identity.js";
import { deliveryFromEnvironment } from "./adapters/code-delivery.js";
import { provisionOperator } from "./services/staff.service.js";
import { companyId, parseSiteConfig } from "@ihatestubhub/core";
import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { AdyenPaymentAdapter } from "./adapters/adyen.js";
import { createCoordinator } from "./adapters/cache.js";
import { WebhookExternalIssuerAdapter } from "./adapters/external-issuer.js";
import { DefaultIdentityAdapter } from "./adapters/identity.js";
import { MockPaymentAdapter, StripePaymentAdapter, type PaymentAdapter } from "./adapters/payment.js";
import { TapPayPaymentAdapter } from "./adapters/tappay.js";
import { createDatabase } from "./db/client.js";
import { seedDemoData } from "./seed.js";

function createPaymentAdapter(sandbox: boolean): PaymentAdapter {
  const provider = process.env.PAYMENT_PROVIDER ?? "mock";
  if (provider === "stripe" && process.env.STRIPE_SECRET_KEY) {
    return new StripePaymentAdapter(process.env.STRIPE_SECRET_KEY);
  }
  if (provider === "adyen" && process.env.ADYEN_API_KEY && process.env.ADYEN_MERCHANT_ACCOUNT) {
    return new AdyenPaymentAdapter({
      apiKey: process.env.ADYEN_API_KEY,
      merchantAccount: process.env.ADYEN_MERCHANT_ACCOUNT,
      environment: process.env.ADYEN_ENVIRONMENT === "live" ? "live" : "test",
      liveUrlPrefix: process.env.ADYEN_LIVE_URL_PREFIX
    });
  }
  if (provider === "tappay" && process.env.TAPPAY_PARTNER_KEY && process.env.TAPPAY_MERCHANT_ID) {
    return new TapPayPaymentAdapter({
      partnerKey: process.env.TAPPAY_PARTNER_KEY,
      merchantId: process.env.TAPPAY_MERCHANT_ID,
      sandbox: process.env.TAPPAY_SANDBOX !== "false"
    });
  }
  if (provider !== "mock") {
    throw new Error("Unsupported or incomplete payment provider configuration.");
  }
  return new MockPaymentAdapter({ sandbox });
}

async function main() {
  if (!["true", "false", undefined].includes(process.env.PROVIDER_PILOT))
    throw new Error("Set PROVIDER_PILOT to true or false.");
  const pilot = process.env.PROVIDER_PILOT === "true";
  if (pilot) {
    const problems = readinessProblems(process.env, "pilot");
    if (problems.length) {
      for (const problem of problems) console.error(problem);
      throw new Error("Invalid pilot settings.");
    }
  }
  const siteDefaults = parseSiteConfig(process.env.SITE_CONFIG_JSON);
  const company = companyId(process.env.COMPANY_ID);
  const port = Number(process.env.PORT ?? 4000);
  const databaseUrl = process.env.DATABASE_URL;
  const pgliteDataDir = process.env.PGLITE_DATA_DIR;

  const demoSandboxMode = process.env.DEMO_SANDBOX_MODE === "true";
  if (process.env.CLOUD_DEPLOYMENT === "true") {
    if (process.env.NODE_ENV !== "production" || demoSandboxMode || process.env.SEED_DEMO_DATA === "true") {
      throw new Error("Cloud deployments require production mode with sandbox and demo seeding disabled.");
    }
    if (!databaseUrl?.trim() || !process.env.REDIS_URL?.trim()) {
      throw new Error("Cloud deployments require DATABASE_URL and REDIS_URL.");
    }
  }
  const dbHandle = await createDatabase({
    sandbox: demoSandboxMode,
    companyId: company,
    databaseUrl,
    pgliteDataDir: databaseUrl ? undefined : pgliteDataDir
  });

  if (!demoSandboxMode && process.env.ORGANIZER_EMAIL?.trim()) {
    await provisionOperator(dbHandle.db, process.env.ORGANIZER_EMAIL, "ORGANIZER_ADMIN");
  }
  const coordinator = createCoordinator(process.env.REDIS_URL || undefined, company);
  const paymentAdapter = createPaymentAdapter(demoSandboxMode);
  const identityAdapter = new DefaultIdentityAdapter();
  const externalIssuerAdapter = new WebhookExternalIssuerAdapter();

  const { app, services } = createApp({
    db: dbHandle.db,
    hosting: process.env.HOSTING_PROJECT ? { project: process.env.HOSTING_PROJECT } : undefined,
    pilot: pilot
      ? new ProviderPilot(
          process.env.WEB_ORIGIN!,
          coordinator.pilotCache!,
          paymentAdapter instanceof StripePaymentAdapter
            ? paymentAdapter.pilotDisputeRun.bind(paymentAdapter)
            : undefined
        )
      : undefined,
    defaultCurrency: siteDefaults.site.currency,
    siteDefaults,
    verification: demoSandboxMode ? undefined : verificationFromEnvironment(),
    deliverCode: demoSandboxMode ? undefined : deliveryFromEnvironment(),
    paymentAdapter,
    identityAdapter,
    externalIssuerAdapter,
    distributedLock: coordinator.lock,
    rateLimiter: coordinator.rateLimiter,
    dbDriver: dbHandle.driver,
    coordinatorDriver: coordinator.driver,
    pingCoordinator: coordinator.ping,
    demoSandboxMode
  });

  const localDemo = !databaseUrl && !pgliteDataDir && process.env.NODE_ENV !== "production";
  const shouldSeed = process.env.SEED_DEMO_DATA === undefined
    ? demoSandboxMode || localDemo
    : process.env.SEED_DEMO_DATA === "true";
  if (shouldSeed) {
    await seedDemoData({
      ticketing: services.ticketing,
      exchange: services.exchange
    });
  }

  // Background maintenance worker: recycles expired 15-min manual waitlist holds & releases due post-event refunds
  const maintenanceTimer = setInterval(async () => {
    try {
      await services.direct.sweep();
      const expired = await services.exchange.expireStaleOffers();
      const settled = await services.exchange.processDueSettlements();
      if (expired.expiredCount > 0 || settled.releasedCount > 0) {
        console.log(
          `[ihatestubhub-worker] expiredOffers=${expired.expiredCount} rematched=${expired.rematchedCount} releasedSettlements=${settled.releasedCount}`
        );
      }
    } catch (err) {
      console.error("[ihatestubhub-worker] maintenance cycle failed.", process.env.NODE_ENV === "production" ? "" : err);
    }
  }, 30_000);

  const hostname = process.env.HOST ?? "0.0.0.0";
  const server = serve({ fetch: app.fetch, port, hostname }, (info) => {
    console.log(
      `[ihatestubhub-api] listening on http://${hostname}:${info.port} (db=${dbHandle.driver}, coord=${coordinator.driver}, psp=${paymentAdapter.providerName}, sandbox=${demoSandboxMode})`
    );
  });

  const shutdown = async () => {
    clearInterval(maintenanceTimer);
    server.close();
    await coordinator.close();
    await dbHandle.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  // Connection errors can include a credential-bearing URL.
  console.error("Failed to start API server.", process.env.NODE_ENV === "production" ? "" : err);
  process.exit(1);
});
