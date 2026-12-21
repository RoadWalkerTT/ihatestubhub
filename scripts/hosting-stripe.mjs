import Stripe from "stripe";
import { isDeepStrictEqual as same } from "node:util";
import { followingMonth, hostingMonth, planFor } from "@ihatestubhub/core";
import { loadAccount, saveBook } from "./billing-store.mjs";

import { contested, needsReview, reviewPaid } from "./hosting-adjustments.mjs";
const purpose = "fairfirst-hosting-sandbox";
const testCard = "pm_card_visa";
function check(ok) {
  if (!ok) throw new Error("Unverified hosting collection.");
}

// No ticketing adapter, ticket key fallback, shared customer or Connect transfer.
// This pilot accepts only a dedicated test account and generated test customers.
export function sandboxProvider(env = process.env) {
  const key = env.HOSTING_STRIPE_TEST_KEY;
  const accountId = env.HOSTING_STRIPE_ACCOUNT_ID;
  check(
    /^(?:sk|rk|rkcs)_test_[A-Za-z0-9]{16,}$/.test(key ?? "") &&
      /^acct_[A-Za-z0-9]+$/.test(accountId ?? "") &&
      ![env.STRIPE_SECRET_KEY, env.PILOT_STRIPE_TEST_KEY].includes(key)
  );
  return { accountId, stripe: new Stripe(key, { timeout: 10000, maxNetworkRetries: 1 }) };
}

export async function verifyProvider({ stripe, accountId }) {
  const account = await stripe.accounts.retrieve();
  check(account.id === accountId);
  // Claimable sandbox keys cannot read balances. Verify the same test method
  // we use for setup. Stripe resolves its alias to a generated method ID.
  const method = await stripe.paymentMethods.retrieve(testCard);
  check(
    method.object === "payment_method" &&
      method.livemode === false &&
      method.type === "card" &&
      method.card?.brand === "visa" &&
      method.customer === null
  );
}

export function scope({ account }) {
  return { purpose, company: account.company, project: account.project };
}
export function testScope(file, entry) {
  check(entry.status === "pending" && entry.host.endsWith(".sandbox.invalid"));
  const loaded = loadAccount(file, entry);
  check(loaded);
  return loaded;
}
function allowed(loaded, invoice, now) {
  const auth = loaded.book.collection;
  const period = hostingMonth(now);
  return (
    auth?.enabled &&
    auth.since <= period &&
    invoice.period === period &&
    !invoice.resolution &&
    !loaded.book.accepted[invoice.id] &&
    same(invoice.plan, auth.plan) &&
    same(planFor(loaded.account, period), auth.plan)
  );
}
function validateInvoice(remote, expected, auth, invoice, metadata, attempt) {
  check(
    remote.id === expected &&
      remote.livemode === false &&
      remote.customer === auth.customer &&
      [attempt.original ?? auth.method, attempt.method ?? auth.method].includes(
        remote.default_payment_method
      ) &&
      remote.collection_method === "charge_automatically" &&
      !remote.on_behalf_of &&
      !remote.transfer_data &&
      Object.entries(metadata).every(([key, value]) => remote.metadata?.[key] === value) &&
      remote.currency === invoice.plan.currency.toLowerCase()
  );
}
// Hosting stores whole TWD, while Stripe charges in hundredths of TWD.
function chargeAmount(plan) {
  return plan.currency === "TWD" ? plan.amountMinor * 100 : plan.amountMinor;
}
function validateTotal(remote, invoice) {
  const amount = chargeAmount(invoice.plan);
  check(
    remote.lines?.has_more === false &&
      remote.lines.data.length === 1 &&
      remote.lines.data[0].amount === amount &&
      remote.total === amount &&
      remote.amount_due === amount
  );
}

// A paid flag alone may also describe credits or an out-of-band payment.
// Verify the provider's single matching payment before settlement or retry.
async function linkedIntent(stripe, remote, auth, status) {
  const payments = await stripe.invoicePayments.list({ invoice: remote.id, status, limit: 2 });
  const [match] = payments.data;
  if (status === "open" && !payments.data.length) return null;
  check(
    !payments.has_more &&
      payments.data.length === 1 &&
      match.livemode === false &&
      match.invoice === remote.id &&
      match.status === status &&
      match.currency === remote.currency &&
      (status !== "paid" || match.amount_paid === remote.total) &&
      match.payment.type === "payment_intent" &&
      typeof match.payment.payment_intent === "string"
  );
  const intent = await stripe.paymentIntents.retrieve(match.payment.payment_intent);
  check(
    intent.id === match.payment.payment_intent &&
      intent.livemode === false &&
      intent.customer === auth.customer &&
      intent.currency === remote.currency &&
      !intent.on_behalf_of &&
      !intent.transfer_data
  );
  return intent;
}

async function declined(stripe, remote, auth) {
  // Processing and authentication-required payments must not be retried.
  return (
    remote.attempted === true &&
    (await linkedIntent(stripe, remote, auth, "open"))?.status === "requires_payment_method"
  );
}

async function confirmPaid(stripe, remote, auth, attempt) {
  check(remote.amount_remaining === 0 && remote.amount_paid === remote.total);
  const intent = await linkedIntent(stripe, remote, auth, "paid");
  check(
    intent.status === "succeeded" &&
      intent.payment_method === (attempt.method ?? auth.method) &&
      intent.amount_received === remote.total
  );
  return intent;
}

export function collector(file, id, locked, provider, clock = Date.now) {
  const { stripe, accountId } = provider;
  const access = (action) => locked(id, (entry) => action(testScope(file, entry)));
  async function enable() {
    const loaded = access((value) => value);
    check(!loaded.book.studio);
    const current = hostingMonth(clock());
    const plan = planFor(loaded.account, current);
    check(plan && same(planFor(loaded.account, followingMonth(current)), plan));
    await verifyProvider(provider);
    const metadata = scope(loaded);
    const existing = loaded.book.collection;
    if (existing)
      check(existing.accountId === accountId && !Object.values(existing.attempts).some(contested));
    const key = purpose + ":" + metadata.project;
    const customer =
      existing?.customer ??
      (await stripe.customers.create({ metadata }, { idempotencyKey: key + ":customer" })).id;
    const owner = await stripe.customers.retrieve(customer);
    check(
      owner.livemode === false &&
        owner.id === customer &&
        Object.entries(metadata).every(([k, v]) => owner.metadata?.[k] === v)
    );
    // The disposable external trial can clean up even if card setup fails.
    if (!existing) provider.onTestCustomer?.(customer);
    let method = existing?.method;
    if (!method) {
      const setup = await stripe.setupIntents.create(
        {
          customer,
          payment_method: testCard,
          automatic_payment_methods: { enabled: true, allow_redirects: "never" },
          usage: "off_session",
          confirm: true,
          metadata
        },
        { idempotencyKey: key + ":setup:" + customer }
      );
      check(
        setup.livemode === false &&
          setup.status === "succeeded" &&
          setup.customer === customer &&
          typeof setup.payment_method === "string"
      );
      method = setup.payment_method;
    }
    access((next) => {
      check(
        hostingMonth(clock()) === current &&
          next.account.project === metadata.project &&
          same(loaded.account, next.account) &&
          !next.book.studio &&
          same(existing, next.book.collection)
      );
      next.book.collection = {
        accountId,
        customer,
        method,
        enabled: true,
        plan,
        since: current,
        attempts: existing?.attempts ?? {}
      };
      saveBook(next, false);
    });
  }

  // All calls to the processor happen outside the registry lock. Re-check the
  // authorization when claiming the payment, and never replace a newer state.
  async function processInvoice(invoiceId, operation, recheck) {
    const loaded = access((value) => value);
    const auth = loaded.book.collection;
    const invoice = loaded.account.invoices.find((row) => row.id === invoiceId);
    check(auth?.accountId === accountId && invoice);
    let attempt = auth.attempts[invoiceId];
    if (operation === "refund") check(attempt?.status === "paid");
    if (operation === "authenticate")
      check(attempt?.status === "action_required" && allowed(loaded, invoice, clock()));
    if (attempt?.status === "released" || (attempt?.status === "paid" && operation === "retry"))
      return attempt.status;
    const metadata = { ...scope(loaded), invoice: invoice.id, period: invoice.period };
    const key = purpose + ":" + invoice.id;
    const options = (stage) => ({ idempotencyKey: key + ":" + stage });
    function commit(change, requireConsent = false) {
      access((next) => {
        const active = next.book.collection;
        const row = next.account.invoices.find((item) => item.id === invoiceId);
        if (
          ["paid", "released"].includes(change.status) &&
          active?.attempts[invoiceId]?.status === change.status &&
          active.attempts[invoiceId].remote === change.remote &&
          (change.status === "released" || row?.resolution?.kind === "paid")
        ) {
          attempt = active.attempts[invoiceId];
          return;
        }
        check(
          active?.accountId === accountId &&
            active.customer === auth.customer &&
            active.method === auth.method &&
            next.account.project === metadata.project &&
            row &&
            !row.resolution &&
            same(active.attempts[invoiceId], attempt) &&
            same(row, invoice)
        );
        if (requireConsent) check(allowed(next, row, clock()));
        active.attempts[invoiceId] = change;
        const publish = change.status === "paid";
        if (publish) row.resolution = { kind: "paid", at: Math.max(row.issuedAt, clock()) };
        saveBook(next, publish);
        attempt = change;
      });
    }
    if (!attempt) {
      check(operation === "collect");
      commit({ status: "draft", remote: null, number: 0, method: auth.method, original: auth.method }, true);
    }
    if (!attempt.remote) {
      if (operation === "sync") return "draft";
      if (operation === "release") {
        // Any lost create response left only a non-advancing, empty draft.
        commit({ ...attempt, status: "released" });
        return "released";
      }
      check(operation === "collect" && allowed(loaded, invoice, clock()));
      const remote = await stripe.invoices.create(
        {
          customer: auth.customer,
          collection_method: "charge_automatically",
          auto_advance: false,
          default_payment_method: attempt.method ?? auth.method,
          currency: invoice.plan.currency.toLowerCase(),
          pending_invoice_items_behavior: "exclude",
          metadata
        },
        options("draft")
      );
      check(remote.livemode === false && remote.status === "draft" && remote.auto_advance === false);
      commit({ ...attempt, remote: remote.id });
    }
    const remoteId = attempt.remote;
    const read = async () => {
      const remote = await stripe.invoices.retrieve(remoteId);
      validateInvoice(remote, remoteId, auth, invoice, metadata, attempt);
      return remote;
    };
    let remote = await read();
    function review(intent) {
      return reviewPaid({
        stripe,
        auth,
        attempt,
        invoice,
        intent,
        access,
        clock,
        refund: operation === "refund",
        metadata,
        key
      });
    }
    if (attempt.status === "paid") {
      check(remote.status === "paid");
      validateTotal(remote, invoice);
      const intent = await confirmPaid(stripe, remote, auth, attempt);
      return review(intent);
    }
    if (remote.status === "draft" && ["collect", "release"].includes(operation)) {
      check(remote.auto_advance === false);
      if (operation === "collect") check(allowed(loaded, invoice, clock()));
      if (!remote.lines.data.length) {
        if (operation === "release") {
          check(remote.total === 0);
          commit({ ...attempt, status: "released" });
          return "released";
        }
        await stripe.invoiceItems.create(
          {
            customer: auth.customer,
            invoice: remoteId,
            amount: chargeAmount(invoice.plan),
            currency: invoice.plan.currency.toLowerCase(),
            description: "Managed hosting · " + invoice.period,
            metadata
          },
          options("item")
        );
        remote = await read();
      }
      validateTotal(remote, invoice);
      await stripe.invoices.finalizeInvoice(remoteId, { auto_advance: false }, options("finalize"));
      remote = await read();
    }
    if (operation === "release" && remote.status === "open") {
      check(remote.attempted === false || (await declined(stripe, remote, auth)));
      await stripe.invoices.voidInvoice(remoteId, {}, options("void"));
      remote = await read();
    }
    if (
      remote.status === "open" &&
      ((operation === "collect" && attempt.status === "draft") ||
        (operation === "retry" && ["failed", "submitted"].includes(attempt.status)))
    ) {
      validateTotal(remote, invoice);
      check(
        remote.auto_advance === false && remote.amount_remaining === remote.total && remote.amount_paid === 0
      );
      // Persist before the network boundary. Ambiguous outcomes never cause
      // a scheduled second debit. Explicit retry reuses the unconfirmed key.
      check(attempt.status === "failed" ? await declined(stripe, remote, auth) : remote.attempted === false);
      const number = attempt.status === "submitted" ? attempt.number : attempt.number + 1;
      // A lost submission must replay the exact method and key. Only a fresh
      // attempt after a confirmed decline can switch to a replacement card.
      const method = attempt.status === "submitted" ? (attempt.method ?? auth.method) : auth.method;
      check(method === auth.method);
      if (operation === "retry" && recheck) await recheck();
      commit(
        {
          ...attempt,
          original: attempt.original ?? attempt.method ?? auth.method,
          method,
          status: "submitted",
          number
        },
        true
      );
      try {
        await stripe.invoices.pay(
          remoteId,
          { off_session: true, payment_method: method },
          options("pay:" + number)
        );
      } catch {
        // Declines and dropped replies are reconciled using the same invoice.
      }
      remote = await read();
    }
    let status = attempt.status;
    if (remote.status === "paid") {
      validateTotal(remote, invoice);
      const intent = await confirmPaid(stripe, remote, auth, attempt);
      commit({ ...attempt, status: "paid", intent: intent.id });
      // A refund or dispute callback can precede the first local confirmation.
      // Discover either during this same reconciliation of a lost reply.
      return operation === "sync" ? review(intent) : "paid";
    } else if (remote.status === "void") status = "released";
    else if (
      remote.status === "open" &&
      ["submitted", "action_required", "failed"].includes(attempt.status) &&
      remote.attempted
    ) {
      const intent = await linkedIntent(stripe, remote, auth, "open");
      if (intent?.status === "requires_action") {
        status = "action_required";
        if (operation === "authenticate") {
          validateTotal(remote, invoice);
          check(
            remote.amount_remaining === remote.total &&
              remote.amount_paid === 0 &&
              intent.amount === remote.total &&
              intent.payment_method === auth.method &&
              intent.payment_method === (attempt.method ?? auth.method)
          );
          const link = new URL(remote.hosted_invoice_url);
          check(link.origin === "https://invoice.stripe.com" && !link.username && !link.password);
          access((next) =>
            check(allowed(next, invoice, clock()) && same(next.book.collection.attempts[invoiceId], attempt))
          );
          return link.href;
        }
      } else if (intent?.status === "requires_payment_method") status = "failed";
      else if (attempt.status === "action_required") status = "submitted";
    } else check(["draft", "open"].includes(remote.status));
    if (status !== attempt.status) commit({ ...attempt, status });
    return status;
  }

  async function sync(operation = "sync", invoiceId, recheck) {
    const loaded = access((value) => value);
    const auth = loaded.book.collection;
    check(auth?.accountId === accountId);
    await verifyProvider(provider);
    const ids = invoiceId
      ? [invoiceId]
      : loaded.account.invoices
          .filter((row) => {
            const attempt = auth.attempts[row.id];
            if (attempt)
              return attempt.status === "paid"
                ? operation === "sync" || needsReview(attempt)
                : attempt.status !== "released";
            return operation === "collect" && allowed(loaded, row, clock());
          })
          .map((row) => row.id);
    const statuses = [];
    for (const ref of ids) {
      const row = loaded.account.invoices.find((item) => item.id === ref);
      const action = operation === "collect" && !allowed(loaded, row, clock()) ? "sync" : operation;
      statuses.push(await processInvoice(ref, action, recheck));
    }
    return statuses;
  }
  return { enable, sync };
}
