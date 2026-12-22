// Opt-in, destructive only to the disposable stack this command creates.
import { createInterface } from "node:readline/promises";
import { deployedPilot, deploymentSettings } from "./deployed-pilot.mjs";
import { prompt } from "./stripe-sandbox.mjs";

let stage = "private interactive terminal", terminal;
const controller = new AbortController();
const cancel = () => controller.abort();
const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20 * 60 * 1000)]);
try {
  if (!process.stdin.isTTY || !process.stderr.isTTY || process.argv.length !== 2) throw new Error();
  stage = "dedicated Stripe sandbox, test inbox and HTTPS mail relay configuration";
  const options = deploymentSettings(process.env);
  terminal = createInterface({ input: process.stdin, output: process.stderr, historySize: 0 });
  terminal.once("SIGINT", cancel);
  console.log("This creates a disposable Docker pilot, Cloudflare tunnel and registered Stripe test endpoint.");
  console.log("One sign-in email and one USD 1 sandbox sale will be requested. Use a private test inbox.");
  stage = "operator confirmation";
  if (await terminal.question("Type TEST to proceed > ", { signal }) !== "TEST") throw new Error();
  terminal.close();
  process.once("SIGTERM", cancel);
  process.once("SIGINT", cancel);
  await deployedPilot({
    ...options, env: process.env, signal,
    stage(label) {
      stage = label;
      console.log(label);
    },
    readCode: () => prompt("Enter the new code from the test inbox here"),
    async pay() {
      console.log("In Chromium complete the USD 1 payment with Stripe test data within five minutes.");
      console.log("Leave the browser open for automatic return, restart and redelivery checks.");
    }
  });
  console.log("Deployment trial passed. One order and ticket survived redelivery. Temporary resources removed.");
} catch {
  console.error("Deployment trial incomplete at " + stage + ". Inspect the sandbox and Docker before retrying.");
  process.exitCode = 1;
} finally {
  terminal?.close();
}
