import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { followingMonth, hostingMonth, hostingPlan, hostingSummary, planFor } from "@ihatestubhub/core";
import { stateRoot } from "./company-stack.mjs";
import { loadAccount, saveBook, matchReceipt } from "./billing-store.mjs";

export const billingCommands = {
  accounts: 1,
  "collection-off": 2,
  "billing-backup": 2,
  "billing-restore": 2,
  reconcile: 3,
  account: 2,
  subscribe: 7,
  "change-plan": 7,
  "cancel-plan": 2,
  bill: 2,
  "bill-all": 1,
  settle: 3,
  "void-invoice": 3
};

function parsePlan([code, currency, ...numbers]) {
  if (!numbers.every((value) => /^(0|[1-9][0-9]{0,9})$/.test(value)))
    throw new Error("Use whole numbers for price, allowance and terms.");
  const [amountMinor, monthlyEvents, termsDays] = numbers.map(Number);
  const plan = hostingPlan.safeParse({ code, currency, amountMinor, monthlyEvents, termsDays });
  if (!plan.success)
    throw new Error("Invalid hosting plan. Check code, currency, price, allowance and terms.");
  return plan.data;
}

// Catch up after missed runs. Terms start on actual issue, even on a late run.
function issue(account, now) {
  const current = hostingMonth(now);
  const last = account.invoices.at(-1);
  let period = last ? followingMonth(last.period) : account.changes[0].effective;
  while (period <= current) {
    const plan = planFor(account, period);
    if (plan)
      account.invoices.push({
        id: randomUUID(),
        period,
        plan,
        issuedAt: now,
        dueAt: now + plan.termsDays * 86400000,
        resolution: null
      });
    period = followingMonth(period);
  }
}

function update(loaded, command, args, now) {
  const { account } = loaded;
  const period = hostingMonth(now);
  const current = planFor(account, period);
  const last = account.changes.at(-1);
  if (
    (last && last.recordedAt > now) ||
    account.invoices.some((row) => (row.resolution?.at ?? row.issuedAt) > now)
  )
    throw new Error("Check the billing clock before proceeding.");
  const collection = loaded.book.collection;
  if (collection && ["settle", "reconcile", "void-invoice"].includes(command)) {
    const attempt = collection.attempts[args[0]];
    if (attempt && attempt.status !== "released")
      throw new Error("Provider-managed invoice. Sync it or release it before manual settlement.");
  }
  if (command === "collection-off") {
    if (collection) collection.enabled = false;
  } else if (command === "subscribe") {
    if (current) throw new Error("Already subscribed. Use change-plan for next month.");
    if (collection) collection.enabled = false;
    account.changes.push({ effective: period, recordedAt: now, plan: parsePlan(args) });
    issue(account, now);
  } else if (command === "change-plan" || command === "cancel-plan") {
    if (!current) throw new Error("No active plan. Use subscribe.");
    const plan = command === "change-plan" ? parsePlan(args) : null;
    // A cancellation or a different price requires fresh approval before charging again.
    if (collection && (!plan || JSON.stringify(plan) !== JSON.stringify(collection.plan)))
      collection.enabled = false;
    const effective = followingMonth(period);
    if (last.effective !== effective || JSON.stringify(last.plan) !== JSON.stringify(plan))
      account.changes.push({ effective, recordedAt: now, plan });
  } else if (command === "bill" || command === "bill-all") {
    if (last) issue(account, now);
  } else if (command === "reconcile") {
    matchReceipt(loaded, args[0], now);
  } else if (command === "settle" || command === "void-invoice") {
    const invoice = account.invoices.find((row) => row.id === args[0]);
    if (!invoice) throw new Error("Unknown invoice for this company.");
    const kind = command === "settle" ? "paid" : "void";
    if (invoice.resolution && invoice.resolution.kind !== kind) throw new Error("Invoice already closed.");
    invoice.resolution ??= { kind, at: now };
  }
}

export function renewAccount(loaded, now) {
  const before = loaded.account.invoices.length;
  update(loaded, "bill", [], now);
  const issued = loaded.account.invoices.length - before;
  if (issued) saveBook(loaded);
  return issued;
}

function report({ account, book }, now) {
  if (!account.changes.length) return { company: account.company, status: "unsubscribed" };
  const summary = hostingSummary(account, now);
  const outstanding = {};
  for (const invoice of summary.invoices) {
    if (invoice.status === "open" || invoice.status === "past_due")
      outstanding[invoice.currency] = (outstanding[invoice.currency] ?? 0) + invoice.amountMinor;
  }
  const invoices = summary.invoices.map((row) => ({
    ...row,
    relayAcceptedAt: book.accepted[row.id] ?? null,
    receiptMatched: !!book.receipts[row.id],
    ...(book.collection && { collection: book.collection.attempts[row.id]?.status ?? "manual" })
  }));
  return {
    company: account.company,
    ...summary,
    ...(book.collection && { sandboxCollection: book.collection.enabled ? "enabled" : "disabled" }),
    invoices,
    outstandingMinor: outstanding,
    changes: account.changes
  };
}

// The caller holds the same lock used for registry changes and recovery.
// No routing changes, payment adapters, database credentials or network calls.
export function administerBilling(file, entries, [command, id, ...args], now) {
  const batch = command === "accounts" || command === "bill-all";
  const selected = batch ? entries : entries.filter((entry) => entry.id === id);
  if (!batch && !selected.length) throw new Error("Unknown company.");
  let root;
  try {
    root = stateRoot(file);
  } catch {
    throw new Error("Check the private COMPANY_STATE_DIR.");
  }
  const results = [];
  const failed = [];
  for (const entry of selected) {
    const base = { company: entry.id, route: entry.status };
    try {
      if (batch && !existsSync(join(root, entry.id))) {
        results.push({ ...base, status: "unmanaged" });
        continue;
      }
      const loaded = loadAccount(file, entry, { restore: command === "billing-restore" });
      if (!loaded) {
        if (!batch) throw new Error("Upgrade the stack with enable-hosting first.");
        results.push({ ...base, status: "upgrade_required" });
        continue;
      }
      if (command === "billing-backup") {
        return JSON.stringify({ ...base, revision: saveBook(loaded, false) });
      }
      if (command === "bill" || command === "bill-all") renewAccount(loaded, now);
      else if (!["account", "accounts", "billing-restore"].includes(command)) {
        const before = JSON.stringify(loaded.book);
        update(loaded, command, args, now);
        if (before !== JSON.stringify(loaded.book)) saveBook(loaded);
      }
      const result = report(loaded, now);
      if (!batch) return JSON.stringify({ ...base, ...result }, null, 2);
      results.push({
        ...base,
        status: result.status,
        plan: result.plan?.code,
        renewal: result.renewal?.code ?? null,
        outstandingMinor: result.outstandingMinor,
        pastDue: result.invoices?.filter((row) => row.status === "past_due").length
      });
    } catch (error) {
      if (!batch) throw error;
      failed.push(entry.id);
    }
  }
  if (failed.length)
    throw new Error("Check hosting accounts and retry. Failed companies: " + failed.join(", "));
  return JSON.stringify(results, null, 2);
}
