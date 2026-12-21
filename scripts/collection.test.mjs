import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { writePrivate } from "./company-stack.mjs";
import { callbackSecret, callbacks } from "./hosting-callbacks.mjs";
import { sandboxProvider } from "./hosting-stripe.mjs";
import { fixture, signedEvent, simulator, testSecret } from "./collection-fixture.mjs";

const plan = ["small", "USD", "1900", "4", "0"];
const start = Date.UTC(2029, 0, 15);
const month = (number) => Date.UTC(2029, number, 1);
async function pilot(action) {
  const mock = simulator();
  await fixture(mock.provider, async (context) => {
    context.set(start);
    const {
      invoices: [invoice]
    } = await context.read("subscribe", "venue", ...plan);
    await context.run("collection-on", "venue");
    const report = () => context.read("account", "venue");
    await action({ ...mock, ...context, invoice, report });
  });
}

test("only a separate hosting test configuration is accepted, without ticket credential fallbacks", () => {
  const key = "sk_test_" + randomUUID().replaceAll("-", "");
  const secret = testSecret();
  const env = {
    HOSTING_STRIPE_TEST_KEY: key,
    HOSTING_STRIPE_ACCOUNT_ID: "acct_sandbox",
    HOSTING_STRIPE_WEBHOOK_SECRET: secret
  };
  assert.equal(sandboxProvider(env).accountId, env.HOSTING_STRIPE_ACCOUNT_ID);
  const temporary = key.replace("sk_test_", "rkcs_test_");
  assert.equal(
    sandboxProvider({ ...env, HOSTING_STRIPE_TEST_KEY: temporary }).accountId,
    env.HOSTING_STRIPE_ACCOUNT_ID
  );
  assert.equal(callbackSecret(env), secret);
  for (const change of [
    { HOSTING_STRIPE_TEST_KEY: key.replace("_test_", "_live_") },
    { HOSTING_STRIPE_TEST_KEY: temporary.replace("_test_", "_live_") },
    { HOSTING_STRIPE_TEST_KEY: temporary, STRIPE_SECRET_KEY: temporary },
    { HOSTING_STRIPE_TEST_KEY: key.replace("sk_test_", "pk_test_") },
    { STRIPE_SECRET_KEY: key },
    { PILOT_STRIPE_TEST_KEY: key },
    { HOSTING_STRIPE_ACCOUNT_ID: "wrong" },
    { HOSTING_STRIPE_TEST_KEY: undefined, STRIPE_SECRET_KEY: key }
  ])
    assert.throws(() => sandboxProvider({ ...env, ...change }), /Unverified/);
  assert.throws(() => callbackSecret({ ...env, STRIPE_WEBHOOK_SECRET: secret }), /Separate/);
  assert.throws(() => callbackSecret({ STRIPE_WEBHOOK_SECRET: secret }), /Separate/);
});

test("normal companies, suspended routes, live mode and mismatched accounts cannot enroll", async () => {
  for (const scenario of ["normal", "suspended", "live", "mismatch"]) {
    const { provider, state } = simulator();
    await fixture(
      provider,
      async ({ run, read }) => {
        await run("subscribe", "venue", ...plan);
        if (scenario === "suspended") await run("suspend", "venue");
        if (scenario === "live") state.livemode = true;
        if (scenario === "mismatch") state.accountId = "acct_other";
        await assert.rejects(run("collection-on", "venue"), /Sandbox collection incomplete/);
        assert.ok(
          state.requests.every((req) => ["account", "payment_methods/pm_card_visa"].includes(req.path))
        );
        assert.equal((await read("account", "venue")).sandboxCollection, undefined);
      },
      scenario === "normal" ? "venue.example.invalid" : "venue.sandbox.invalid"
    );
  }
});

test("sandbox preflight checks the unattached test method before writes without balance access", async () => {
  const { provider, state } = simulator();
  await fixture(provider, async ({ run }) => {
    await run("subscribe", "venue", ...plan);
    for (const invalid of [
      { livemode: undefined },
      { object: "customer" },
      { type: "bank_account" },
      { card: null },
      { customer: "cus_other" }
    ]) {
      state.method = invalid;
      await assert.rejects(run("collection-on", "venue"), /Sandbox collection incomplete/);
    }
    assert.ok(state.requests.every(({ path }) => ["account", "payment_methods/pm_card_visa"].includes(path)));
    state.method = {};
    await run("collection-on", "venue");
    const setup = state.requests.find(({ path }) => path === "setup_intents").data;
    assert.equal(setup.get("payment_method"), "pm_card_visa");
    assert.equal(setup.get("automatic_payment_methods[enabled]"), "true");
    assert.equal(setup.get("automatic_payment_methods[allow_redirects]"), "never");
    assert.ok(![...setup.keys()].some((key) => key.startsWith("payment_method_types")));
    assert.ok(state.requests.every(({ path }) => path !== "balance"));
  });
});

test("automatic renewal collects only the current approved month, preserving private state and open arrears", async () => {
  await pilot(async ({ run, state, payments, set, report, ledger, file }) => {
    const registry = readFileSync(file, "utf8");
    await run("billing-run");
    await run("billing-run");
    set(month(3));
    await run("billing-run");
    const account = await report();
    assert.deepEqual(
      account.invoices.map((row) => row.collection),
      ["paid", "manual", "manual", "paid"]
    );
    assert.equal(account.status, "past_due");
    assert.equal(payments().length, 2);
    assert.equal(state.invoices.length, 2);
    assert.equal(new Set(payments().map((row) => row.key)).size, 2);
    for (const { data } of payments()) {
      assert.equal(data.get("off_session"), "true");
      assert.equal(data.get("payment_method"), "pm_sandbox");
    }
    for (const row of state.invoices) {
      assert.equal(row.default_payment_method, "pm_sandbox");
      assert.equal(row.auto_advance, false);
      assert.equal(row.total, 1900);
      assert.equal(row.metadata.company, "venue");
    }
    assert.equal(readFileSync(file, "utf8"), registry);
    assert.doesNotMatch(readFileSync(ledger, "utf8"), /cus_sandbox|pm_sandbox|in_sandbox|collection|acct_/);
    assert.doesNotMatch(JSON.stringify(account), /cus_sandbox|pm_sandbox|in_sandbox|acct_/);
  });
});

test("after a lost reply and restart, sync verifies the paid invoice without submitting a second charge", async () => {
  await pilot(async ({ run, invoice, state, payments, ledger, report }) => {
    state.disconnect = true;
    await assert.rejects(run("billing-run"), /Billing incomplete/);
    assert.equal((await report()).invoices[0].collection, "submitted");
    for (const command of ["settle", "void-invoice", "reconcile"])
      await assert.rejects(run(command, "venue", invoice.id), /Provider-managed/);
    unlinkSync(ledger);
    await run("billing-restore", "venue");
    state.unavailable = false;
    await run("collection-sync", "venue");
    await run("billing-run");
    assert.equal(payments().length, 1);
    assert.equal((await report()).status, "active");
    assert.equal(state.invoices.length, 1);
  });
});

test("a decline needs explicit retry on the original invoice, and release permits manual reconciliation", async () => {
  await pilot(async ({ run, invoice, state, payments, report, set }) => {
    state.outcome = "failed";
    await run("billing-run");
    await run("billing-run");
    assert.equal(payments().length, 1);
    assert.equal((await report()).invoices[0].collection, "failed");
    state.outcome = "paid";
    await run("collection-retry", "venue", invoice.id);
    await run("collection-retry", "venue", invoice.id);
    assert.equal(state.invoices.length, 1);
    assert.equal(payments().length, 2);
    assert.notEqual(payments()[0].key, payments()[1].key);
    assert.equal((await report()).status, "active");
    set(month(1));
    state.outcome = "failed";
    await run("billing-run");
    const second = (await report()).invoices[1];
    await run("collection-off", "venue");
    await assert.rejects(run("collection-retry", "venue", second.id), /incomplete/);
    await run("collection-release", "venue", second.id);
    assert.equal(state.invoices[1].status, "void");
    await run("settle", "venue", second.id);
    assert.equal((await report()).invoices[1].status, "paid");
    assert.equal(payments().length, 3);
  });
});

test("consent is rechecked before payment and a changed plan cannot silently renew", async () => {
  await pilot(async ({ run, state, payments, invoice, report, set }) => {
    state.onFinalize = () => run("collection-off", "venue");
    await assert.rejects(run("billing-run"), /Billing incomplete/);
    assert.equal(payments().length, 0);
    await run("collection-release", "venue", invoice.id);
    await run("collection-on", "venue");
    await run("change-plan", "venue", "large", "USD", "4400", "8", "1");
    await assert.rejects(run("collection-on", "venue"), /incomplete/);
    set(month(1));
    await run("billing-run");
    assert.equal((await report()).sandboxCollection, "disabled");
    assert.equal(payments().length, 0);
    state.onFinalize = null;
    await run("collection-on", "venue");
    await run("billing-run");
    assert.equal(state.invoices[1].total, 4400);
    await run("cancel-plan", "venue");
    await assert.rejects(run("collection-on", "venue"), /incomplete/);
    set(month(2));
    await run("billing-run");
    assert.equal((await report()).status, "canceled");
    await run("subscribe", "venue", "large", "USD", "4400", "8", "1");
    await run("billing-run");
    assert.equal((await report()).sandboxCollection, "disabled");
    assert.equal(payments().length, 1);
  });
});

test("invalid invoice ownership, currency, live mode, wrong totals and out-of-band payments never settle", async () => {
  await pilot(async ({ run, state, payments, report }) => {
    state.outcome = "processing";
    await run("billing-run");
    const row = state.invoices[0];
    state.finish(row, "paid");
    const valid = structuredClone(row);
    for (const patch of [
      { customer: "cus_other" },
      { currency: "eur" },
      { amount_paid: 1 },
      { total: 5000 },
      { livemode: true },
      { metadata: { ...valid.metadata, project: "other" } },
      { transfer_data: { destination: "acct_other" } }
    ]) {
      Object.assign(row, valid, patch);
      await assert.rejects(run("collection-sync", "venue"), /incomplete/);
      assert.equal((await report()).status, "past_due");
    }
    Object.assign(row, valid, { transfer_data: null });
    state.noPayment = true;
    await assert.rejects(run("collection-sync", "venue"), /incomplete/);
    state.noPayment = false;
    state.intents.get("pi_" + row.id).amount_received = 25;
    await assert.rejects(run("collection-sync", "venue"), /incomplete/);
    assert.equal((await report()).status, "past_due");
    assert.equal(payments().length, 1);
  });
});

test("signed hosting callbacks re-read the provider, ignore unrelated events and tolerate replay and delayed failure", async () => {
  await pilot(async ({ run, state, report, payments, provider, file, locked }) => {
    state.outcome = "processing";
    await run("billing-run");
    const row = state.invoices[0];
    const secret = testSecret();
    const handle = callbacks(file, "venue", locked, provider, secret);
    const send = (event) => handle(Buffer.from(event.body), event.signature);
    const signed = (type, change = {}, extra = {}) =>
      signedEvent(provider, secret, { ...row, ...change }, type, extra);
    const late = signed("invoice.payment_failed");
    const early = signed("invoice.paid", { status: "paid" });
    assert.equal(await send(signedEvent(provider, testSecret(), row)), 400);
    assert.equal(await send({ ...early, body: early.body + " " }), 400);
    assert.equal(await send(signed("invoice.paid", {}, { livemode: true })), 400);
    assert.equal(await send(signed("invoice.paid", {}, { account: "acct_unrelated" })), 400);
    assert.equal(await send(signed("invoice.paid", { customer: "cus_other" })), 204);
    assert.equal(await send(signed("invoice.paid", { id: "in_other" })), 204);
    assert.equal(await send(early), 204);
    assert.equal((await report()).status, "past_due");
    state.finish(row, "paid");
    state.unavailable = true;
    assert.equal(await send(early), 503);
    state.unavailable = false;
    assert.equal(await send(early), 204);
    const after = await report();
    assert.equal(after.status, "active");
    assert.equal(await send(early), 204);
    assert.equal(await send(late), 204);
    assert.deepEqual(await report(), after);
    assert.equal(payments().length, 1);
  });
});

test("whole TWD converts to provider hundredths while JPY stays in whole units", async () => {
  for (const [currency, expected] of [
    ["TWD", 190000],
    ["JPY", 1900]
  ]) {
    const { provider, state } = simulator();
    await fixture(provider, async ({ run, read }) => {
      await run("subscribe", "venue", "small", currency, "1900", "4", "0");
      await run("collection-on", "venue");
      await run("billing-run");
      assert.equal(state.invoices[0].total, expected);
      const [invoice] = (await read("account", "venue")).invoices;
      assert.equal(invoice.status, "paid");
      assert.equal(invoice.amountMinor, 1900);
      assert.equal(invoice.currency, currency);
    });
  }
});

test("pending charges block manual mail, and previously mailed invoices stay manual", async (t) => {
  const relay = t.mock.method(globalThis, "fetch", async () => new Response());
  await pilot(async ({ dir, run, state, set, invoice, payments, report }) => {
    writePrivate(join(dir, "billing-delivery.private.json"), {
      company: "venue",
      recipient: randomUUID() + "@example.invalid",
      url: "https://relay.example.invalid/send",
      token: randomUUID()
    });
    state.outcome = "processing";
    await run("billing-run");
    await run("deliver", "venue");
    assert.equal(relay.mock.callCount(), 0);
    state.finish(state.invoices[0], "failed");
    await run("billing-run");
    assert.equal(relay.mock.callCount(), 0);
    await run("collection-release", "venue", invoice.id);
    await run("deliver", "venue");
    assert.equal(relay.mock.callCount(), 1);
    set(month(1));
    await run("bill", "venue");
    await run("deliver", "venue");
    assert.equal(relay.mock.callCount(), 2);
    await run("billing-run");
    assert.equal((await report()).invoices[1].collection, "manual");
    assert.equal(payments().length, 1);
  });
});

test("a lost request needs an explicit retry with the original payment key", async () => {
  await pilot(async ({ run, state, invoice, report, payments }) => {
    state.beforeSubmission = true;
    await run("billing-run");
    state.beforeSubmission = false;
    await run("billing-run");
    assert.equal((await report()).invoices[0].collection, "submitted");
    assert.equal(payments().length, 1);
    await run("collection-retry", "venue", invoice.id);
    assert.equal((await report()).invoices[0].collection, "paid");
    assert.equal(payments().length, 2);
    assert.ok(payments()[0].key);
    assert.equal(payments()[0].key, payments()[1].key);
  });
});

test("recheck a previous decline before retrying or releasing an in-flight payment", async () => {
  await pilot(async ({ run, state, invoice, report, payments }) => {
    state.outcome = "failed";
    await run("billing-run");
    assert.equal((await report()).invoices[0].collection, "failed");
    const row = state.invoices[0];
    for (const status of ["processing", "requires_action"]) {
      state.intents.get("pi_" + row.id).status = status;
      for (const command of ["collection-retry", "collection-release"])
        await assert.rejects(run(command, "venue", invoice.id), /incomplete/);
    }
    await run("cancel-plan", "venue");
    state.finish(row, "paid");
    await run("billing-run");
    assert.equal((await report()).invoices[0].collection, "paid");
    assert.equal((await report()).sandboxCollection, "disabled");
    assert.equal(payments().length, 1);
  });
});
