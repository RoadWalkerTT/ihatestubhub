import { StripeHostedProvider } from "./hosted.js";
import { AdyenPaymentAdapter } from "./adyen.js";
import { MockPaymentAdapter, StripePaymentAdapter, type PaymentAdapter } from "./payment.js";
import { TapPayPaymentAdapter } from "./tappay.js";

// The beta server can run a disposable demo or a provider test integration.
// Hosted Checkout is a separate, explicit test-only opt-in.
export function createPaymentAdapter(env: NodeJS.ProcessEnv, isolatedDemo: boolean): PaymentAdapter {
  const provider = env.PAYMENT_PROVIDER ?? "mock";
  if (provider === "mock") return new MockPaymentAdapter({ disabled: !isolatedDemo });
  if (isolatedDemo) throw new Error("Only mock payments are allowed in the demo.");
  if (provider === "stripe" && env.STRIPE_SECRET_KEY && /^(sk|rk)_test_\S+$/.test(env.STRIPE_SECRET_KEY)) {
    return new StripePaymentAdapter(env.STRIPE_SECRET_KEY);
  }
  if (provider === "adyen" && env.ADYEN_API_KEY && env.ADYEN_MERCHANT_ACCOUNT &&
      (env.ADYEN_ENVIRONMENT ?? "test") === "test") {
    return new AdyenPaymentAdapter({
      apiKey: env.ADYEN_API_KEY, merchantAccount: env.ADYEN_MERCHANT_ACCOUNT, environment: "test"
    });
  }
  if (provider === "tappay" && env.TAPPAY_PARTNER_KEY && env.TAPPAY_MERCHANT_ID &&
      (env.TAPPAY_SANDBOX ?? "true") === "true") {
    return new TapPayPaymentAdapter({
      partnerKey: env.TAPPAY_PARTNER_KEY, merchantId: env.TAPPAY_MERCHANT_ID, sandbox: true
    });
  }
  throw new Error("Only complete sandbox payment configurations are supported.");
}

// The site used by the verified mail flow is also the only allowed browser
// return origin. Never take a return URL from a request header or body.
export function createHostedProvider(
  env: NodeJS.ProcessEnv, adapter: PaymentAdapter, mailConfigured: boolean
) {
  const origin = env.STRIPE_CHECKOUT_ORIGIN?.trim();
  if (!origin) return;
  if (!(adapter instanceof StripePaymentAdapter) || env.PAYMENT_PROVIDER !== "stripe" ||
      !env.STRIPE_WEBHOOK_SECRET?.trim() || !env.IDENTITY_PEPPER?.trim() ||
      !(env.DATABASE_URL?.trim() || env.PGLITE_DATA_DIR?.trim()) || !mailConfigured ||
      env.SEED_DEMO_DATA === "true" || env.DEMO_SANDBOX_MODE === "true" ||
      origin.replace(/\/$/, "") !== env.PUBLIC_WEB_URL?.trim().replace(/\/$/, "")) {
    throw new Error("Hosted pilot requires a private Stripe test installation with signed notifications, mail and durable storage.");
  }
  return new StripeHostedProvider(env.STRIPE_SECRET_KEY ?? "", origin);
}
