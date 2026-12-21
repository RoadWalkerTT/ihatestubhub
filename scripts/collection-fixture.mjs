// Disposable operator fixture. The SDK's HTTP transport is replaced only in
// local tests. No environment key, card or existing company enters the fixture.
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Stripe from "stripe";
import { administer, lockedCompany } from "./company-admin.mjs";
import { directoryFor, hostingDirectory, openState, saveInstance } from "./company-stack.mjs";

export async function fixture(
  provider,
  action,
  host = "venue.sandbox.invalid",
  api = "http://127.0.0.1:4000"
) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "hosting-collection-"));
  const prior = process.env.COMPANY_STATE_DIR;
  try {
    const file = join(root, "routes", "companies.local.json");
    process.env.COMPANY_STATE_DIR = join(root, "state");
    mkdirSync(join(root, "routes"), { mode: 0o700 });
    mkdirSync(process.env.COMPANY_STATE_DIR, { mode: 0o700 });
    let now;
    const clock = () => now ?? Date.now();
    const run = (...args) => administer(file, args, { now: clock, hostingProvider: provider });
    await run("init");
    const entry = { id: "venue", host, api };
    await run("register", entry.id, entry.host, entry.api);
    const dir = directoryFor(file, entry.id);
    const instance = openState(dir, entry, true);
    const ledger = join(hostingDirectory(dir, instance), "account.json");
    saveInstance(dir, { ...instance, initialized: true, hostingVersion: 1 });
    const locked = (id, callback) => lockedCompany(file, id, callback);
    return await action({
      file,
      dir,
      ledger,
      locked,
      run,
      read: (...args) => run(...args).then(JSON.parse),
      set: (value) => (now = value),
      clock
    });
  } finally {
    if (prior === undefined) delete process.env.COMPANY_STATE_DIR;
    else process.env.COMPANY_STATE_DIR = prior;
    rmSync(root, { recursive: true, force: true });
  }
}

export const testSecret = () => "whsec_" + randomUUID().replaceAll("-", "");
export function simulator() {
  const accountId = "acct_" + randomUUID().replaceAll("-", "");
  const state = {
    accountId,
    livemode: false,
    requests: [],
    invoices: [],
    intents: new Map(),
    refunds: [],
    disputes: [],
    sessions: [],
    outcome: "paid"
  };
  const reply = (value) => Response.json(value);
  async function transport(url, options) {
    const { pathname, searchParams } = new URL(url);
    const data = new URLSearchParams(options.body);
    const key = new Headers(options.headers).get("idempotency-key");
    const path = pathname.slice(4);
    state.requests.push({ path, key, data });
    const metadata = Object.fromEntries(
      [...data].filter(([k]) => k.startsWith("metadata[")).map(([k, v]) => [k.slice(9, -1), v])
    );
    if (path === "account") return reply({ id: state.accountId });
    if (path === "payment_methods/pm_card_visa")
      return reply({
        object: "payment_method",
        id: "pm_synthetic",
        type: "card",
        card: { brand: "visa" },
        customer: null,
        livemode: state.livemode,
        ...state.method
      });
    if (path === "customers") {
      state.owner = { id: "cus_sandbox", livemode: false, metadata };
      return reply(state.owner);
    }
    if (path === "customers/cus_sandbox") {
      if (options.method === "DELETE") state.owner = { id: state.owner.id, deleted: true };
      return reply(state.owner);
    }
    if (path.startsWith("payment_methods/") && path.endsWith("/attach"))
      return reply({ id: "pm_trial", livemode: false, type: "card", customer: data.get("customer") });
    if (path.startsWith("checkout/sessions/") && path.endsWith("/expire")) {
      const session = state.sessions.find((item) => item.id === path.split("/")[2]);
      session.status = "expired";
      return reply(session);
    }
    if (path === "checkout/sessions") {
      const session = {
        id: "cs_test_session" + state.sessions.length,
        livemode: false,
        mode: data.get("mode"),
        customer: data.get("customer"),
        client_reference_id: data.get("client_reference_id"),
        metadata,
        status: "open",
        expires_at: Number(data.get("expires_at")),
        url: "https://checkout.stripe.com/c/pay/test"
      };
      state.sessions.push(session);
      return reply(session);
    }
    if (path.startsWith("checkout/sessions/"))
      return reply(state.sessions.find((row) => path.endsWith("/" + row.id)));
    if (
      path === "disputes/dp_trial" &&
      data.get("evidence[uncategorized_text]") === "winning_evidence" &&
      data.get("submit") === "true"
    ) {
      state.disputes[0].status = "won";
      return reply(state.disputes[0]);
    }
    if (path.startsWith("charges/")) {
      const id = path.split("/")[1];
      const intent = [...state.intents.values()].find((row) => row.latest_charge === id);
      return reply({
        id,
        object: "charge",
        customer: intent.customer,
        payment_method: intent.payment_method,
        payment_intent: intent.id,
        livemode: false,
        status: "succeeded",
        captured: true,
        amount_captured: intent.amount_received,
        currency: intent.currency,
        disputed: state.disputes.some((row) => row.payment_intent === intent.id),
        ...state.charge
      });
    }
    if (path === "disputes" && state.disputeError)
      return Response.json(
        { error: { type: "invalid_request_error", message: "Unavailable" } },
        { status: state.disputeError }
      );
    if (path === "disputes" || path === "refunds") {
      if (path === "refunds" && options.method === "POST") {
        const intent = state.intents.get(data.get("payment_intent"));
        const refund = {
          id: "re_fixture",
          object: "refund",
          status: "succeeded",
          amount: Number(data.get("amount")),
          currency: intent.currency,
          payment_intent: intent.id,
          metadata
        };
        state.refunds.push(refund);
        await state.onRefund?.(refund);
        if (state.lostRefund) throw new Error("Reply lost");
        return reply(refund);
      }
      return reply({
        has_more: false,
        data: state[path].filter(
          (row) =>
            !searchParams.has("payment_intent") || row.payment_intent === searchParams.get("payment_intent")
        )
      });
    }
    if (path === "setup_intents")
      return reply({
        customer: data.get("customer"),
        livemode: false,
        status: "succeeded",
        payment_method: "pm_sandbox"
      });
    if (path === "invoices" && options.method === "GET") {
      const data = state.invoices.filter((row) => row.customer === searchParams.get("customer"));
      return reply({ data, has_more: false });
    }
    if (path === "invoices") {
      const row = {
        id: "in_sandbox" + state.invoices.length,
        object: "invoice",
        metadata,
        livemode: false,
        status: "draft",
        lines: { data: [], has_more: false },
        auto_advance: data.get("auto_advance") === "true",
        amount_paid: 0,
        amount_due: 0,
        amount_remaining: 0,
        total: 0,
        attempted: false
      };
      for (const name of ["currency", "collection_method", "customer", "default_payment_method"])
        row[name] = data.get(name);
      state.invoices.push(row);
      return reply(row);
    }
    if (path === "invoiceitems") {
      const row = state.invoices.find((item) => item.id === data.get("invoice"));
      const amount = Number(data.get("amount"));
      row.lines.data.push({ amount });
      row.total += amount;
      row.amount_due = row.amount_remaining = row.total;
      return reply({ amount });
    }
    if (path === "invoice_payments") {
      const intent = searchParams.get("payment[payment_intent]");
      const row = state.invoices.find((item) =>
        intent ? "pi_" + item.id === intent : item.id === searchParams.get("invoice")
      );
      if (!row) return reply({ data: [], has_more: false });
      const status = row.status === "paid" ? "paid" : "open";
      return reply({
        has_more: false,
        data:
          state.noPayment || status !== searchParams.get("status")
            ? []
            : [
                {
                  status,
                  invoice: row.id,
                  livemode: false,
                  amount_paid: row.amount_paid,
                  currency: row.currency,
                  payment: { type: "payment_intent", payment_intent: "pi_" + row.id }
                }
              ]
      });
    }
    if (path.startsWith("payment_intents/")) return reply(state.intents.get(path.split("/")[1]));
    if (path.startsWith("invoices/")) {
      const [, id, action] = path.split("/");
      const row = state.invoices.find((item) => item.id === id);
      if (action === "finalize") {
        row.status = "open";
        await state.onFinalize?.(row);
      } else if (action === "pay") {
        if (state.beforeSubmission) throw new Error("Disconnected before submission");
        row.attempted = true;
        row.usedMethod = data.get("payment_method");
        row.hosted_invoice_url = "https://invoice.stripe.com/i/example";
        state.finish(row, state.outcome);
        if (state.disconnect) {
          state.unavailable = true;
          throw new Error("Lost response");
        }
        if (state.outcome === "failed")
          return Response.json({ error: { type: "card_error", message: "Declined" } }, { status: 402 });
      } else if (action === "void") row.status = "void";
      else if (state.unavailable) throw new Error("Unavailable");
      return reply(row);
    }
    throw new Error("Unexpected provider call");
  }
  state.completeSetup = (last4 = "4242") => {
    const session = state.sessions.at(-1);
    session.status = "complete";
    session.setup_intent = {
      object: "setup_intent",
      livemode: false,
      status: "succeeded",
      usage: "off_session",
      customer: session.customer,
      payment_method: {
        id: "pm_card" + state.sessions.length,
        object: "payment_method",
        customer: session.customer,
        livemode: false,
        type: "card",
        card: { last4 }
      }
    };
  };
  state.finish = (row, outcome) => {
    const paid = outcome === "paid";
    if (paid) {
      row.status = "paid";
      row.amount_paid = row.total;
      row.amount_remaining = 0;
    }
    const id = "pi_" + row.id;
    state.intents.set(id, {
      id,
      status: paid
        ? "succeeded"
        : outcome === "failed"
          ? "requires_payment_method"
          : outcome === "action"
            ? "requires_action"
            : "processing",
      customer: row.customer,
      livemode: false,
      currency: row.currency,
      payment_method: row.usedMethod ?? row.default_payment_method,
      amount: row.total,
      latest_charge: paid ? "ch_" + row.id : null,
      amount_received: row.amount_paid
    });
  };
  const stripe = new Stripe(randomUUID(), {
    httpClient: Stripe.createFetchHttpClient(transport),
    maxNetworkRetries: 0
  });
  return {
    provider: { accountId, stripe },
    state,
    payments: () => state.requests.filter((req) => req.path.endsWith("/pay"))
  };
}

export function signedEvent(provider, secret, invoice, type = "invoice.paid", extra = {}) {
  const body = JSON.stringify({
    id: "evt_" + randomUUID(),
    object: "event",
    type,
    livemode: false,
    data: { object: invoice },
    ...extra
  });
  return { body, signature: provider.stripe.webhooks.generateTestHeaderString({ payload: body, secret }) };
}
