import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { WebhookExternalIssuerAdapter } from "./adapters/external-issuer.js";
import { DefaultIdentityAdapter } from "./adapters/identity.js";
import { MockPaymentAdapter, StripePaymentAdapter } from "./adapters/payment.js";
import { createDatabase } from "./db/client.js";
import { seedDemoData } from "./seed.js";

async function main() {
  const port = Number(process.env.PORT ?? 4000);
  const databaseUrl = process.env.DATABASE_URL;
  const pgliteDataDir = process.env.PGLITE_DATA_DIR;

  const dbHandle = await createDatabase({
    databaseUrl,
    pgliteDataDir: databaseUrl ? undefined : pgliteDataDir
  });

  const paymentAdapter =
    process.env.STRIPE_SECRET_KEY && process.env.PAYMENT_PROVIDER === "stripe"
      ? new StripePaymentAdapter(process.env.STRIPE_SECRET_KEY)
      : new MockPaymentAdapter();

  const identityAdapter = new DefaultIdentityAdapter();
  const externalIssuerAdapter = new WebhookExternalIssuerAdapter();

  const { app, services } = createApp({
    db: dbHandle.db,
    paymentAdapter,
    identityAdapter,
    externalIssuerAdapter
  });

  if (process.env.SEED_DEMO_DATA !== "false") {
    await seedDemoData({
      ticketing: services.ticketing,
      exchange: services.exchange
    });
  }

  // Background maintenance worker: recycles expired 15-min manual waitlist holds & releases due post-event refunds
  const maintenanceTimer = setInterval(async () => {
    try {
      const expired = await services.exchange.expireStaleOffers();
      const settled = await services.exchange.processDueSettlements();
      if (expired.expiredCount > 0 || settled.releasedCount > 0) {
        console.log(
          `[ihatestubhub-worker] expiredOffers=${expired.expiredCount} rematched=${expired.rematchedCount} releasedSettlements=${settled.releasedCount}`
        );
      }
    } catch (err) {
      console.error("[ihatestubhub-worker] maintenance cycle error:", err);
    }
  }, 30_000);

  const server = serve({ fetch: app.fetch, port }, (info) => {
    console.log(
      `[ihatestubhub-api] listening on http://localhost:${info.port} (db=${dbHandle.driver}, psp=${paymentAdapter.providerName})`
    );
  });

  const shutdown = async () => {
    clearInterval(maintenanceTimer);
    server.close();
    await dbHandle.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("Failed to start API server:", err);
  process.exit(1);
});
