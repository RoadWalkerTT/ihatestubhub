import { readinessChecks } from "../apps/api/dist/readiness.js";

const flags = process.argv.slice(2);
if (flags.length > 1 || (flags.length && flags[0] !== "--pilot")) {
  console.error("Use --pilot for an isolated rehearsal or omit flags for launch configuration.");
  process.exitCode = 1;
} else {
  const target = flags.length ? "pilot" : "launch";
  const checks = readinessChecks(process.env, target);
  console.log("Offline " + target + " configuration check");
  for (const { status, name, detail } of checks)
    console.log("[" + status + "] " + name + (detail ? " — " + detail : ""));
  if (checks.some((check) => check.status === "FIX")) {
    const retry = "npm run check:readiness" + (target === "pilot" ? " -- --pilot" : "");
    console.error("Configuration blocked. No services contacted.");
    console.error("Update the private API settings and retry with " + retry + ".");
    console.error(
      "Inside the API container, run node scripts/check-readiness.mjs" +
        (target === "pilot" ? " --pilot" : "") +
        "."
    );
    process.exitCode = 1;
  } else {
    console.log(
      process.env.PAYMENT_PROVIDER === "stripe"
        ? "Stripe configuration passed."
        : "Free-event configuration passed."
    );
    console.log("Configuration only. Verify real delivery, recovery and admission separately.");
  }
}
