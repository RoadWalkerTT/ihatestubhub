import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { PassThrough } from "node:stream";
import { join } from "node:path";
import test from "node:test";
import { writePrivate } from "./company-stack.mjs";
import { callbackSecret, callbacks } from "./hosting-callbacks.mjs";
import { consentService } from "./hosting-consent.mjs";
import { loadAccount } from "./billing-store.mjs";
import { sandboxProvider } from "./hosting-stripe.mjs";
import { connectDispute, connectHosted, forwardDispute } from "./stripe-sandbox.mjs";
import {
  checkApproval,
  checkBeforeBilling,
  checkWithdrawal,
  cleanupTrial,
  failureCategory,
  verifyChallenge
} from "./hosted-checks.mjs";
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
  const restricted = key.replace("sk_test_", "rk_test_");
  assert.equal(
    sandboxProvider({ ...env, HOSTING_STRIPE_TEST_KEY: restricted }).accountId,
    env.HOSTING_STRIPE_ACCOUNT_ID
  );
  assert.equal(
    sandboxProvider({ ...env, HOSTING_STRIPE_TEST_KEY: temporary }).accountId,
    env.HOSTING_STRIPE_ACCOUNT_ID
  );
  assert.equal(callbackSecret(env), secret);
  for (const change of [
    { HOSTING_STRIPE_TEST_KEY: key.replace("_test_", "_live_") },
    { HOSTING_STRIPE_TEST_KEY: temporary.replace("_test_", "_live_") },
    { HOSTING_STRIPE_TEST_KEY: restricted.replace("_test_", "_live_") },
    { HOSTING_STRIPE_TEST_KEY: restricted, PILOT_STRIPE_TEST_KEY: restricted },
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

test("hosted organizer trial verifies the account before confirmation and declines by default", async () => {
  for (const choice of ["", "yes", "TEST", "mismatch", "live"]) {
    const { provider, state } = simulator();
    const answers = [provider.accountId, "fixture", choice];
    if (choice === "mismatch") state.accountId = "acct_other";
    if (choice === "live") state.livemode = true;
    const connect = () =>
      connectHosted(
        () => {},
        async () => answers.shift(),
        () => provider
      );
    if (choice === "mismatch" || choice === "live") {
      await assert.rejects(connect());
      assert.equal(answers.length, 1);
    } else {
      assert.equal((await connect())?.provider, choice === "TEST" ? provider : undefined);
      assert.equal(answers.length, 0);
    }
    assert.ok(state.requests.every(({ path }) => ["account", "payment_methods/pm_card_visa"].includes(path)));
  }
});

test("hosted organizer trial binds consent, a new method and withdrawal to the same actor", () => {
  const first = { actor: "admin", action: "grant", method: "card1", revision: "a" };
  const second = { actor: "admin", action: "replace", method: "card2", revision: "b" };
  const studio = { history: [first, second], last4: "3184" };
  const collection = { enabled: true, method: "card2", attempts: {} };
  const book = { studio, collection };
  checkApproval(book, true);
  for (const change of [{ actor: "other" }, { method: "card1" }, { revision: "a" }, { action: "grant" }]) {
    studio.history = [first, { ...second, ...change }];
    assert.throws(() => checkApproval(book, true));
  }
  const last = { actor: "admin", action: "withdraw" };
  studio.history = [first, second, last];
  collection.attempts.payment = { status: "paid", method: "card2", number: 1 };
  assert.throws(() => checkWithdrawal(book, "payment"));
  collection.enabled = false;
  checkWithdrawal(book, "payment");
  last.actor = "other";
  assert.throws(() => checkWithdrawal(book, "payment"));
  last.actor = "admin";
  collection.attempts.renewal = { status: "submitted" };
  assert.throws(() => checkWithdrawal(book, "payment"));
});

test("replacement failures identify the failed guard without exposing customer or card details", async () => {
  const first = { actor: "admin", action: "grant", method: "initial", revision: "a" };
  const second = { actor: "admin", action: "replace", method: "replacement", revision: "b" };
  const customer = "synthetic-customer";
  const studio = { customer, history: [first, second], last4: "3184" };
  const collection = { customer, enabled: true, method: second.method, attempts: {} };
  const metadata = { project: "trial" };
  let stage;
  const check = (list, changes) =>
    checkBeforeBilling(
      { invoices: { list } },
      customer,
      metadata,
      { studio: { ...studio, ...changes }, collection },
      (label) => {
        stage = label;
      }
    );
  const empty = async () => ({ data: [], has_more: false });
  await check(empty);
  await assert.rejects(check(empty, { last4: "4242" }));
  assert.equal(stage, "replacement test card selection");
  await assert.rejects(check(empty, { customer: "wrong" }));
  assert.equal(stage, "sandbox customer match");
  await assert.rejects(
    check(async () => {
      throw Object.assign(new Error(customer), { statusCode: 403 });
    }),
    (error) => {
      assert.equal(stage + failureCategory(error), "Stripe invoice lookup before billing (HTTP 403)");
      return true;
    }
  );
  await assert.rejects(
    check(async () => ({ data: [{ customer, metadata, livemode: false }], has_more: false }))
  );
  assert.equal(stage, "unexpected existing invoice before billing");
  assert.equal(failureCategory({ message: customer, statusCode: customer, code: customer }), "");
});

test("a paid invoice only proves hosted 3DS with a linked authenticated challenge on the replacement card", async () => {
  const {
    provider: { stripe },
    state
  } = simulator();
  const invoice = {
    id: "in_trial",
    customer: "cus_trial",
    total: 1900,
    currency: "usd",
    usedMethod: "pm_trial"
  };
  state.finish(invoice, "paid");
  const attempt = { intent: "pi_in_trial", method: "pm_trial", status: "paid" };
  const verify = () => verifyChallenge(stripe, invoice.customer, attempt);
  await assert.rejects(verify());
  const challenge = { authentication_flow: "challenge", result: "authenticated" };
  const card = { last4: "3184", three_d_secure: challenge };
  state.charge = { payment_method_details: { card } };
  await verify();
  for (const change of [
    { payment_intent: "pi_other" },
    { customer: "cus_other" },
    { payment_method: "pm_other" },
    { livemode: true },
    { amount_captured: 1800 },
    { currency: "eur" },
    { captured: false },
    { payment_method_details: { card: { ...card, last4: "4242" } } },
    { payment_method_details: { card: { ...card, three_d_secure: { ...challenge, result: "failed" } } } },
    {
      payment_method_details: {
        card: { ...card, three_d_secure: { ...challenge, authentication_flow: "frictionless" } }
      }
    }
  ]) {
    state.charge = { payment_method_details: { card }, ...change };
    await assert.rejects(verify());
  }
});

test("hosted trial cleanup checks the test customer and expires unfinished Checkout", async () => {
  const {
    provider: { stripe },
    state
  } = simulator();
  const metadata = { company: "venue", project: "trial", purpose: "hosting" };
  const { id } = await stripe.customers.create({ metadata });
  const session = await stripe.checkout.sessions.create({ mode: "setup", customer: id });
  const pending = { session: session.id };
  await assert.rejects(cleanupTrial(stripe, id, { ...metadata, project: "other" }, pending));
  assert.ok(!state.owner.deleted);
  assert.equal(state.sessions[0].status, "open");
  await cleanupTrial(stripe, id, metadata, pending);
  assert.ok(state.owner.deleted);
  assert.equal(state.sessions[0].status, "expired");
});

test("interactive dispute preflight never writes or offers a test payment on failed checks", async () => {
  for (const scenario of ["wrong account", "live", "denied", "live dispute", "decline", "approve"]) {
    const { provider, state } = simulator();
    if (scenario === "wrong account") state.accountId = "acct_other";
    if (scenario === "live") state.livemode = true;
    if (scenario === "denied") state.disputeError = 403;
    if (scenario === "live dispute") state.disputes.push({ livemode: true });
    const answers = [provider.accountId, "fixture", scenario === "approve" ? "TEST" : ""];
    const run = () =>
      connectDispute(
        () => {},
        async () => answers.shift(),
        () => provider
      );
    if (scenario === "approve" || scenario === "decline") {
      assert.equal((await run())?.provider, scenario === "approve" ? provider : undefined);
      assert.equal(answers.length, 0);
    } else {
      await assert.rejects(run());
      assert.equal(answers.length, 1);
    }
    assert.ok(
      state.requests.every(({ path }) =>
        ["account", "payment_methods/pm_card_visa", "disputes"].includes(path)
      )
    );
    assert.equal(
      state.requests.some(({ path }) => path === "disputes"),
      !["wrong account", "live"].includes(scenario)
    );
  }
});

test("dispute forwarding isolates CLI credentials and cleans up on startup failure and success", async () => {
  await assert.rejects(forwardDispute(4500, "sk_live_" + randomUUID().replaceAll("-", "")), /Test key/);
  for (const start of [false, true]) {
    const secret = testSecret();
    const key = "rk_test_" + randomUUID().replaceAll("-", "");
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.exitCode = null;
    let stopped = false,
      dir;
    child.kill = () => {
      stopped = true;
    };
    const launch = (_file, args, options) => {
      dir = options.cwd;
      assert.equal(options.env.HOME, dir);
      assert.equal(options.env.STRIPE_API_KEY, key);
      assert.ok(!args.join(" ").includes(key) && !args.includes("--live"));
      assert.ok(args.includes("http://127.0.0.1:4500/webhooks/hosting-stripe"));
      assert.ok(args.includes("@self"));
      setImmediate(() => {
        if (start) {
          child.stderr.write("Ready! Your webhook signing secret is " + secret.slice(0, 24));
          child.stderr.end(secret.slice(24) + " (^C to quit)\n");
        } else child.emit("error", new Error("CLI unavailable"));
      });
      return child;
    };
    if (start) {
      const forwarding = await forwardDispute(4500, key, launch);
      assert.equal(forwarding.secret, secret);
      assert.ok(existsSync(dir));
      forwarding.stop();
    } else await assert.rejects(forwardDispute(4500, key, launch));
    assert.equal(stopped, true);
    assert.ok(!existsSync(dir));
  }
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

async function organizer(action) {
  const mock = simulator();
  await fixture(mock.provider, async (ctx) => {
    const { run, read, file, locked, clock, set } = ctx;
    set(start);
    const {
      invoices: [invoice],
      plan: terms,
      period
    } = await read("subscribe", "venue", ...plan);
    const service = consentService(file, "venue", locked, mock.provider, "http://127.0.0.1:4526", clock);
    service.initialize();
    const actor = randomUUID();
    const view = () => service.view(actor);
    const send = (action, details = {}, id = actor, recheck = async () => {}) =>
      service.perform({ action, revision: view().revision, ...details }, id, recheck);
    const approve = { accepted: true, plan: terms, period };
    const enroll = async (last4) => {
      await send("setup");
      mock.state.completeSetup(last4);
      await send("approve", approve);
    };
    const book = () => locked("venue", (entry) => loadAccount(file, entry).book);
    await action({ ...mock, ...ctx, invoice, actor, view, send, approve, enroll, book });
  });
}
test("organizer consent requires verified card setup, same admin and exact terms, then survives restart and withdrawal", async () => {
  await organizer(async ({ send, view, approve, actor, state, run, book, payments, ledger }) => {
    await assert.rejects(run("collection-on", "venue"));
    const { redirect } = await send("setup");
    assert.equal(new URL(redirect).origin, "https://checkout.stripe.com");
    const revision = view().revision;
    assert.equal(view().enabled, false);
    await assert.rejects(send("approve", approve));
    state.completeSetup();
    for (const invalid of [
      { accepted: false },
      { period: "2028-01" },
      { plan: { ...approve.plan, amountMinor: 2000 } },
      { customer: "cus_unknown" }
    ])
      await assert.rejects(send("approve", { ...approve, ...invalid }));
    await assert.rejects(send("approve", approve, randomUUID()));
    await assert.rejects(
      send("approve", approve, actor, async () => {
        throw Error("revoked");
      })
    );
    const session = state.sessions[0];
    const valid = structuredClone(session);
    for (const change of [
      { customer: "cus_other" },
      { livemode: true },
      { client_reference_id: randomUUID() },
      { setup_intent: { ...valid.setup_intent, usage: "on_session" } },
      {
        setup_intent: {
          ...valid.setup_intent,
          payment_method: { ...valid.setup_intent.payment_method, customer: "cus_other" }
        }
      }
    ]) {
      Object.assign(session, valid, change);
      await assert.rejects(send("approve", approve));
    }
    Object.assign(session, valid);
    await run("billing-run");
    assert.equal(payments().length, 0);
    await send("approve", approve);
    assert.equal(view().last4, "4242");
    assert.equal(view().enabled, true);
    await assert.rejects(send("approve", { ...approve, revision }));
    assert.doesNotMatch(
      JSON.stringify(view()) + readFileSync(ledger, "utf8"),
      /cus_|pm_|cs_test_|acct_|whsec_/
    );
    assert.ok(!JSON.stringify(book()).includes(actor));
    unlinkSync(ledger);
    await run("billing-restore", "venue");
    assert.ok(view().enabled);
    await send("setup");
    state.completeSetup("0005");
    await send("withdraw");
    await assert.rejects(send("approve", approve));
    await run("billing-run");
    assert.equal(payments().length, 0);
    assert.deepEqual(
      book().studio.history.map((h) => h.action),
      ["grant", "withdraw"]
    );
  });
});
test("expired Checkout, plan changes and withdrawal during confirmation invalidate approval", async () => {
  await organizer(async ({ send, approve, actor, state, run, view, set }) => {
    await send("setup");
    state.completeSetup();
    set(start + 3600001);
    await assert.rejects(send("approve", approve));
    await send("discard");
    await send("setup");
    state.completeSetup();
    await assert.rejects(send("approve", approve, actor, () => send("withdraw")));
    await send("setup");
    state.completeSetup();
    await run("cancel-plan", "venue");
    assert.equal(view().pending, false);
    await assert.rejects(send("approve", approve));
    await assert.rejects(send("setup"));
  });
});
test("replacement method applies to a confirmed decline on the original invoice and preserves older payments", async () => {
  await organizer(async ({ send, enroll, approve, view, run, state, invoice, payments, set, read }) => {
    await enroll();
    await run("billing-run");
    set(month(1));
    state.outcome = "failed";
    await run("billing-run");
    const second = (await read("account", "venue")).invoices[1];
    await send("setup");
    state.completeSetup("0005");
    await send("approve", { ...approve, period: "2029-02" });
    state.outcome = "paid";
    await send("retry", { invoice: second.id });
    await send("sync");
    assert.equal(view().invoices[invoice.id].collection, "paid");
    assert.equal(view().invoices[second.id].collection, "paid");
    assert.deepEqual(
      payments().map((row) => row.data.get("payment_method")),
      ["pm_card1", "pm_card1", "pm_card2"]
    );
    assert.equal(state.invoices.length, 2);
    assert.equal(view().last4, "0005");
  });
});
test("authentication uses the provider invoice page and requires verified payment before settlement", async () => {
  await organizer(async ({ send, enroll, view, run, state, invoice, payments }) => {
    await enroll();
    state.outcome = "action";
    await run("billing-run");
    assert.equal(view().invoices[invoice.id].collection, "action_required");
    const row = state.invoices[0];
    const link = row.hosted_invoice_url;
    row.hosted_invoice_url = "https://invoice.stripe.com.example.invalid/";
    await assert.rejects(send("authenticate", { invoice: invoice.id }));
    row.hosted_invoice_url = link;
    assert.equal((await send("authenticate", { invoice: invoice.id })).redirect, link);
    await run("billing-run");
    assert.equal(view().invoices[invoice.id].collection, "action_required");
    state.finish(row, "paid");
    await send("sync");
    assert.equal(view().invoices[invoice.id].collection, "paid");
    assert.equal(payments().length, 1);
  });
});
test("refund requests require an operator, recover a lost response and never reopen or rebill", async () => {
  await organizer(async ({ send, enroll, view, run, state, invoice, payments, read }) => {
    await enroll();
    await assert.rejects(run("collection-refund", "venue", invoice.id));
    await run("billing-run");
    await assert.rejects(send("refund", { invoice: invoice.id }));
    await send("request-refund", { invoice: invoice.id });
    assert.equal(view().invoices[invoice.id].refund, "requested");
    assert.equal(state.refunds.length, 0);
    state.lostRefund = true;
    await assert.rejects(run("collection-refund", "venue", invoice.id));
    assert.equal(view().invoices[invoice.id].refund, "submitting");
    await send("sync");
    await run("collection-refund", "venue", invoice.id);
    await run("billing-run");
    assert.equal(state.refunds.length, 1);
    assert.equal(view().invoices[invoice.id].refund, "refunded");
    assert.equal(view().invoices[invoice.id].refundedMinor, 1900);
    assert.equal((await read("account", "venue")).invoices[0].status, "paid");
    assert.equal(payments().length, 1);
  });
});
test("signed dispute notifications recheck provider state, pause collection and never auto-resume or allow a conflicting refund", async () => {
  await organizer(
    async ({ send, enroll, view, run, state, invoice, payments, file, locked, provider, set }) => {
      await enroll();
      await run("billing-run");
      const row = {
        id: "dp_sandbox",
        object: "dispute",
        livemode: false,
        amount: 1900,
        currency: "usd",
        payment_intent: "pi_" + state.invoices[0].id,
        status: "needs_response"
      };
      const secret = testSecret();
      const receive = callbacks(file, "venue", locked, provider, secret);
      const notify = async (payload, type = "charge.dispute.created") => {
        const event = signedEvent(provider, secret, payload, type);
        return receive(Buffer.from(event.body), event.signature);
      };
      await notify(row);
      assert.equal(view().enabled, true);
      state.disputes.push({ ...row, currency: "eur" });
      assert.equal(await notify(row), 503);
      state.disputes[0].currency = "usd";
      await notify({ ...row, payment_intent: "pi_other" });
      assert.equal(view().enabled, true);
      assert.equal(await notify(row), 204);
      assert.equal(view().invoices[invoice.id].dispute, "needs_response");
      assert.equal(view().enabled, false);
      await assert.rejects(run("collection-refund", "venue", invoice.id));
      await assert.rejects(send("setup"));
      state.disputes[0].status = "won";
      await notify(row, "charge.dispute.closed");
      await notify(row);
      assert.equal(view().invoices[invoice.id].dispute, "won");
      const refund = {
        id: "re_sandbox",
        object: "refund",
        amount: 100,
        currency: "usd",
        payment_intent: row.payment_intent,
        status: "succeeded"
      };
      state.refunds.push(refund);
      await notify(refund, "refund.updated");
      assert.equal(view().invoices[invoice.id].refund, "partial");
      assert.equal(view().invoices[invoice.id].refundedMinor, 100);
      set(month(1));
      await run("billing-run");
      assert.equal(payments().length, 1);
      assert.equal(view().enabled, false);
    }
  );
});

test("a replacement cannot resubmit an ambiguous debit or authenticate a previous card", async () => {
  for (const outcome of ["unknown", "action"]) {
    await organizer(async ({ send, enroll, run, state, invoice, payments, view }) => {
      await enroll();
      state.beforeSubmission = outcome === "unknown";
      state.outcome = outcome;
      await run("billing-run");
      state.beforeSubmission = false;
      await enroll("0005");
      if (outcome === "action") {
        assert.equal(view().invoices[invoice.id].canAuthenticate, false);
        await assert.rejects(send("authenticate", { invoice: invoice.id }));
      } else {
        await assert.rejects(run("collection-retry", "venue", invoice.id));
      }
      await run("billing-run");
      assert.equal(payments().length, 1);
    });
  }
});

test("loss of organizer access during a retry prevents a new payment submission", async () => {
  await organizer(async ({ actor, enroll, send, run, payments, state, invoice, view }) => {
    await enroll();
    state.outcome = "failed";
    await run("billing-run");
    state.outcome = "paid";
    await assert.rejects(
      send("retry", { invoice: invoice.id }, actor, async () => {
        throw new Error("Session revoked");
      })
    );
    assert.equal(payments().length, 1);
    assert.equal(view().invoices[invoice.id].collection, "failed");
  });
});

test("the first sync after a lost payment reply also finds disputes and blocks a second reimbursement", async () => {
  await organizer(async ({ enroll, send, run, state, view, invoice, payments, set }) => {
    await enroll();
    state.disconnect = true;
    await assert.rejects(run("billing-run"));
    state.unavailable = false;
    state.disputes.push({
      object: "dispute",
      id: "dp_sandbox",
      livemode: false,
      amount: 1900,
      currency: "usd",
      payment_intent: "pi_" + state.invoices[0].id,
      status: "under_review"
    });
    await send("sync");
    assert.equal(view().invoices[invoice.id].dispute, "under_review");
    assert.equal(view().enabled, false);
    state.disputes[0].status = "lost";
    set(month(1));
    await run("billing-run");
    assert.equal(view().invoices[invoice.id].dispute, "lost");
    await assert.rejects(send("request-refund", { invoice: invoice.id }));
    await assert.rejects(run("collection-refund", "venue", invoice.id));
    assert.equal(state.refunds.length, 0);
    assert.equal(payments().length, 1);
  });
});

test("a signed late refund failure clears the confirmed total without replaying the refund or debit", async () => {
  await organizer(async ({ enroll, run, invoice, payments, state, provider, file, locked, view }) => {
    await enroll();
    await run("billing-run");
    await run("collection-refund", "venue", invoice.id);
    const [refund] = state.refunds;
    const summary = () => view().invoices[invoice.id];
    assert.equal(summary().refundedMinor, 1900);
    const secret = testSecret();
    const receive = callbacks(file, "venue", locked, provider, secret);
    const failure = signedEvent(provider, secret, { ...refund, status: "failed" }, "refund.failed");
    const notify = () => receive(Buffer.from(failure.body), failure.signature);
    // A callback alone is insufficient, including a valid but premature one.
    assert.equal(await notify(), 204);
    assert.equal(summary().refund, "refunded");
    refund.status = "failed";
    refund.amount = 100;
    assert.equal(await notify(), 503);
    assert.equal(summary().refundedMinor, 1900);
    refund.amount = 1900;
    assert.equal(await notify(), 204);
    assert.equal(await notify(), 204);
    assert.equal(summary().refund, "failed");
    assert.equal(summary().refundedMinor, undefined);
    assert.equal(summary().collection, "paid");
    await run("collection-refund", "venue", invoice.id);
    await run("billing-run");
    assert.equal(payments().length, 1);
    assert.equal(state.refunds.length, 1);
  });
});

test("restricted sandbox can refund only with an exact, captured and undisputed charge", async () => {
  await organizer(async ({ enroll, run, invoice, send, state, view, payments }) => {
    await enroll();
    await run("billing-run");
    const refund = () => run("collection-refund", "venue", invoice.id);
    state.disputeError = 500;
    await assert.rejects(refund());
    assert.ok(!state.requests.some((r) => r.path.startsWith("charges/")));
    state.disputeError = 403;
    for (const charge of [
      { id: "ch_wrong" },
      { object: "payment_intent" },
      { livemode: true },
      { payment_intent: "pi_other" },
      { customer: "cus_other" },
      { payment_method: "pm_other" },
      { currency: "eur" },
      { captured: false },
      { status: "failed" },
      { amount_captured: 1800 },
      { disputed: null }
    ]) {
      state.charge = charge;
      await assert.rejects(refund());
    }
    assert.equal(state.refunds.length, 0);
    state.charge = {};
    await send("request-refund", { invoice: invoice.id });
    await refund();
    await refund();
    assert.equal(state.refunds.length, 1);
    assert.equal(view().invoices[invoice.id].refundedMinor, 1900);
    assert.equal(payments().length, 1);
  });
});

test("a disputed charge stops collection without dispute permissions and resolution requires a fresh read", async () => {
  await organizer(async ({ enroll, run, invoice, send, state, view, provider, file, locked, payments }) => {
    await enroll();
    await run("billing-run");
    const row = {
      id: "dp_trial",
      object: "dispute",
      livemode: false,
      amount: 1900,
      currency: "usd",
      payment_intent: "pi_" + state.invoices[0].id,
      status: "needs_response"
    };
    state.disputes.push(row);
    state.disputeError = 403;
    const secret = testSecret();
    const notify = callbacks(file, "venue", locked, provider, secret);
    const event = signedEvent(provider, secret, { ...row, status: "won" }, "charge.dispute.closed");
    assert.equal(await notify(Buffer.from(event.body), event.signature), 204);
    assert.equal(view().enabled, false);
    assert.equal(view().invoices[invoice.id].dispute, "unverified");
    await assert.rejects(send("setup"));
    await assert.rejects(send("request-refund", { invoice: invoice.id }));
    await assert.rejects(run("collection-refund", "venue", invoice.id));
    await run("billing-run");
    assert.equal(state.refunds.length, 0);
    assert.equal(payments().length, 1);
    state.disputeError = undefined;
    await send("sync");
    assert.equal(view().invoices[invoice.id].dispute, "needs_response");
    row.status = "won";
    await send("sync");
    assert.equal(view().invoices[invoice.id].dispute, "won");
    assert.equal(view().enabled, false);
  });
});

test("early dispute callback binds the paid invoice before the original pay reply and rejects unrelated payments", async () => {
  await organizer(async ({ enroll, run, invoice, state, provider, file, locked, payments, view }) => {
    await enroll();
    state.disconnect = true;
    await assert.rejects(run("billing-run"));
    state.unavailable = false;
    assert.equal(view().invoices[invoice.id].collection, "submitted");
    const row = {
      id: "dp_trial",
      object: "dispute",
      livemode: false,
      amount: 1900,
      currency: "usd",
      payment_intent: "pi_" + state.invoices[0].id,
      status: "needs_response"
    };
    state.disputes.push(row);
    const secret = testSecret(),
      seen = [];
    const notify = callbacks(file, "venue", locked, provider, secret, (...args) => seen.push(args));
    const deliver = async (detail) => {
      const e = signedEvent(provider, secret, detail, "charge.dispute.created");
      return notify(Buffer.from(e.body), e.signature);
    };
    assert.equal(await deliver({ ...row, payment_intent: "pi_other" }), 204);
    assert.deepEqual(seen, []);
    assert.equal(view().enabled, true);
    assert.equal(await deliver(row), 204);
    assert.deepEqual(seen, [["charge.dispute.created", invoice.id, "paid"]]);
    assert.equal(view().enabled, false);
    assert.equal(view().invoices[invoice.id].dispute, "needs_response");
    await run("billing-run");
    assert.equal(payments().length, 1);
  });
});

test("a signed refund callback can commit the result before the operator receives the same response", async () => {
  await organizer(async ({ enroll, run, invoice, state, provider, file, locked, view }) => {
    await enroll();
    await run("billing-run");
    const secret = testSecret();
    const notify = callbacks(file, "venue", locked, provider, secret);
    let delivered = false;
    state.onRefund = async (refund) => {
      const event = signedEvent(provider, secret, refund, "refund.created");
      assert.equal(await notify(Buffer.from(event.body), event.signature), 204);
      assert.equal(view().invoices[invoice.id].refund, "refunded");
      delivered = true;
    };
    await run("collection-refund", "venue", invoice.id);
    assert.equal(delivered, true);
    await run("collection-refund", "venue", invoice.id);
    assert.equal(state.refunds.length, 1);
  });
});
