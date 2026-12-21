import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { directoryFor, readPrivate } from "../company-stack.mjs";

// Supply a fresh receipt input for each attempt. Recovery must preserve the
// operator's reservation across companies, independent of this temporary file.
async function reconcile(run, file, company, invoice, reference) {
  const path = join(directoryFor(file, company, false), "receipt.private.json");
  const { id: invoiceId, amountMinor, currency } = invoice;
  writeFileSync(path, JSON.stringify({ company, invoiceId, amountMinor, currency, reference }), {
    flag: "wx", mode: 0o600
  });
  try {
    return JSON.parse(await run("reconcile", company, invoiceId));
  } finally {
    unlinkSync(path);
  }
}

async function records(run, ids, file) {
  const result = [];
  for (const id of ids) {
    // Read the existing head before any operation that might create a new one.
    const revision = readPrivate(join(directoryFor(file, id, false), "billing-head.private.json"));
    const { company, changes, invoices, outstandingMinor } = JSON.parse(await run("account", id));
    assert.ok(company === id && invoices.length === 1);
    result.push({ company, revision, changes, invoices, outstandingMinor });
  }
  return result;
}

export async function seedBilling(run, ids, file) {
  const [paid, open] = ids;
  const account = JSON.parse(await run("subscribe", paid, "community", "USD", "1900", "20", "7"));
  await run("subscribe", open, "venue", "EUR", "2900", "30", "7");
  const reference = randomUUID();
  await reconcile(run, file, paid, account.invoices[0], reference);
  for (const id of ids) await run("billing-backup", id);
  const before = await records(run, ids, file);
  const [settled, pending] = before.map(row => row.invoices[0]);
  assert.ok(settled.id !== pending.id && settled.status === "paid" && settled.receiptMatched);
  assert.ok(pending.status === "open" && !pending.receiptMatched && before[1].outstandingMinor.EUR === 2900);
  return { before, reference };
}

export async function verifyBilling(run, ids, { before, reference }, file) {
  const [paid, open] = ids;
  const verify = async () => {
    assert.ok(isDeepStrictEqual(await records(run, ids, file), before), "Billing records changed.");
  };
  await verify();
  // Attempt reuse first. Replaying the legitimate receipt first could recreate
  // a missing root reservation and hide data loss.
  await assert.rejects(reconcile(run, file, open, before[1].invoices[0], reference), /Receipt not matched/);
  await reconcile(run, file, paid, before[0].invoices[0], reference);
  await verify();
  return { paid: 1, open: 1, receipts: 1, rejectedReuse: 1 };
}
