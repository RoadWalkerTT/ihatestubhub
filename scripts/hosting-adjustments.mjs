// The original paid invoice remains closed. Refunds and bank disputes are
// recorded against its verified payment, never converted to a new obligation.
import { isDeepStrictEqual as same } from "node:util";
import { saveBook, stopCollection } from "./billing-store.mjs";

function check(ok) {
  if (!ok) throw new Error("Hosting payment review required.");
}

export function contested(row) {
  return ["needs_response", "under_review", "unverified"].includes(row?.dispute);
}
export function needsReview(row) {
  return contested(row) || ["submitting", "pending"].includes(row?.refund);
}

// Temporary sandbox keys can read the payment's charge but may lack
// dispute detail access. A 403 alone is never proof of an undisputed payment.
async function readDisputes(stripe, intent, query) {
  try {
    return await stripe.disputes.list(query);
  } catch (error) {
    if (error.statusCode !== 403 || !intent.latest_charge) throw error;
    const charge = await stripe.charges.retrieve(intent.latest_charge);
    check(
      charge.object === "charge" &&
        charge.id === intent.latest_charge &&
        charge.payment_intent === intent.id &&
        charge.customer === intent.customer &&
        charge.payment_method === intent.payment_method &&
        charge.status === "succeeded" &&
        charge.captured === true &&
        charge.livemode === false &&
        charge.currency === intent.currency &&
        charge.amount_captured === intent.amount_received &&
        typeof charge.disputed === "boolean"
    );
    return { data: [], has_more: false, unverified: charge.disputed };
  }
}

async function adjustments(stripe, intent, plan, previous) {
  const query = { payment_intent: intent.id, limit: 100 };
  const [refunds, disputes] = await Promise.all([
    stripe.refunds.list(query),
    readDisputes(stripe, intent, query)
  ]);
  const result = { ...previous, intent: intent.id };
  check(!refunds.has_more && !disputes.has_more && disputes.data.length <= 1);
  const matches = (row) =>
    row.payment_intent === intent.id &&
    row.currency === intent.currency &&
    Number.isSafeInteger(row.amount) &&
    row.amount > 0 &&
    row.amount <= intent.amount_received;
  if (refunds.data.length) {
    let sum = 0,
      failed = 0,
      pending = false;
    const ids = new Set();
    for (const row of refunds.data) {
      check(matches(row) && row.object === "refund" && row.livemode !== true && row.id && !ids.has(row.id));
      ids.add(row.id);
      if (row.status === "succeeded") sum += row.amount;
      else if (["pending", "requires_action"].includes(row.status)) pending = true;
      else if (row.status === "failed") failed += row.amount;
      else check(row.status === "canceled");
    }
    const scale = plan.currency === "TWD" ? 100 : 1;
    // Stripe can report success before a bank rejects the refund. Allow the
    // total to fall only when the provider also returns the failed amount.
    check(
      sum <= intent.amount_received &&
        sum % scale === 0 &&
        sum + failed >= (previous.refundedMinor ?? 0) * scale
    );
    if (sum) result.refundedMinor = sum / scale;
    else delete result.refundedMinor;
    result.refund = pending
      ? "pending"
      : sum === intent.amount_received
        ? "refunded"
        : sum
          ? "partial"
          : "failed";
  }
  if (disputes.unverified) result.dispute = "unverified";
  const [dispute] = disputes.data;
  if (dispute) {
    check(matches(dispute) && dispute.object === "dispute" && dispute.livemode === false);
    const status = dispute.status.replace(/^(warning_|appeal_)/, "");
    check(["won", "lost", "prevented", "closed", "needs_response", "under_review"].includes(status));
    result.dispute = status === "prevented" ? "closed" : status;
  }
  return result;
}

export async function reviewPaid({
  stripe,
  auth,
  attempt,
  invoice,
  intent,
  access,
  clock,
  refund,
  metadata,
  key
}) {
  check(!attempt.intent || attempt.intent === intent.id);
  let current = attempt;
  function store(next) {
    if (same(current, next)) return;
    access((loaded) => {
      const book = loaded.book;
      const active = book.collection;
      // A signed callback may have persisted this exact provider result
      // while the operator was awaiting the refund response.
      if (
        active?.accountId === auth.accountId &&
        active.customer === auth.customer &&
        loaded.account.project === metadata.project &&
        same(active.attempts[invoice.id], next)
      ) {
        current = next;
        return;
      }
      check(
        active?.accountId === auth.accountId &&
          active.customer === auth.customer &&
          loaded.account.project === metadata.project &&
          same(active.attempts[invoice.id], current)
      );
      active.attempts[invoice.id] = next;
      if ((contested(next) || next.dispute === "lost") && next.dispute !== current.dispute)
        stopCollection(book, "dispute", clock());
      saveBook(loaded, false);
      current = next;
    });
  }
  store(await adjustments(stripe, intent, invoice.plan, current));
  if (refund && current.refund !== "refunded") {
    check(!contested(current) && current.dispute !== "lost");
    if (!current.refund || ["requested", "submitting"].includes(current.refund)) {
      // Save intent to refund before the network call. Only an explicit operator
      // command may resubmit, with this same key and only after a provider read.
      store({ ...current, refund: "submitting" });
      await stripe.refunds.create(
        { payment_intent: intent.id, amount: intent.amount_received, metadata },
        { idempotencyKey: key + ":refund" }
      );
      store(await adjustments(stripe, intent, invoice.plan, current));
    }
  }
  return refund ? current.refund : current.status;
}
