import { companyId, parseSiteConfig } from "@ihatestubhub/core";
import { staffEmail } from "./services/staff.service.js";
import { verificationFromEnvironment } from "./adapters/hosted-identity.js";
import { deliveryFromEnvironment } from "./adapters/code-delivery.js";

type Environment = Record<string, string | undefined>;

export function stripeMode(key: string | undefined) {
  if (/^[sr]k_test_[A-Za-z0-9]{16,}$/.test(key ?? "")) return "test";
  if (/^[sr]k_live_[A-Za-z0-9]{16,}$/.test(key ?? "")) return "live";
}

function serviceUrl(value: string | undefined, protocols: string[]) {
  const parsed = value && URL.parse(value);
  return !!parsed && !!parsed.hostname && protocols.includes(parsed.protocol);
}

// Offline only. Diagnostics must never echo configuration values or parser errors.
export function readinessProblems(env: Environment, target: "pilot" | "launch") {
  const problems: string[] = [];
  const pilot = target === "pilot";
  if (env.NODE_ENV !== "production") problems.push("Set NODE_ENV to production.");
  if (
    ![undefined, "false"].includes(env.DEMO_SANDBOX_MODE) ||
    ![undefined, "false"].includes(env.SEED_DEMO_DATA)
  )
    problems.push("Disable DEMO_SANDBOX_MODE and SEED_DEMO_DATA.");
  if (pilot ? env.PROVIDER_PILOT !== "true" : ![undefined, "false"].includes(env.PROVIDER_PILOT))
    problems.push(
      pilot ? "Enable PROVIDER_PILOT only on the isolated pilot." : "Disable PROVIDER_PILOT for launch."
    );
  if (!serviceUrl(env.DATABASE_URL, ["postgres:", "postgresql:"]) || env.PGLITE_DATA_DIR)
    problems.push("Use a PostgreSQL DATABASE_URL and unset PGLITE_DATA_DIR.");
  if (!serviceUrl(env.REDIS_URL, ["redis:", "rediss:"])) problems.push("Configure a Redis REDIS_URL.");
  try {
    companyId(env.COMPANY_ID);
    parseSiteConfig(env.SITE_CONFIG_JSON);
  } catch {
    problems.push("Check COMPANY_ID and SITE_CONFIG_JSON.");
  }
  if (env.ORGANIZER_EMAIL?.trim() && !staffEmail.safeParse(env.ORGANIZER_EMAIL).success)
    problems.push("Check the organizer bootstrap address.");
  const stripe = env.PAYMENT_PROVIDER === "stripe";
  if (!stripe && (env.PAYMENT_PROVIDER !== "mock" || env.STRIPE_SECRET_KEY))
    problems.push("Select stripe or explicitly use mock for free events without a Stripe key.");
  if (
    (pilot || stripe || env.WEB_ORIGIN) &&
    (!env.WEB_ORIGIN?.startsWith("https://") || URL.parse(env.WEB_ORIGIN)?.origin !== env.WEB_ORIGIN)
  )
    problems.push("Use an exact HTTPS WEB_ORIGIN without a path or trailing slash.");
  if (stripe && stripeMode(env.STRIPE_SECRET_KEY) !== (pilot ? "test" : "live"))
    problems.push(pilot ? "The Stripe pilot requires a test key." : "Stripe launch requires a live key.");
  if (stripe && !/^whsec_[A-Za-z0-9]{16,}$/.test(env.STRIPE_WEBHOOK_SECRET ?? ""))
    problems.push("Configure STRIPE_WEBHOOK_SECRET for the selected Stripe endpoint.");
  const privateSettings = ["IDENTITY_PEPPER", "EXTERNAL_ISSUER_WEBHOOK_SECRET"];
  if (!stripe) privateSettings.push("STRIPE_WEBHOOK_SECRET");
  for (const name of privateSettings) {
    if ((env[name]?.trim().length ?? 0) < 32) problems.push("Supply a strong independent " + name + ".");
  }
  const secrets = [
    ...privateSettings,
    ...(stripe ? ["STRIPE_WEBHOOK_SECRET", "STRIPE_SECRET_KEY"] : []),
    "OTP_DELIVERY_TOKEN",
    "IDENTITY_SMS_TOKEN",
    "IDENTITY_KYC_TOKEN"
  ]
    .map((name) => env[name]?.trim())
    .filter(Boolean);
  if (new Set(secrets).size !== secrets.length) problems.push("Use distinct secrets for each service.");
  try {
    // A Stripe-only rehearsal can exercise delivery without any mail access.
    if (!deliveryFromEnvironment(env) && (!pilot || !stripe))
      problems.push("Configure OTP_DELIVERY_URL and OTP_DELIVERY_TOKEN.");
  } catch {
    problems.push("Check both OTP delivery settings and use a private HTTPS endpoint.");
  }
  try {
    verificationFromEnvironment(env);
  } catch {
    problems.push("Check the HTTPS URL and token pair for each selected identity relay.");
  }
  return problems;
}
