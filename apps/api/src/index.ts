import { parseSiteConfig } from "@ihatestubhub/core";
import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { createMailDelivery } from "./adapters/mail.js";
import { createHostedProvider, createPaymentAdapter } from "./adapters/configured-payment.js";
import { createCoordinator } from "./adapters/cache.js";
import { WebhookExternalIssuerAdapter } from "./adapters/external-issuer.js";
import { DefaultIdentityAdapter } from "./adapters/identity.js";
import { MockPaymentAdapter } from "./adapters/payment.js";
import { createDatabase } from "./db/client.js";
import { seedDemoData } from "./seed.js";

async function main() {
  const { site } = parseSiteConfig(process.env.SITE_CONFIG_JSON);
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
  const configuredMail = createMailDelivery(process.env);
  const localDemo = !configuredMail && process.env.NODE_ENV !== "production" && !databaseUrl && !pgliteDataDir &&
    process.env.DEMO_SANDBOX_MODE === undefined && process.env.SEED_DEMO_DATA !== "false" &&
    (process.env.PAYMENT_PROVIDER ?? "mock") === "mock";
  const isolatedDemo = localDemo || demoSandboxMode;
  const paymentAdapter = createPaymentAdapter(process.env, isolatedDemo);
  if ((demoSandboxMode && !(paymentAdapter instanceof MockPaymentAdapter)) ||
      (process.env.SEED_DEMO_DATA === "true" && !isolatedDemo)) {
    throw new Error("Demo data requires an isolated in-memory database and mock payments.");
  }
  const hostedProvider = createHostedProvider(process.env, paymentAdapter, !!configuredMail);
  const dbHandle = await createDatabase({
    sandbox: isolatedDemo,
    databaseUrl,
    pgliteDataDir: databaseUrl ? undefined : pgliteDataDir
  });

  const coordinator = createCoordinator(process.env.REDIS_URL || undefined);
  const identityAdapter = new DefaultIdentityAdapter();
  const externalIssuerAdapter = new WebhookExternalIssuerAdapter();

  const { app, services } = createApp({
    db: dbHandle.db,
    defaultCurrency: site.currency,
    paymentAdapter,
    hostedProvider,
    identityAdapter,
    externalIssuerAdapter,
    distributedLock: coordinator.lock,
    rateLimiter: coordinator.rateLimiter,
    dbDriver: dbHandle.driver,
    coordinatorDriver: coordinator.driver,
    pingCoordinator: coordinator.ping,
    demoSandboxMode,
    mail: configuredMail,
    localDemoSignIn: localDemo
  });

  if (isolatedDemo && process.env.SEED_DEMO_DATA !== "false") {
    await seedDemoData({
      db: dbHandle.db,
      ticketing: services.ticketing,
      exchange: services.exchange
    });
  }

  // A slow checkout must not delay scanner or exchange maintenance.
  const recoveryTimer = hostedProvider ? setInterval(() => {
    void services.checkout.recoverDue().catch(() => console.warn("Checkout worker unavailable."));
  }, 30_000) : undefined;

  // Keep transfer recovery independent from payment and waitlist failures.
  const maintenanceTimer = setInterval(async () => {
    try {
      const { expiredCount } = await services.exchange.expireStaleTransfers();
      if (expiredCount > 0) console.log(`[ihatestubhub-worker] expiredTransfers=${expiredCount}`);
    } catch {
      console.error("[ihatestubhub-worker] transfer recovery failed.");
    }
    try {
      const expired = await services.exchange.expireStaleOffers();
      const settled = await services.exchange.processDueSettlements();
      if (expired.expiredCount > 0 || settled.releasedCount > 0) {
        console.log(
          `[ihatestubhub-worker] expiredOffers=${expired.expiredCount} rematched=${expired.rematchedCount} releasedSettlements=${settled.releasedCount}`
        );
      }
    } catch {
      console.error("[ihatestubhub-worker] maintenance cycle failed.");
    }
  }, 30_000);

  const hostname = process.env.HOST ?? "0.0.0.0";
  const server = serve({ fetch: app.fetch, port, hostname }, (info) => {
    console.log(
      `[ihatestubhub-api] listening on http://${hostname}:${info.port} (db=${dbHandle.driver}, coord=${coordinator.driver}, psp=${paymentAdapter.providerName}, sandbox=${demoSandboxMode})`
    );
  });

  const shutdown = async () => {
    clearInterval(recoveryTimer);
    clearInterval(maintenanceTimer);
    server.close();
    await coordinator.close();
    await dbHandle.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch(() => {
  // Connection errors can include a credential-bearing URL.
  console.error("Failed to start API server. Check database, payment and demo configuration.");
  process.exit(1);
});
