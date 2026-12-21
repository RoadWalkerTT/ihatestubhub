import { readinessProblems } from "../apps/api/dist/readiness.js";

const flags = process.argv.slice(2);
if (flags.length > 1 || (flags.length && flags[0] !== "--pilot")) {
  console.error("Use --pilot for an isolated rehearsal or omit flags for launch configuration.");
  process.exitCode = 1;
} else {
  const target = flags.length ? "pilot" : "launch";
  const problems = readinessProblems(process.env, target);
  console.log("Offline " + target + " configuration check");
  for (const problem of problems) console.error("- " + problem);
  if (problems.length) {
    console.error("Configuration blocked. No services contacted.");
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
