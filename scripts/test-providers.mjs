import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import Stripe from "stripe";
import {
  failureMessage,
  settings,
  verifyDelivery,
  verifyInbox,
  verifyPilotTarget,
  verifyStripe
} from "./provider-checks.mjs";

async function readCode() {
  const prompt = createInterface({
    input: process.stdin,
    terminal: true,
    historySize: 0,
    output: new Writable({
      write(_chunk, _encoding, done) {
        done();
      }
    })
  });
  process.stderr.write("Enter the test inbox code (hidden): ");
  try {
    const cancel = new AbortController();
    prompt.once("SIGINT", () => cancel.abort());
    return await prompt.question("", {
      signal: AbortSignal.any([cancel.signal, AbortSignal.timeout(300000)])
    });
  } finally {
    prompt.close();
    process.stderr.write("\n");
  }
}

try {
  const config = settings(process.argv.slice(2), process.env);
  if (config.mode === "local") {
    for (const args of [["--test", "scripts/provider-checks.test.mjs"], ["scripts/test-signin.mjs"]]) {
      execFileSync(process.execPath, args, { stdio: "inherit", env: { PATH: process.env.PATH } });
    }
    console.log("Local checks passed. No external sandbox was contacted.");
  } else if (config.mode === "stripe") {
    await verifyPilotTarget(config);
    const stripe = new Stripe(config.key, { timeout: 10000, maxNetworkRetries: 1 });
    const proof = await verifyStripe(stripe, config.origin);
    console.log("Test expiry, refund and dispute payment created. Waiting for signed callbacks.");
    await verifyDelivery(config.origin, proof);
    console.log("Stripe test mode, checkout expiry, refund and dispute callbacks passed.");
  } else if (!process.stdin.isTTY || !process.stderr.isTTY) {
    console.error("Run the inbox check in a private interactive terminal.");
    process.exitCode = 1;
  } else {
    await verifyPilotTarget(config);
    await verifyInbox({ ...config, base: config.origin + "/api-proxy", readCode });
    console.log("Test inbox delivery, verification level, replay protection and logout passed.");
  }
} catch (error) {
  console.error(failureMessage(error));
  process.exitCode = 1;
}
