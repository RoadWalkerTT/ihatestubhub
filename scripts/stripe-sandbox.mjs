// One terminal, one dedicated sandbox. No saved CLI profile or credentials in argv.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { callbackPath, callbackSecret } from "./hosting-callbacks.mjs";
import { sandboxProvider, verifyProvider } from "./hosting-stripe.mjs";

export async function prompt(label) {
  if (!process.stdin.isTTY || !process.stderr.isTTY) throw new Error("Private terminal required.");
  const terminal = createInterface({
    input: process.stdin,
    terminal: true,
    historySize: 0,
    output: new Writable({
      write(_chunk, _encoding, done) {
        done();
      }
    })
  });
  const cancel = new AbortController();
  terminal.once("SIGINT", () => cancel.abort());
  process.stderr.write(label + " (hidden) > ");
  try {
    const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(300000)]);
    return (await terminal.question("", { signal })).trim();
  } finally {
    terminal.close();
    process.stderr.write("\n");
  }
}

async function connect(stage, ask, providerFor) {
  stage("private terminal and dedicated sandbox credentials");
  const account = await ask("Hosting sandbox account ID (acct_)");
  const key = await ask("Hosting sandbox test key (sk_test_ or rk_test_)");
  const provider = providerFor({
    ...process.env,
    HOSTING_STRIPE_ACCOUNT_ID: account,
    HOSTING_STRIPE_TEST_KEY: key
  });
  stage("sandbox account and test mode (check account ID and payment method access)");
  await verifyProvider(provider);
  return { provider, key };
}

export async function connectHosted(stage, ask = prompt, providerFor = sandboxProvider) {
  const { provider, key } = await connect(stage, ask, providerFor);
  stage("hosted trial confirmation");
  const choice = await ask(
    "Type TEST to open a disposable organizer studio and allow one USD 19 sandbox payment after card replacement. Enter to stop"
  );
  if (choice !== "TEST") return;
  return {
    provider,
    forward: (port) => forwardEvents(port, key, "invoice.payment_action_required,invoice.paid", spawn)
  };
}

export async function connectDispute(stage, ask = prompt, providerFor = sandboxProvider) {
  const { provider, key } = await connect(stage, ask, providerFor);
  stage("dispute read access (check Disputes permissions)");
  // Read-only probe. Never use a dispute from this response for evidence.
  const page = await provider.stripe.disputes.list({ limit: 1 });
  if (!Array.isArray(page.data) || page.data.some((row) => row.livemode !== false))
    throw new Error("Unverified sandbox disputes.");
  console.log("Sandbox and dispute reads verified. Evidence submission is still untested.");
  const choice = await ask(
    "Type TEST to create one USD 19 sandbox payment, dispute it and submit test evidence. Enter to stop"
  );
  if (choice !== "TEST") return;
  return { provider, forward: (port) => forwardDispute(port, key) };
}

const binary = fileURLToPath(
  new URL(
    "../node_modules/.stripe-cli/node_modules/@stripe/cli-" +
      process.platform +
      "-" +
      process.arch +
      "/bin/stripe",
    import.meta.url
  )
);

export const stripeCli = existsSync(binary) ? binary : "stripe";

// Only start forwarding after our receiver has bound its own ephemeral port.
// Suppress both CLI streams, including the signing secret and payment IDs.
export function forwardDispute(port, key, launch = spawn) {
  return forwardEvents(port, key, "invoice.paid,charge.dispute.created,charge.dispute.closed", launch);
}

export function forwardTicketEvents(port, key, launch = spawn) {
  return forwardEvents(port, key, "checkout.session.expired,refund.created,charge.dispute.created", launch,
    "/companies/ticket-pilot/webhooks/stripe");
}

async function forwardEvents(port, key, events, launch, path = callbackPath) {
  if (!/^(?:sk|rk|rkcs)_test_[A-Za-z0-9]{16,}$/.test(key)) throw new Error("Test key required.");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid local port.");
  const hosting = path === callbackPath;
  const dir = mkdtempSync(join(tmpdir(), hosting ? "hosting-stripe-" : "ticket-stripe-"));
  let listener;
  function stop() {
    if (listener?.exitCode === null) listener.kill();
    rmSync(dir, { recursive: true, force: true });
  }
  try {
    listener = launch(
      stripeCli,
      [
        "listen",
        "--skip-update",
        "--color",
        "off",
        "--events-from",
        "@self",
        "--events",
        events,
        "--forward-to",
        "http://127.0.0.1:" + port + path
      ],
      {
        cwd: dir,
        env: {
          PATH: process.env.PATH, HOME: dir, STRIPE_API_KEY: key,
          STRIPE_DEVICE_NAME: hosting ? "hosting-trial" : "ticket-trial"
        },
        stdio: ["ignore", "pipe", "pipe"]
      }
    );
    const secret = await new Promise((resolve, reject) => {
      const timer = setTimeout(fail, 30000);
      function fail() {
        clearTimeout(timer);
        reject(new Error("Forwarding unavailable."));
      }
      listener.once("error", fail);
      listener.once("exit", fail);
      for (const stream of [listener.stdout, listener.stderr]) {
        const lines = createInterface({ input: stream });
        lines.on("line", (line) => {
          const value = line.match(/\bwhsec_[a-zA-Z0-9]{16,}\b/)?.[0];
          if (!value) return;
          clearTimeout(timer);
          resolve(value);
        });
      }
    });
    if (!hosting) return { secret, stop };
    return { secret: callbackSecret({ ...process.env, HOSTING_STRIPE_WEBHOOK_SECRET: secret }), stop };
  } catch (error) {
    stop();
    throw error;
  }
}
