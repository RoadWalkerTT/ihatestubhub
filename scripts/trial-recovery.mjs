// The external path uses only disposable test companies, Stripe's named
// test methods and a separate listener. It never completes a hosted form.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { fixture, signedEvent, simulator, testSecret } from "./collection-fixture.mjs";
import { callbackPath, callbackSecret, callbacks, serve } from "./hosting-callbacks.mjs";
import { loadAccount, saveBook } from "./billing-store.mjs";
import { collector, sandboxProvider, verifyProvider, scope } from "./hosting-stripe.mjs";
import { consentService } from "./hosting-consent.mjs";

const venue = "venue";
const testMethods = {
  authentication: "pm_card_authenticationRequired",
  replacement: "pm_card_chargeCustomerFail",
  dispute: "pm_card_createDispute"
};
const args = process.argv.slice(2);
const external = args.length === 1 && args[0] === "--stripe-sandbox";
let stage = "preflight";

async function rehearse(scenario) {
  const sim = external ? null : simulator();
  stage = "sandbox credentials";
  const provider = external ? sandboxProvider() : sim.provider;
  const secret = external ? callbackSecret() : testSecret();
  const { stripe } = provider;
  stage = "sandbox account verification";
  await verifyProvider(provider);
  stage = scenario;
  await fixture(provider, async ({ file, locked, run, read, clock, set }) => {
    const {
      invoices: [invoice],
      plan,
      period
    } = await read("subscribe", venue, "community", "USD", "1900", "4", "7");
    const access = (fn) => locked(venue, (entry) => fn(loadAccount(file, entry)));
    const metadata = access(scope);
    const book = () => access((loaded) => loaded.book);
    const attempt = () => book().collection.attempts[invoice.id];
    const service = consentService(file, venue, locked, provider, "http://127.0.0.1:4526", clock);
    const actor = randomUUID();
    const act = (action, fields = {}) =>
      service.perform({ action, revision: service.view(actor).revision, ...fields }, actor, async () => {});
    let customer;
    provider.onTestCustomer = (id) => {
      customer = id;
    };
    const seen = new Set();
    const server = await serve(
      callbacks(file, venue, locked, provider, secret, (type, id) => {
        if (id === invoice.id) seen.add(type);
      }),
      external ? 4525 : 0
    );
    async function expectEvent(type, object) {
      stage = scenario + " / " + type;
      if (sim) {
        const event = signedEvent(provider, secret, object, type);
        const url = "http://127.0.0.1:" + server.address().port + callbackPath;
        const response = await fetch(url, {
          method: "POST",
          headers: { "stripe-signature": event.signature },
          body: event.body
        });
        assert.equal(response.status, 204);
      }
      if (external) {
        for (let i = 0; i < 60 && !seen.has(type); i++) await wait(1000);
      }
      assert.ok(seen.has(type));
      stage = scenario;
    }
    const remote = () => stripe.invoices.retrieve(attempt().remote);
    const invoices = async () => {
      const list = await stripe.invoices.list({ customer, limit: 2 });
      assert.ok(
        !list.has_more &&
          list.data.every(
            (row) =>
              row.customer === customer && row.livemode === false && row.metadata.project === metadata.project
          )
      );
      return list.data;
    };
    // Switch only the operator's synthetic test method in this temporary
    // fixture. A studio approval can never be created or edited this way.
    const useFixtureMethod = (method) =>
      access((loaded) => {
        assert.ok(!loaded.book.studio && loaded.book.collection.customer === customer);
        loaded.book.collection.method = method;
        saveBook(loaded, false);
      });
    try {
      if (scenario === "checkout") {
        service.initialize();
        const { redirect } = await act("setup");
        assert.equal(new URL(redirect).origin, "https://checkout.stripe.com");
        const pending = book().studio.pending;
        const session = await stripe.checkout.sessions.retrieve(pending.session, {
          expand: ["setup_intent.payment_method"]
        });
        assert.ok(
          session.customer === customer &&
            session.mode === "setup" &&
            session.livemode === false &&
            session.status === "open"
        );
        assert.ok(!(await service.preview(actor)).canApprove);
        await assert.rejects(act("approve", { accepted: true, plan, period }));
        assert.equal((await stripe.checkout.sessions.expire(pending.session)).status, "expired");
        await act("withdraw");
        assert.ok(!service.view(actor).enabled && !service.view(actor).pending);
        await run("billing-run");
        assert.equal((await invoices()).length, 0);
        return;
      }

      await run("collection-on", venue);
      const saved = book().collection.method;
      assert.ok(customer && book().collection.customer === customer);
      const method = await stripe.paymentMethods.attach(testMethods[scenario], { customer });
      assert.ok(
        method.livemode === false &&
          method.customer === customer &&
          method.type === "card" &&
          saved !== method.id
      );
      useFixtureMethod(method.id);
      if (sim)
        sim.state.outcome = { authentication: "action", replacement: "failed", dispute: "paid" }[scenario];
      await run("billing-run");
      if (scenario === "authentication") {
        assert.equal(attempt().status, "action_required");
        await expectEvent("invoice.payment_action_required", await remote());
        const client = collector(file, venue, locked, provider, clock);
        const [redirect] = await client.sync("authenticate", invoice.id);
        assert.equal(new URL(redirect).origin, "https://invoice.stripe.com");
        await run("collection-off", venue);
        await assert.rejects(client.sync("authenticate", invoice.id));
        await run("billing-run");
        assert.equal(attempt().number, 1);
        assert.equal((await remote()).amount_paid, 0);
        return;
      }
      if (scenario === "replacement") {
        assert.equal(attempt().status, "failed");
        await expectEvent("invoice.payment_failed", await remote());
        const first = attempt().remote;
        await run("billing-run");
        assert.equal(attempt().number, 1);
        useFixtureMethod(saved);
        if (sim) sim.state.outcome = "paid";
        await run("collection-retry", venue, invoice.id);
        assert.equal(attempt().remote, first);
        assert.equal(attempt().method, saved);
      }
      assert.equal(attempt().status, "paid");
      await expectEvent("invoice.paid", await remote());
      const payment_intent = attempt().intent;
      assert.ok(payment_intent);
      if (scenario === "replacement") {
        stage = "refund request";
        service.initialize();
        await act("request-refund", { invoice: invoice.id });
        assert.equal(attempt().refund, "requested");
        assert.equal((await stripe.refunds.list({ payment_intent })).data.length, 0);
        await run("collection-refund", venue, invoice.id);
        await expectEvent("refund.created", sim?.state.refunds[0]);
        await run("collection-sync", venue);
        await run("collection-refund", venue, invoice.id);
        const refunds = await stripe.refunds.list({ payment_intent });
        assert.ok(!refunds.has_more && refunds.data.length === 1);
        assert.equal(refunds.data[0].status, "succeeded");
        assert.equal(refunds.data[0].amount, 1900);
        assert.equal(attempt().refundedMinor, 1900);
      } else {
        if (sim)
          sim.state.disputes.push({
            id: "dp_trial",
            object: "dispute",
            livemode: false,
            amount: 1900,
            currency: "usd",
            payment_intent,
            status: "needs_response"
          });
        await expectEvent("charge.dispute.created", sim?.state.disputes[0]);
        stage = "verified dispute and collection pause";
        assert.equal(book().collection.enabled, false);
        await assert.rejects(run("collection-refund", venue, invoice.id));
        assert.equal((await stripe.refunds.list({ payment_intent })).data.length, 0);
        if (attempt().dispute === "unverified") {
          console.log("Verified the signed dispute opening, collection pause and blocked refund.");
          stage = "dispute details and closure (requires Stripe sandbox dispute read and write access)";
          throw new Error();
        }
        assert.equal(attempt().dispute, "needs_response");
        const disputes = await stripe.disputes.list({ payment_intent });
        const [dispute] = disputes.data;
        assert.ok(
          !disputes.has_more &&
            disputes.data.length === 1 &&
            dispute.livemode === false &&
            dispute.payment_intent === payment_intent &&
            dispute.amount === 1900 &&
            dispute.currency === "usd"
        );
        stage = "test dispute resolution";
        await stripe.disputes.update(dispute.id, {
          evidence: { uncategorized_text: "winning_evidence" },
          submit: true
        });
        await expectEvent("charge.dispute.closed", sim?.state.disputes[0]);
        assert.equal(attempt().dispute, "won");
        assert.equal(book().collection.enabled, false);
      }
      const now = new Date(clock());
      set(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 2));
      await run("billing-run");
      const rows = await invoices();
      assert.equal(rows.length, 1);
      assert.equal(rows[0].status, "paid");
    } finally {
      await new Promise((resolve) => server.close(resolve));
      if (customer) {
        const previous = stage;
        stage = scenario + " cleanup";
        const owner = await stripe.customers.retrieve(customer);
        assert.ok(
          owner.id === customer &&
            owner.livemode === false &&
            owner.metadata.project === metadata.project &&
            owner.metadata.purpose === metadata.purpose
        );
        try {
          const session = book().studio?.pending?.session;
          if (session && (await stripe.checkout.sessions.retrieve(session)).status === "open")
            await stripe.checkout.sessions.expire(session);
          for (const row of await invoices()) {
            if (row.status === "open")
              assert.equal((await stripe.invoices.voidInvoice(row.id)).status, "void");
          }
        } finally {
          assert.equal((await stripe.customers.del(customer)).deleted, true);
        }
        stage = previous;
      }
    }
  });
}
try {
  if (args.length && !external) throw new Error();
  for (const scenario of ["checkout", "replacement", "authentication", "dispute"]) {
    await rehearse(scenario);
    console.log(
      (external ? "Stripe sandbox" : "Local simulation") + " passed " + scenario + " and customer cleanup."
    );
  }
  console.log("Hosted form submission and bank challenge completion require a separate interactive trial.");
} catch {
  if (stage === "preflight") console.error("Usage: npm run trial:recovery [-- --stripe-sandbox]");
  else if (stage === "sandbox credentials")
    console.error(
      "Check the dedicated hosting test key, account ID and webhook secret. No provider was contacted."
    );
  else
    console.error(
      "Recovery trial incomplete at " +
        stage +
        (external
          ? ". Inspect sandbox activity and callback forwarding before retrying."
          : ". Check the local listener and fixture.")
    );
  process.exitCode = 1;
}
