import { AdyenPaymentAdapter } from "./adyen.js";
import { MockPaymentAdapter, StripePaymentAdapter, type PaymentAdapter } from "./payment.js";
import { TapPayPaymentAdapter } from "./tappay.js";

// The beta server can run a disposable demo or a provider test integration.
// Live collection stays closed until hosted confirmation and recovery are available.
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
