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

  serve({ fetch: app.fetch, port }, (info) => {
    console.log(
      `[ihatestubhub-api] listening on http://localhost:${info.port} (db=${dbHandle.driver}, psp=${paymentAdapter.providerName})`
    );
  });
}

main().catch((err) => {
  console.error("Failed to start API server:", err);
  process.exit(1);
});
