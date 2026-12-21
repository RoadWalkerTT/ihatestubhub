// The API only sees account.json. Delivery acknowledgements, receipt fingerprints
// and recovery snapshots stay in the operator's private state, outside that mount.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { hostingAccount, hostingPlan } from "@ihatestubhub/core";
import {
  directoryFor,
  hostingDirectory,
  openState,
  readPrivate,
  writeHosting,
  writePrivate
} from "./company-stack.mjs";

const fingerprint = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const digest = z.string().regex(/^[a-f0-9]{64}$/);
// Keep earlier manual snapshots byte-compatible. A provider binding is optional
// and private. No Stripe identifiers are published to the tenant API.
const collection = z.strictObject({
  accountId: z.string().regex(/^acct_[A-Za-z0-9]+$/),
  customer: z.string().regex(/^cus_[A-Za-z0-9]+$/),
  method: z.string().regex(/^pm_[A-Za-z0-9]+$/),
  enabled: z.boolean(),
  plan: hostingPlan,
  since: z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/),
  attempts: z.record(
    z.uuid(),
    z.strictObject({
      remote: z
        .string()
        .regex(/^in_[A-Za-z0-9]+$/)
        .nullable(),
      status: z.enum(["draft", "submitted", "failed", "paid", "released"]),
      number: z.number().int().nonnegative()
    })
  )
});
const snapshot = z
  .strictObject({
    version: z.literal(1),
    account: hostingAccount,
    accepted: z.record(z.uuid(), z.number().int().positive()),
    receipts: z.record(z.uuid(), digest),
    collection: collection.optional()
  })
  .refine(({ account, accepted, receipts, collection }) => {
    const attempts = Object.entries(collection?.attempts ?? {});
    const ids = attempts.map(([, row]) => row.remote).filter(Boolean);
    const invoices = new Map(account.invoices.map((row) => [row.id, row]));
    return (
      ids.length === new Set(ids).size &&
      attempts.every(([id, row]) => {
        const invoice = invoices.get(id);
        if (!invoice || (!["draft", "released"].includes(row.status) && !row.remote)) return false;
        if (row.status === "released") return true;
        if (row.status === "paid") return invoice.resolution?.kind === "paid";
        return !invoice.resolution;
      }) &&
      Object.keys(accepted).every((id) => invoices.has(id)) &&
      Object.keys(receipts).every((id) => invoices.get(id)?.resolution?.kind === "paid") &&
      new Set(Object.values(receipts)).size === Object.keys(receipts).length
    );
  });

const exists = (path) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
const headPath = (dir) => join(dir, "billing-head.private.json");
const backupPath = (dir, key) => join(dir, "billing-" + key + ".private.json");
function latest(dir) {
  if (!exists(headPath(dir))) {
    // Do not silently forget recorded deliveries if only the pointer was lost.
    if (readdirSync(dir).some((name) => /^billing-[a-f0-9]{64}\.private\.json$/.test(name)))
      throw new Error();
    return null;
  }
  const key = digest.parse(readPrivate(headPath(dir)));
  const saved = snapshot.parse(readPrivate(backupPath(dir, key)));
  if (fingerprint(saved) !== key) throw new Error();
  return saved;
}

export function loadAccount(file, entry, { restore = false } = {}) {
  try {
    const dir = directoryFor(file, entry.id, false);
    const state = openState(dir, entry, false);
    if (!state.initialized || state.selfHost) throw new Error();
    if (!state.hostingVersion) return null;
    const folder = hostingDirectory(dir);
    const path = join(folder, "account.json");
    const saved = latest(dir);
    const bound = (account) => account.company === entry.id && account.project === state.project;
    if (saved && !bound(saved.account)) throw new Error();
    if (restore) {
      if (exists(path) || !saved) throw new Error();
      writeHosting(folder, saved.account);
    }
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.mode & 0o022) throw new Error();
    const account = hostingAccount.parse(JSON.parse(readFileSync(path, "utf8")));
    if (!bound(account) || (saved && fingerprint(account) !== fingerprint(saved.account))) throw new Error();
    const book = saved ?? { version: 1, account, accepted: {}, receipts: {} };
    return { dir, folder, book, account: book.account };
  } catch {
    if (restore)
      throw new Error(
        "Restore refused. A missing account file and its matching current private backup are required."
      );
    throw new Error(
      "Hosting account unavailable. Check the managed stack, account file, billing backup and permissions."
    );
  }
}

// Commit the verified private snapshot first. If publication is interrupted,
// the operator can recover the committed invoice IDs without issuing new ones.
export function saveBook({ dir, folder, book }, publish = true) {
  try {
    const data = snapshot.parse(book);
    const key = fingerprint(data);
    const path = backupPath(dir, key);
    if (!exists(path)) writePrivate(path, data);
    if (fingerprint(readPrivate(path)) !== key) throw new Error();
    writePrivate(headPath(dir), key);
    if (publish) writeHosting(folder, data.account);
    return key;
  } catch {
    throw new Error(
      "Cannot save hosting account. Verify the latest billing backup and storage before retrying."
    );
  }
}

const receipt = z.strictObject({
  company: z.string(),
  invoiceId: z.uuid(),
  currency: z.string(),
  amountMinor: z.number().int().positive(),
  reference: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/)
});

// The caller holds the operator registry lock. Reserve the independent payment
// reference across companies before settlement. An interrupted match can retry
// only against the same project and invoice.
export function matchReceipt({ dir, book, account }, id, now) {
  try {
    const input = receipt.parse(readPrivate(join(dir, "receipt.private.json")));
    const invoice = account.invoices.find((row) => row.id === id);
    if (
      !invoice ||
      input.company !== account.company ||
      input.invoiceId !== id ||
      input.amountMinor !== invoice.plan.amountMinor ||
      input.currency !== invoice.plan.currency ||
      invoice.resolution?.kind === "void"
    )
      throw new Error();
    const key = fingerprint(input.reference);
    if (invoice.resolution && book.receipts[id] !== key) throw new Error();
    const claim = join(dirname(dir), "receipt-" + key + ".private.json");
    const binding = { project: account.project, invoiceId: id };
    if (exists(claim)) {
      const prior = readPrivate(claim);
      if (prior.project !== binding.project || prior.invoiceId !== id) throw new Error();
    } else writePrivate(claim, binding);
    invoice.resolution ??= { kind: "paid", at: now };
    book.receipts[id] = key;
  } catch {
    throw new Error(
      "Receipt not matched. Check the private file, company, invoice, amount, currency and unused reference."
    );
  }
}
