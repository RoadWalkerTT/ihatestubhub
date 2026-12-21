// CLI defaults to injected Stripe SDK transport and loopback HTTP. External
// test mode requires both an explicit flag and separate hosting credentials.
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { callbacks, callbackPath, callbackSecret, serve } from "./hosting-callbacks.mjs";
import { sandboxProvider, verifyProvider } from "./hosting-stripe.mjs";
import { fixture, signedEvent, simulator, testSecret } from "./collection-fixture.mjs";
import { loadAccount } from "./billing-store.mjs";

async function trial(external) {
  const simulated = external ? null : simulator();
  const provider = external ? sandboxProvider() : simulated.provider;
  const secret = external ? callbackSecret() : testSecret();
  let customer;
  provider.onTestCustomer = (id) => {
    customer = id;
  };
  await verifyProvider(provider);
  await fixture(provider, async ({ run, read, file, locked, clock, set }) => {
    const seen = new Set();
    const handler = callbacks(file, "venue", locked, provider, secret, (type, id, status) => {
      if (type === "invoice.paid" && status === "paid") seen.add(id);
    });
    const server = await serve(handler, external ? 4525 : 0);
    const command = (name, ...args) => read(name, "venue", ...args);
    const post = async (event) => {
      const url = "http://127.0.0.1:" + server.address().port + callbackPath;
      const response = await fetch(url, {
        method: "POST",
        headers: { "stripe-signature": event.signature },
        body: event.body
      });
      return response.status;
    };
    try {
      const {
        invoices: [first]
      } = await command("subscribe", "community", "USD", "1900", "4", "0");
      await run("collection-on", "venue");
      if (simulated) simulated.state.outcome = "processing";
      await run("billing-run");
      if (simulated) {
        const { state } = simulated;
        const row = state.invoices[0];
        const stale = signedEvent(provider, secret, row, "invoice.payment_failed");
        assert.equal((await command("account")).status, "past_due");
        const paid = signedEvent(provider, secret, { ...row, status: "paid" });
        assert.equal(await post({ ...paid, body: paid.body + " " }), 400);
        assert.equal(await post(paid), 204);
        assert.equal((await command("account")).status, "past_due");
        state.finish(row, "paid");
        const confirmed = signedEvent(provider, secret, row);
        for (const event of [confirmed, confirmed, stale]) assert.equal(await post(event), 204);
      } else {
        for (let i = 0; i < 60 && !seen.has(first.id); i++) await sleep(1000);
      }
      assert.ok(seen.has(first.id));
      const paid = await command("account");
      assert.equal(paid.status, "active");
      assert.equal(paid.invoices[0].collection, "paid");
      await run("billing-run");
      if (simulated) {
        const now = new Date(clock());
        set(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
        simulated.state.outcome = "failed";
        await run("billing-run");
        const declined = (await command("account")).invoices[1];
        assert.equal(declined.collection, "failed");
        simulated.state.outcome = "paid";
        await run("billing-run");
        assert.equal(simulated.payments().length, 2);
        await run("collection-retry", "venue", declined.id);
        assert.equal((await command("account")).invoices[1].collection, "paid");
        assert.equal(simulated.payments().length, 3);
      }
      const before = await command("cancel-plan");
      assert.equal(before.sandboxCollection, "disabled");
      const current = new Date(clock());
      set(Date.UTC(current.getUTCFullYear(), current.getUTCMonth() + 1, 1));
      await run("billing-run");
      const after = await command("bill");
      assert.equal(after.status, "canceled");
      assert.deepEqual(after.invoices, before.invoices);
      // Compare both ledgers after the repeat run and next-month cancellation.
      assert.ok(customer);
      const remote = await provider.stripe.invoices.list({ customer, limit: 3 });
      assert.equal(remote.has_more, false);
      assert.equal(remote.data.length, external ? 1 : 2);
      assert.equal(remote.data.length, after.invoices.length);
      for (const local of after.invoices) {
        const matches = remote.data.filter((row) => row.metadata?.invoice === local.id);
        assert.equal(matches.length, 1);
        const [row] = matches;
        assert.equal(row.livemode, false);
        assert.equal(row.customer, customer);
        assert.equal(row.status, "paid");
        assert.equal(row.currency, "usd");
        assert.equal(row.amount_paid, 1900);
      }
    } finally {
      await new Promise((resolve) => server.close(resolve));
      if (external && customer) {
        const { account } = locked("venue", (entry) => loadAccount(file, entry));
        const owner = await provider.stripe.customers.retrieve(customer);
        if (owner.livemode !== false || owner.id !== customer || owner.metadata?.project !== account.project)
          throw new Error();
        await provider.stripe.customers.del(customer);
      }
    }
  });
}

const args = process.argv.slice(2);
const external = args.length === 1 && args[0] === "--stripe-sandbox";
try {
  if (args.length && !external) throw new Error();
  await trial(external);
  console.log(
    external
      ? "Hosting Stripe sandbox passed. Verified the test payment, signed callback and cancellation."
      : "Local hosting collection passed. Verified signed callbacks, duplicates, delayed failure, decline, recovery and cancellation. No provider was contacted."
  );
} catch {
  console.error(
    external
      ? "Hosting sandbox not verified. Check dedicated test credentials, account ID, loopback forwarding and callback secret. Inspect the sandbox before retrying."
      : "Local collection trial failed. Run npm test and check the local listener. The only optional flag is --stripe-sandbox."
  );
  process.exitCode = 1;
}
