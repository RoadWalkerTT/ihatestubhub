import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  followingMonth,
  hostingMonth,
  hostingAccount,
  hostingPlan,
  hostingSummary,
  planFor
} from "@ihatestubhub/core";
import { directoryFor, hostingDirectory, openState, stateRoot, writeHosting } from "./company-stack.mjs";

export const billingCommands = {
  accounts: 1,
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

function loadAccount(file, entry) {
  try {
    const dir = directoryFor(file, entry.id, false);
    const state = openState(dir, entry, false);
    if (!state.initialized || state.selfHost) throw new Error();
    if (!state.hostingVersion) return null;
    const folder = hostingDirectory(dir);
    const path = join(folder, "account.json");
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.mode & 0o022) throw new Error();
    const account = hostingAccount.parse(JSON.parse(readFileSync(path, "utf8")));
    if (account.company !== entry.id || account.project !== state.project) throw new Error();
    return { folder, account };
  } catch {
    throw new Error("Hosting account unavailable. Check the managed stack, account file and permissions.");
  }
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

function update(account, command, args, now) {
  const period = hostingMonth(now);
  const current = planFor(account, period);
  const last = account.changes.at(-1);
  if (
    (last && last.recordedAt > now) ||
    account.invoices.some((row) => (row.resolution?.at ?? row.issuedAt) > now)
  )
    throw new Error("Check the billing clock before proceeding.");
  if (command === "subscribe") {
    if (current) throw new Error("Already subscribed. Use change-plan for next month.");
    account.changes.push({ effective: period, recordedAt: now, plan: parsePlan(args) });
    issue(account, now);
  } else if (command === "change-plan" || command === "cancel-plan") {
    if (!current) throw new Error("No active plan. Use subscribe.");
    const plan = command === "change-plan" ? parsePlan(args) : null;
    const effective = followingMonth(period);
    if (last.effective !== effective || JSON.stringify(last.plan) !== JSON.stringify(plan))
      account.changes.push({ effective, recordedAt: now, plan });
  } else if (command === "bill" || command === "bill-all") {
    if (last) issue(account, now);
  } else if (command === "settle" || command === "void-invoice") {
    const invoice = account.invoices.find((row) => row.id === args[0]);
    if (!invoice) throw new Error("Unknown invoice for this company.");
    const kind = command === "settle" ? "paid" : "void";
    if (invoice.resolution && invoice.resolution.kind !== kind) throw new Error("Invoice already closed.");
    invoice.resolution ??= { kind, at: now };
  }
}

function report(account, now) {
  if (!account.changes.length) return { company: account.company, status: "unsubscribed" };
  const summary = hostingSummary(account, now);
  const outstanding = {};
  for (const invoice of summary.invoices) {
    if (invoice.status === "open" || invoice.status === "past_due")
      outstanding[invoice.currency] = (outstanding[invoice.currency] ?? 0) + invoice.amountMinor;
  }
  return { company: account.company, ...summary, outstandingMinor: outstanding, changes: account.changes };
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
      const loaded = loadAccount(file, entry);
      if (!loaded) {
        if (!batch) throw new Error("Upgrade the stack with enable-hosting first.");
        results.push({ ...base, status: "upgrade_required" });
        continue;
      }
      const { folder, account } = loaded;
      if (command !== "account" && command !== "accounts") {
        const before = JSON.stringify(account);
        update(account, command, args, now);
        if (before !== JSON.stringify(account)) {
          try {
            writeHosting(folder, hostingAccount.parse(account));
          } catch {
            throw new Error("Cannot save hosting account. Check storage and retry.");
          }
        }
      }
      const result = report(account, now);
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
