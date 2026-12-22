// A loopback exercise with genuine Stripe test callbacks. The deployed HTTPS
// pilot has its own preflight and must still pass independently.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import Stripe from "stripe";
import { DefaultIdentityAdapter } from "../apps/api/dist/adapters/identity.js";
import { StripePaymentAdapter } from "../apps/api/dist/adapters/payment.js";
import { createApp } from "../apps/api/dist/app.js";
import { createDatabase } from "../apps/api/dist/db/client.js";
import { ProviderPilot } from "../apps/api/dist/services/provider-pilot.js";
import { verifyStripeWebhookSignature } from "../apps/api/dist/services/webhook.service.js";
import { pilotId } from "./company-stack.mjs";
import { verifyForwardedStripe, verifyForwardingAccount } from "./provider-checks.mjs";
import { forwardTicketEvents } from "./stripe-sandbox.mjs";
import { recoverAuto } from "./ticket-auto-recovery.mjs";
import { recoverCheckout } from "./ticket-recovery.mjs";

const origin = "https://ticket-pilot.example.invalid";
const path = "/companies/" + pilotId + "/webhooks/stripe";

export function ticketCredentials(env) {
  const account = env.TICKET_TRIAL_ACCOUNT_ID;
  const key = env.TICKET_TRIAL_TEST_KEY;
  const otherKeys = [
    env.STRIPE_SECRET_KEY, env.PILOT_STRIPE_SECRET_KEY, env.HOSTING_STRIPE_TEST_KEY, env.PILOT_STRIPE_TEST_KEY
  ];
  if (
    !/^acct_[a-zA-Z0-9]+$/.test(account) || !/^(?:sk|rk|rkcs)_test_[a-zA-Z0-9]{16,}$/.test(key) ||
    otherKeys.includes(key) || account === env.HOSTING_STRIPE_ACCOUNT_ID
  ) throw new Error("Dedicated ticket sandbox required.");
  return { account, key };
}

async function until(read) {
  const deadline = Date.now() + 120000;
  do {
    const result = await read();
    if (result) return result;
    await sleep(1000);
  } while (Date.now() < deadline);
  throw new Error("Missing signed event.");
}

// Hold only expected expiries and the seller refund. Replays use the original
// bytes and signature against whichever application instance is now running.
export function collector(open, secret) {
  const expiries = new Map(), refunds = new Map();
  return {
    expiries, refunds,
    async accept(body, signature) {
      if (!verifyStripeWebhookSignature(body, signature, secret())) return 400;
      const event = JSON.parse(body);
      if (event.livemode !== false || event.account || event.context) return 400;
      const object = event.data.object;
      const deliver = async () => {
        const response = await open().app.request(path, {
          method: "POST", body, headers: { "stripe-signature": signature, "content-type": "application/json" }
        });
        assert.equal(response.status, 200);
        return (await response.json()).action;
      };
      if (event.type === "checkout.session.expired" && expiries.has(object.id)) {
        expiries.set(object.id, deliver);
      } else if (event.type === "refund.created" && /^exchange-refund:(?!pilot_)/.test(object.metadata?.settlement)) {
        refunds.set(object.id, deliver);
      } else {
        assert.equal(await deliver(), "PILOT_RECEIVED");
      }
      return 200;
    }
  };
}

export async function runTicketSandbox(env, stage) {
  stage("dedicated ticket sandbox and test card access");
  const { key, account } = ticketCredentials(env);
  const stripe = new Stripe(key, { timeout: 15000, maxNetworkRetries: 1 });
  await verifyForwardingAccount(stripe, account);
  const adapter = new StripePaymentAdapter(key, origin);
  assert.equal(adapter.stripeLiveMode, false);
  const received = new Set();
  const pilot = new ProviderPilot(origin, {
    async remember(id) { received.add(id); },
    async received(ids) { return ids.map(id => received.has(id)); }
  }, adapter.pilotDisputeRun.bind(adapter));
  let current, listener, store;
  const open = () => current;
  const sink = collector(open, () => listener.secret);
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== "POST" || req.url !== path || !listener) return res.writeHead(404).end();
      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 1048576) return res.writeHead(413).end();
      }
      res.writeHead(await sink.accept(body, req.headers["stripe-signature"])).end();
    } catch {
      res.writeHead(400).end();
    }
  });
  const dir = await mkdtemp(join(tmpdir(), "tickets-trial-"));
  try {
    stage("Stripe CLI loopback forwarding");
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    listener = await forwardTicketEvents(server.address().port, key);
    for (const check of ["probe", "direct", "auto"]) {
      const pepper = randomUUID();
      const restart = async () => {
        await store?.close();
        store = undefined;
        store = await createDatabase({ companyId: pilotId, pgliteDataDir: join(dir, check) });
        const { db } = store;
        current = { db, ...createApp({
          db, identityAdapter: new DefaultIdentityAdapter(pepper), paymentAdapter: adapter,
          webhookSecret: listener.secret, demoSandboxMode: false, pilot
        }) };
        return current;
      };
      await restart();
      if (check === "probe") {
        stage("test Checkout, payment, refund and dispute creation");
        const proof = await verifyForwardedStripe(stripe, account);
        stage("signed expiry, refund and dispute receipts");
        await until(async () => {
          const { expiry, refund, dispute } = await pilot.receipts(proof);
          return expiry && refund && dispute;
        });
        stage("all three signed receipts verified");
      } else if (check === "direct") {
        await recoverCheckout({
          open, restart, stage,
          async expire({ sessionId }) {
            sink.expiries.set(sessionId, null);
            await stripe.checkout.sessions.expire(sessionId);
            return until(() => sink.expiries.get(sessionId));
          }
        });
        stage("direct ticket expiry, restart and signed replay verified");
      } else if (check === "auto") {
        await recoverAuto({
          ...current, stripe, restart, stage,
          async verifyRefund(id) {
            stage("signed seller refund and replay");
            const deliver = await until(() => sink.refunds.get(id));
            for (let i = 0; i < 2; i++) assert.equal(await deliver(), "REFUND_CHECKED");
          }
        });
      }
    }
  } finally {
    listener?.stop();
    server.close();
    server.closeAllConnections();
    try {
      await store?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
