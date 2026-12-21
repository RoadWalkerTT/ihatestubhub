// The operator controls Stripe's hosted pages. This runner only observes
// the local studio, verified provider records and signed invoice events.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { serve as serveAPI } from "@hono/node-server";
import { parseSiteConfig } from "@ihatestubhub/core";
import { createApp } from "../apps/api/dist/app.js";
import { createDatabase } from "../apps/api/dist/db/client.js";
import { provisionOperator } from "../apps/api/dist/services/staff.service.js";
import { DefaultIdentityAdapter } from "../apps/api/dist/adapters/identity.js";
import { MockPaymentAdapter } from "../apps/api/dist/adapters/payment.js";
import { fixture } from "./collection-fixture.mjs";
import { studioServer, studioWeb } from "./collection-studio.mjs";
import { callbacks, serve } from "./hosting-callbacks.mjs";
import { testScope, scope } from "./hosting-stripe.mjs";
import {
  checkApproval,
  checkBeforeBilling,
  checkWithdrawal,
  cleanupTrial,
  trialInvoices,
  verifyChallenge
} from "./hosted-checks.mjs";

export const origin = "http://127.0.0.1:4526";
export const login = "admin@example.invalid";
const id = "venue";

export async function hostedTrial({ provider, forward }, { stage, step, deliverCode, signal }) {
  // Production OTP handling prevents the API from returning a preview code.
  assert.equal(process.env.NODE_ENV, "production");
  const { stripe } = provider;
  stage("temporary organizer API");
  const database = await createDatabase({ companyId: id });
  const { db } = database;
  let app;
  const nonce = randomUUID();
  const api = serveAPI({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) =>
      new URL(req.url).pathname === "/companies/venue/trial-ready"
        ? new Response(nonce)
        : app
          ? app.fetch(req)
          : new Response(null, { status: 503 })
  });
  try {
    await once(api, "listening");
    await fixture(provider, exercise, "venue.sandbox.invalid", "http://127.0.0.1:" + api.address().port);
  } finally {
    api.close();
    await database.close();
  }

  async function exercise({ file, ledger, locked, run, read, clock, set }) {
    const {
      invoices: [invoice]
    } = await read("subscribe", id, "community", "USD", "1900", "4", "7");
    const load = () => locked(id, (entry) => testScope(file, entry));
    const book = () => load().book;
    const attempt = () => book().collection?.attempts[invoice.id];
    const metadata = scope(load());
    app = createApp({
      db,
      siteDefaults: parseSiteConfig(),
      hosting: { project: metadata.project, file: ledger },
      identityAdapter: new DefaultIdentityAdapter(randomUUID()),
      paymentAdapter: new MockPaymentAdapter(),
      webhookSecret: randomUUID(),
      deliverCode: async (address, code) => {
        assert.equal(address, login);
        await deliverCode(code);
      }
    }).app;
    await provisionOperator(db, login, "ORGANIZER_ADMIN");
    const seen = new Set();
    let customer, studio, web, receiver, handler, forwarding;
    let authenticatedLink = false;
    provider.onTestCustomer = (value) => {
      customer = value;
    };
    async function until(predicate, seconds = 900) {
      const deadline = Date.now() + seconds * 1000;
      while (true) {
        signal.throwIfAborted();
        if (web.exitCode !== null || web.signalCode !== null) {
          stage("local studio exited");
          throw new Error();
        }
        if (Date.now() >= deadline) throw new DOMException("Step expired", "TimeoutError");
        if (await predicate()) return;
        await sleep(350, undefined, { signal });
      }
    }
    try {
      stage("private studio startup (check the web build and port 4526)");
      studio = await studioServer(file, id, locked, provider, clock, (local) => {
        if (local === invoice.id) authenticatedLink = true;
      });
      web = studioWeb(studio);
      await until(async () => {
        try {
          const response = await fetch(origin + "/api-proxy/trial-ready", {
            redirect: "error",
            signal: AbortSignal.timeout(2000)
          });
          return response.ok && (await response.text()) === nonce;
        } catch {
          return false;
        }
      }, 25);

      stage("Stripe CLI forwarding");
      receiver = await serve((...args) => (handler ? handler(...args) : 503), 0);
      forwarding = await forward(receiver.address().port);
      handler = callbacks(file, id, locked, provider, forwarding.secret, (type, local) => {
        if (local === invoice.id) seen.add(type);
      });

      stage("organizer sign-in and first approval");
      await step("grant");
      await until(() => book().studio.history.length > 0);
      checkApproval(book(), false, stage);

      stage("waiting for the organizer to approve the new card");
      await step("replace");
      await until(() => book().studio.history.length > 1);
      await checkBeforeBilling(stripe, customer, metadata, book(), stage);

      stage("billing the replacement card");
      signal.throwIfAborted();
      await run("billing-run");
      stage("expected authentication request on the replacement card");
      assert.equal(attempt().status, "action_required");
      assert.equal(attempt().method, book().collection.method);
      stage("signed invoice.payment_action_required");
      await step("submitted");
      await until(() => seen.has("invoice.payment_action_required"), 60);

      stage("opening the hosted invoice from Hosting");
      await step("authenticate");
      await until(() => authenticatedLink);
      stage("hosted authentication and signed invoice.paid");
      await until(() => seen.has("invoice.paid") && attempt().status === "paid");
      const paid = attempt();
      await verifyChallenge(stripe, customer, paid, stage);

      stage("organizer withdrawal");
      await step("withdraw");
      await until(() => !book().collection.enabled);
      checkWithdrawal(book(), invoice.id);

      stage("next renewal after withdrawal");
      const now = new Date(clock());
      set(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 2));
      await run("billing-run");
      checkWithdrawal(book(), invoice.id);
      assert.deepEqual(attempt(), paid);
      const rows = await trialInvoices(stripe, customer, metadata);
      assert.ok(
        rows.length === 1 &&
          rows[0].id === paid.remote &&
          rows[0].status === "paid" &&
          rows[0].amount_paid === 1900 &&
          rows[0].currency === "usd"
      );
    } finally {
      if (web && web.exitCode === null && web.signalCode === null) {
        web.kill("SIGTERM");
        await once(web, "exit");
      }
      if (studio) await new Promise((resolve) => studio.server.close(resolve));
      forwarding?.stop();
      if (receiver) await new Promise((resolve) => receiver.close(resolve));
      if (customer) {
        const previous = stage("test customer cleanup");
        await cleanupTrial(stripe, customer, metadata, book().studio.pending);
        stage(previous);
      }
    }
  }
}
