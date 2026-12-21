import { lstatSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { formatMinorUnits } from "@ihatestubhub/core";
import { directoryFor, readPrivate, stateRoot } from "./company-stack.mjs";
import { loadAccount, saveBook } from "./billing-store.mjs";
import { renewAccount } from "./subscriptions.mjs";

const settings = z.strictObject({
  company: z.string(),
  recipient: z.email().max(254),
  url: z.url({ protocol: /^https$/ }).refine((raw) => {
    const url = new URL(raw);
    return !url.username && !url.password && !url.search && !url.hash;
  }),
  token: z.string().regex(/^[!-~]{16,1024}$/)
});

function deliveryConfig(file, id) {
  const path = join(directoryFor(file, id, false), "billing-delivery.private.json");
  if (!lstatSync(path, { throwIfNoEntry: false })) return null;
  const config = settings.parse(readPrivate(path));
  if (config.company !== id) throw new Error();
  return config;
}

async function notify(config, invoice) {
  const { id, period, plan, issuedAt, dueAt } = invoice;
  const { code, amountMinor, currency, monthlyEvents } = plan;
  const subject = "Hosting invoice · " + config.company + " · " + period;
  const text = [
    subject,
    "Invoice " + id,
    "Plan " + code + " · " + monthlyEvents + " events per month",
    "Total " + formatMinorUnits(amountMinor, currency, "en") + " " + currency,
    "Issued " + new Date(issuedAt).toISOString(),
    "Due " + new Date(dueAt).toISOString(),
    "Review this invoice in Organizer studio → Hosting. Contact your hosting operator for payment instructions."
  ].join("\n");
  const response = await fetch(config.url, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(8000),
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + config.token,
      "idempotency-key": id
    },
    body: JSON.stringify({
      to: config.recipient,
      company: config.company,
      subject,
      text,
      invoice: { id, period, code, amountMinor, currency, monthlyEvents, issuedAt, dueAt }
    })
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error();
}

function pending(loaded) {
  return loaded.account.invoices.filter((row) => !row.resolution && !loaded.book.accepted[row.id]);
}

// Scheduled runs issue only for explicitly configured companies. Manual
// delivery retries existing invoices without creating fresh obligations.
export async function runBilling(file, ids, scheduled, locked, clock = Date.now) {
  let root;
  try {
    root = stateRoot(file);
  } catch {
    throw new Error("Check the private COMPANY_STATE_DIR.");
  }
  const results = [];
  const failures = [];
  const now = clock();
  for (const id of ids) {
    const result = { company: id, issued: 0, accepted: 0 };
    try {
      const queue = locked(id, (entry) => {
        if (scheduled && !lstatSync(join(root, id), { throwIfNoEntry: false })) return null;
        if (!deliveryConfig(file, id)) {
          if (scheduled) return null;
          throw new Error();
        }
        const loaded = loadAccount(file, entry);
        if (!loaded) throw new Error();
        if (scheduled) result.issued = renewAccount(loaded, now);
        return pending(loaded).map((row) => row.id);
      });
      if (!queue) {
        results.push({ ...result, status: "skipped" });
        continue;
      }
      for (const invoiceId of queue) {
        const message = locked(id, (entry) => {
          const loaded = loadAccount(file, entry);
          const invoice = pending(loaded).find((row) => row.id === invoiceId);
          if (!invoice) return null;
          const config = deliveryConfig(file, id);
          if (!config) throw new Error();
          return { invoice, config, project: loaded.account.project };
        });
        if (!message) continue;
        await notify(message.config, message.invoice);
        locked(id, (entry) => {
          const loaded = loadAccount(file, entry);
          if (loaded.account.project !== message.project) throw new Error();
          loaded.book.accepted[invoiceId] = clock();
          saveBook(loaded, false);
        });
        result.accepted++;
      }
      results.push({ ...result, status: "ok" });
    } catch {
      failures.push(id);
    }
  }
  if (failures.length)
    throw new Error(
      "Billing incomplete for " +
        failures.join(", ") +
        ". Check the private delivery settings, relay and account. Review account and retry with the same invoice IDs."
    );
  return JSON.stringify(results, null, 2);
}
