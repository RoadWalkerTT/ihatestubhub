import { companyId, parseSiteConfig } from "@ihatestubhub/core";
import { staffEmail } from "./services/staff.service.js";
import { verificationFromEnvironment, verificationMethod } from "./adapters/hosted-identity.js";
import { deliveryFromEnvironment } from "./adapters/code-delivery.js";

type Environment = Record<string, string | undefined>;
type Target = "pilot" | "launch";
export type ReadinessCheck = {
  status: "PASS" | "FIX" | "OPTIONAL";
  name: string;
  detail: string;
};

export function stripeMode(key: string | undefined) {
  if (/^[sr]k_test_[A-Za-z0-9]{16,}$/.test(key ?? "")) return "test";
  if (/^[sr]k_live_[A-Za-z0-9]{16,}$/.test(key ?? "")) return "live";
}

function serviceUrl(value: string | undefined, protocols: string[]) {
  const parsed = value && URL.parse(value);
  return !!parsed && !!parsed.hostname && protocols.includes(parsed.protocol);
}

// Offline only. Return fixed descriptions, never values, URLs or parser errors.
// Startup and both operator commands use these same blocking conditions.
export function readinessChecks(env: Environment, target: Target) {
  const checks: ReadinessCheck[] = [];
  function check(name: string, ok: boolean, fix: string) {
    checks.push({ name, status: ok ? "PASS" : "FIX", detail: ok ? "" : fix });
  }
  function optional(name: string, detail: string) {
    checks.push({ name, status: "OPTIONAL", detail });
  }
  const pilot = target === "pilot";
  const stripe = env.PAYMENT_PROVIDER === "stripe";
  const off = (flag?: string) => flag === undefined || flag === "false";
  check("Production mode", env.NODE_ENV === "production", "Set NODE_ENV to production.");
  check(
    "Demo access and seeding disabled",
    off(env.DEMO_SANDBOX_MODE) && off(env.SEED_DEMO_DATA),
    "Disable DEMO_SANDBOX_MODE and SEED_DEMO_DATA."
  );
  check(
    "Provider pilot mode",
    pilot ? env.PROVIDER_PILOT === "true" : off(env.PROVIDER_PILOT),
    pilot ? "Enable PROVIDER_PILOT only on the isolated pilot." : "Disable PROVIDER_PILOT for launch."
  );
  check(
    "PostgreSQL settings",
    serviceUrl(env.DATABASE_URL, ["postgres:", "postgresql:"]) && !env.PGLITE_DATA_DIR,
    "Use a PostgreSQL DATABASE_URL and unset PGLITE_DATA_DIR."
  );
  check(
    "Redis settings",
    serviceUrl(env.REDIS_URL, ["redis:", "rediss:"]),
    "Set REDIS_URL to a redis:// or rediss:// service."
  );
  if (env.COMPANY_ID?.trim()) {
    try {
      companyId(env.COMPANY_ID);
      check("Company ID", true, "");
    } catch {
      check(
        "Company ID",
        false,
        "Check COMPANY_ID against the original database binding. Use up to 48 lowercase letters, digits or hyphens, starting with a letter."
      );
    }
  }
  try {
    parseSiteConfig(env.SITE_CONFIG_JSON);
    check("Site configuration", true, "");
  } catch {
    check(
      "Site configuration",
      false,
      "Validate SITE_CONFIG_JSON with npm run site:check in the private API environment."
    );
  }
  if (env.ORGANIZER_EMAIL?.trim())
    check(
      "Organizer bootstrap",
      staffEmail.safeParse(env.ORGANIZER_EMAIL).success,
      "Use a dedicated work address for ORGANIZER_EMAIL."
    );
  else
    optional("Organizer bootstrap", "Set ORGANIZER_EMAIL on first installation if no administrator exists.");

  if (pilot || stripe || env.WEB_ORIGIN)
    check(
      "Website origin",
      !!env.WEB_ORIGIN?.startsWith("https://") && URL.parse(env.WEB_ORIGIN)?.origin === env.WEB_ORIGIN,
      "Use an exact HTTPS WEB_ORIGIN without a path or trailing slash."
    );
  if (stripe) {
    check(
      "Stripe key mode",
      stripeMode(env.STRIPE_SECRET_KEY) === (pilot ? "test" : "live"),
      pilot ? "Use a test STRIPE_SECRET_KEY for this pilot." : "Use a live STRIPE_SECRET_KEY for launch."
    );
    check(
      "Stripe signing secret",
      /^whsec_[A-Za-z0-9]{16,}$/.test(env.STRIPE_WEBHOOK_SECRET ?? ""),
      "Configure STRIPE_WEBHOOK_SECRET for the selected Stripe endpoint."
    );
  } else if (env.PAYMENT_PROVIDER === "mock" && !env.STRIPE_SECRET_KEY) {
    optional("Paid checkout", "Disabled for free events. No payment account required.");
  } else {
    check(
      "Payment provider",
      false,
      "Set PAYMENT_PROVIDER to stripe or use mock for free events and remove STRIPE_SECRET_KEY."
    );
  }

  const privateSettings = ["IDENTITY_PEPPER", "EXTERNAL_ISSUER_WEBHOOK_SECRET"];
  if (!stripe) privateSettings.push("STRIPE_WEBHOOK_SECRET");
  const missing = privateSettings.filter((name) => (env[name]?.trim().length ?? 0) < 32);
  check(
    "Signing and identity secrets",
    !missing.length,
    "Restore or securely supply independent values of at least 32 characters for " + missing.join(", ") + "."
  );
  const secrets = [
    ...privateSettings,
    ...(stripe ? ["STRIPE_WEBHOOK_SECRET", "STRIPE_SECRET_KEY"] : []),
    "OTP_DELIVERY_TOKEN",
    "IDENTITY_SMS_TOKEN",
    "IDENTITY_KYC_TOKEN"
  ]
    .map((name) => env[name]?.trim())
    .filter(Boolean);
  if (secrets.length > 1)
    check(
      "Secret separation",
      new Set(secrets).size === secrets.length,
      "Use distinct secrets for each service."
    );

  try {
    const configured = !!deliveryFromEnvironment(env);
    if (!configured && pilot && stripe)
      optional("Email delivery", "A payment-only pilot can run without mail.");
    else check("Email relay settings", configured, "Configure OTP_DELIVERY_URL and OTP_DELIVERY_TOKEN.");
  } catch {
    check(
      "Email relay settings",
      false,
      "Supply both OTP delivery settings and use an HTTPS endpoint without credentials or query parameters."
    );
  }
  for (const method of verificationMethod.options) {
    const label = method === "sms" ? "SMS verification" : "Government ID verification";
    const prefix = "IDENTITY_" + method.toUpperCase();
    const url = prefix + "_URL";
    const token = prefix + "_TOKEN";
    if (!env[url]?.trim() && !env[token]?.trim()) {
      optional(label, "Disabled. Only needed for events requiring this check.");
      continue;
    }
    try {
      verificationFromEnvironment({
        [url]: env[url],
        [token]: env[token],
        IDENTITY_PEPPER: env.IDENTITY_PEPPER
      });
      check(label, true, "");
    } catch {
      check(
        label,
        false,
        "Check " + url + " (HTTPS), " + token + " and IDENTITY_PEPPER. Remove both relay settings to disable."
      );
    }
  }
  return checks;
}

export function readinessProblems(env: Environment, target: Target) {
  return readinessChecks(env, target)
    .filter((check) => check.status === "FIX")
    .map((check) => check.detail);
}
