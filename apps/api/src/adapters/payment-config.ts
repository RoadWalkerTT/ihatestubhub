import { AdyenPaymentAdapter } from "./adyen.js";
import { MockPaymentAdapter, StripePaymentAdapter, type PaymentAdapter } from "./payment.js";
import { TapPayPaymentAdapter } from "./tappay.js";

export function createPaymentAdapter(sandbox: boolean, env: NodeJS.ProcessEnv = process.env): PaymentAdapter {
  const provider = env.PAYMENT_PROVIDER ?? "mock";
  // These integrations do not have a hosted authorization and recovery flow yet.
  const regional = provider === "adyen" || provider === "tappay";
  if (regional && (env.NODE_ENV === "production" ||
      (provider === "adyen" && env.ADYEN_ENVIRONMENT === "live") ||
      (provider === "tappay" && env.TAPPAY_SANDBOX === "false"))) {
    throw new Error("Regional payment adapters require a non-production server and test mode.");
  }
  if (provider === "stripe" && env.STRIPE_SECRET_KEY) {
    return new StripePaymentAdapter(env.STRIPE_SECRET_KEY);
  }
  if (provider === "adyen" && env.ADYEN_API_KEY && env.ADYEN_MERCHANT_ACCOUNT) {
    return new AdyenPaymentAdapter({
      apiKey: env.ADYEN_API_KEY,
      merchantAccount: env.ADYEN_MERCHANT_ACCOUNT,
      environment: "test"
    });
  }
  if (provider === "tappay" && env.TAPPAY_PARTNER_KEY && env.TAPPAY_MERCHANT_ID) {
    return new TapPayPaymentAdapter({
      partnerKey: env.TAPPAY_PARTNER_KEY,
      merchantId: env.TAPPAY_MERCHANT_ID,
      sandbox: true
    });
  }
  if (provider !== "mock") {
    throw new Error("Unsupported or incomplete payment provider configuration.");
  }
  return new MockPaymentAdapter({ sandbox });
}
