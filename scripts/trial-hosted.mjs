// No external access without an interactive terminal, a verified sandbox
// and explicit confirmation. The simulation ignores all provider credentials.
import { connectHosted } from "./stripe-sandbox.mjs";
import { failureCategory } from "./hosted-checks.mjs";

const args = process.argv.slice(2);
const simulated = args.length === 1 && args[0] === "--simulate";
let current = "startup";
const stage = (name) => {
  const previous = current;
  current = name;
  return previous;
};

async function main() {
  if (args.length && !simulated) throw new Error();
  stage("local build (run npm run build)");
  process.env.NODE_ENV = "production";
  const { hostedTrial, origin, login } = await import("./hosted-trial.mjs");
  const abort = new AbortController();
  const cancel = () => abort.abort();
  if (simulated) {
    const { simulation } = await import("./hosted-simulation.mjs");
    const sim = simulation(origin, login);
    await hostedTrial(sim, { ...sim, stage, signal: AbortSignal.timeout(90000) });
    sim.check();
    console.log("Local hosted organizer simulation passed. No Stripe sandbox was contacted.");
    return;
  }
  const connection = await connectHosted(stage);
  if (!connection) {
    console.log("Stopped after account checks. No customer or payment created.");
    return;
  }
  const instructions = {
    grant: [
      "1. In a private browser window open " + origin + "/organizer",
      "Sign in as " + login + ". Request code and enter the code from this terminal.",
      "Choose Hosting > Set up with Stripe. Use only Stripe test data, never personal details.",
      "Use the standard Visa test card ending 4242. Return, review USD 19 and approve monthly payments."
    ],
    replace: [
      "2. Choose Update card. Use the Always authenticate test card ending 3184.",
      "Complete any test setup challenge, return and approve the replacement.",
      "This approval starts one sandbox payment. Wait here for the next instruction."
    ],
    submitted: ["Waiting for Stripe to confirm that authentication is required…"],
    authenticate: [
      "3. In Hosting choose Refresh, then Authenticate with Stripe.",
      "Use the saved card ending 3184 on the hosted invoice and complete its test challenge.",
      "Keep this terminal open. Wait for the withdrawal instruction before turning off payments."
    ],
    withdraw: [
      "4. Challenge and signed payment verified. Return to " + origin + "/organizer",
      "Choose Hosting > Check payment status, then Turn off automatic payments."
    ]
  };
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    console.log("Stripe sandbox only. Test cards: https://docs.stripe.com/testing#regulatory-cards");
    await hostedTrial(connection, {
      stage,
      signal: abort.signal,
      step: (name) => console.log(instructions[name].join("\n")),
      deliverCode: (code) => {
        if (!process.stderr.isTTY) throw new Error();
        process.stderr.write("Private organizer sign-in code (do not share): " + code + "\n");
      }
    });
    abort.signal.throwIfAborted();
    console.log(
      "Stripe hosted organizer passed consent, card replacement, 3D Secure, signed payment, withdrawal, skipped renewal and customer cleanup."
    );
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
  }
}

try {
  await main();
} catch (error) {
  if (simulated) console.error(error);
  if (current === "startup") console.error("Usage: npm run trial:hosted [-- --simulate]");
  else
    console.error(
      "Hosted organizer trial incomplete at " +
        current +
        failureCategory(error) +
        (simulated ? "." : ". Check the sandbox before retrying. Share only this status line.")
    );
  process.exitCode = 1;
}
