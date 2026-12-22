import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import Stripe from "stripe";
import { DefaultIdentityAdapter } from "../apps/api/dist/adapters/identity.js";
import { StripePaymentAdapter } from "../apps/api/dist/adapters/payment.js";
import { createApp } from "../apps/api/dist/app.js";
import { createDatabase } from "../apps/api/dist/db/client.js";
import { pilotId } from "./company-stack.mjs";
import { verifyForwardingAccount } from "./provider-checks.mjs";
import { stripeCli } from "./stripe-sandbox.mjs";
import { ticketCredentials } from "./ticket-sandbox.mjs";
import { gateway, signedEvents, verifyPublicRoute, waitFor } from "./ticket-public-gateway.mjs";
import { rehearseDispute } from "./ticket-dispute.mjs";
import { withTicketEndpoint } from "./ticket-endpoint.mjs";
import { recoverHostedSale } from "./ticket-hosted-sale.mjs";
import { withQuickTunnel } from "./ticket-tunnel.mjs";

const execute = promisify(execFile);

// Do not construct a signature locally. Only a later signed HTTP request from
// the registered endpoint can satisfy the redelivery check.
export async function resend({ key, eventId, endpointId, signal }, run = execute) {
  if (!/^(?:sk|rk|rkcs)_test_[A-Za-z0-9]{16,}$/.test(key) ||
      !/^evt_[A-Za-z0-9]+$/.test(eventId) || !/^we_[A-Za-z0-9]+$/.test(endpointId))
    throw new Error("Invalid test event destination.");
  const home = await mkdtemp(join(tmpdir(), "ticket-redelivery-"));
  try {
    await run(stripeCli, ["events", "resend", eventId, "--webhook-endpoint", endpointId, "--confirm"], {
      cwd: home, env: { HOME: home, PATH: process.env.PATH, STRIPE_API_KEY: key },
      timeout: 30000, signal
    });
  } catch {
    throw new Error("Stripe event resend unavailable.");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

async function exercise({ stripe, key, origin, server, signal, stage, visit, secret, endpointId, scenario }) {
  const dir = await mkdtemp(join(tmpdir(), "ticket-public-"));
  const paymentAdapter = new StripePaymentAdapter(key, origin);
  let current, store;
  const start = async (name, pepper) => {
    await store?.close();
    store = undefined;
    store = await createDatabase({ companyId: pilotId, pgliteDataDir: join(dir, name) });
    const { db } = store;
    current = { db, ...createApp({
      db, identityAdapter: new DefaultIdentityAdapter(pepper), paymentAdapter,
      webhookSecret: secret, demoSandboxMode: false
    }) };
    return current;
  };
  try {
    signal.throwIfAborted();
    if (scenario !== "checkout") {
      const callbacks = signedEvents(secret, () => current);
      server.bind(callbacks.receive);
      await rehearseDispute({
        ...await start("exchange", randomUUID()), stripe, stage, expectBuyerIntent: callbacks.expectBuyerIntent,
        async waitForDispute(id) {
          const notice = await waitFor(() => callbacks.dispute(id), signal);
          if (await notice.deliver() !== "DISPUTE_ALREADY_RECORDED") throw new Error("Dispute replay failed.");
          return notice.id;
        }
      });
    }
    if (scenario === "dispute") return;
    signal.throwIfAborted();
    // Do not let a late dispute for the exchange payment enter the direct
    // sale's separate store. Only the new Checkout session can recover it.
    const callbacks = signedEvents(secret, () => current);
    server.bind(callbacks.receive);
    const pepper = randomUUID();
    const restart = () => start("direct", pepper);
    await recoverHostedSale({
      ...await restart(), stripe, stage, restart,
      async openCheckout(url, id, session) {
        stage("public Checkout return and cancellation destinations");
        const expected = origin + "/?checkout=" + session.client_reference_id;
        if (session.id !== id || session.livemode !== false || session.url !== url ||
            session.success_url !== expected || session.cancel_url !== expected + "&cancelled=1")
          throw new Error("Incorrect return route.");
        callbacks.expectSession(id);
        stage("one-use invitation for the verified Checkout URL");
        const invitation = server.offer(session);
        await visit(origin + invitation, signal);
      },
      async waitForPayment() {
        return waitFor(callbacks.missed, signal, 500);
      },
      async waitForRedelivery(eventId) {
        await sleep(1300, undefined, { signal });
        callbacks.resume(eventId);
        try {
          await resend({ key, eventId, endpointId, signal });
        } catch {
          stage("manual resend unavailable, waiting for a signed Stripe retry");
        }
        return waitFor(callbacks.completed, signal, 150);
      }
    });
    stage("customer return over public HTTPS");
    await waitFor(server.returned, signal, 45);
  } finally {
    server.bind(undefined);
    try {
      await store?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

// A new tunnel can fail to publish DNS. Retry the route check only. Never
// repeat endpoint registration or a payment if the callback has started.
export async function withVerifiedTunnel(options, run, tunnel = withQuickTunnel, verify = verifyPublicRoute) {
  const { server, stage, signal, binary } = options;
  for (let attempt = 1; ; attempt++) {
    let verified = false;
    try {
      return await tunnel({ port: server.port, stage, signal, binary }, async origin => {
        stage("public DNS, HTTPS, private route isolation and signature rejection");
        await verify(origin, server.proof, signal, stage);
        signal.throwIfAborted();
        verified = true;
        return run(origin);
      });
    } catch (error) {
      if (verified || signal.aborted || attempt >= 3) throw error;
      stage("retrying public route before Stripe registration");
    }
  }
}

export async function publicTrial({
  env, stage, visit, signal = AbortSignal.timeout(15 * 60 * 1000), binary, scenario = "both"
}) {
  if (!["checkout", "dispute", "both"].includes(scenario) || typeof visit !== "function")
    throw new Error("Invalid ticket trial scenario.");
  stage("dedicated ticket sandbox and account permissions");
  const { key, account } = ticketCredentials(env);
  const stripe = new Stripe(key, { timeout: 15000, maxNetworkRetries: 1 });
  await verifyForwardingAccount(stripe, account);
  await execute(stripeCli, ["--version"], { timeout: 5000, env: { PATH: process.env.PATH } });
  const server = await gateway();
  try {
    await withVerifiedTunnel({ server, stage, signal, binary }, async origin => {
      await withTicketEndpoint({ origin, stripe, stage }, registration =>
        exercise({ ...registration, server, origin, stripe, key, signal, stage, visit, scenario }));
      stage("temporary Stripe endpoint removed");
    });
  } finally {
    server.close();
  }
}
