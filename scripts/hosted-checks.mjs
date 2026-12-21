// Only the disposable organizer trial uses these checks. A browser return,
// a paid flag or a different successful payment cannot prove a challenge.
import assert from "node:assert/strict";

export function checkApproval(book, replacement, stage = () => {}) {
  const { studio, collection } = book;
  const [first, second] = studio.history;
  const label = replacement ? "replacement" : "first approval";
  stage(label + " history length");
  assert.equal(studio.history.length, replacement ? 2 : 1);
  stage(label + " active consent");
  assert.ok(collection.enabled && !studio.pending && first.actor && first.action === "grant");
  stage(label + " test card selection");
  assert.equal(studio.last4, replacement ? "3184" : "4242");
  if (replacement) {
    stage("replacement approval action");
    assert.equal(second.action, "replace");
    stage("replacement administrator match");
    assert.equal(second.actor, first.actor);
    stage("replacement method changed");
    assert.notEqual(second.method, first.method);
    stage("replacement consent revision");
    assert.notEqual(second.revision, first.revision);
    stage("replacement billing terms");
    assert.equal(second.period, first.period);
    assert.deepEqual(second.plan, first.plan);
  }
  stage(label + " active method match");
  assert.equal(collection.method, studio.history.at(-1).method);
  stage(label + " prior collection attempts");
  assert.deepEqual(collection.attempts, {});
}

export async function checkBeforeBilling(stripe, customer, metadata, book, stage) {
  checkApproval(book, true, stage);
  stage("sandbox customer match");
  assert.ok(customer && customer === book.collection.customer && customer === book.studio.customer);
  stage("Stripe invoice lookup before billing");
  const rows = await trialInvoices(stripe, customer, metadata);
  stage("unexpected existing invoice before billing");
  assert.equal(rows.length, 0);
}

export function failureCategory(error) {
  // Never print the provider response, assertion operands or identifiers.
  if (Number.isInteger(error?.statusCode) && error.statusCode >= 400 && error.statusCode < 600)
    return " (HTTP " + error.statusCode + ")";
  if (error?.name === "AbortError") return " (interrupted)";
  if (error?.name === "TimeoutError") return " (timed out)";
  if (error?.type === "StripeConnectionError") return " (Stripe connection)";
  if (error?.code === "ERR_ASSERTION") return " (check failed)";
  return "";
}

export function checkWithdrawal(book, invoice) {
  const { studio, collection } = book;
  const [first, second, last] = studio.history;
  assert.equal(studio.history.length, 3);
  assert.equal(last.action, "withdraw");
  assert.ok(first.actor && first.actor === last.actor && second.actor === last.actor);
  assert.ok(!collection.enabled && !studio.pending);
  assert.deepEqual(Object.keys(collection.attempts), [invoice]);
  const attempt = collection.attempts[invoice];
  assert.equal(attempt.status, "paid");
  assert.equal(attempt.number, 1);
  assert.equal(attempt.method, second.method);
  assert.ok(!attempt.dispute && !attempt.refund);
}

export async function verifyChallenge(stripe, customer, attempt, stage = () => {}) {
  stage("paid intent on the replacement card");
  assert.ok(customer && attempt.intent && attempt.method && attempt.status === "paid");
  const intent = await stripe.paymentIntents.retrieve(attempt.intent);
  assert.ok(
    intent.id === attempt.intent &&
      intent.livemode === false &&
      intent.customer === customer &&
      intent.status === "succeeded" &&
      intent.payment_method === attempt.method &&
      intent.amount_received === 1900 &&
      intent.currency === "usd" &&
      intent.latest_charge
  );
  stage("charge lookup and payment match");
  const charge = await stripe.charges.retrieve(intent.latest_charge);
  const card = charge.payment_method_details?.card;
  assert.ok(
    charge.object === "charge" &&
      charge.id === intent.latest_charge &&
      charge.livemode === false &&
      charge.payment_intent === intent.id &&
      charge.customer === customer &&
      charge.payment_method === attempt.method &&
      charge.status === "succeeded" &&
      charge.captured === true &&
      charge.amount_captured === 1900 &&
      charge.currency === "usd" &&
      card?.last4 === "3184"
  );
  stage("3D Secure challenge flow");
  assert.equal(card.three_d_secure?.authentication_flow, "challenge");
  stage("3D Secure authentication result");
  assert.equal(card.three_d_secure.result, "authenticated");
}

export async function trialInvoices(stripe, customer, metadata) {
  const page = await stripe.invoices.list({ customer, limit: 2 });
  assert.ok(
    !page.has_more &&
      page.data.every(
        (row) =>
          row.customer === customer &&
          row.livemode === false &&
          Object.entries(metadata).every(([key, value]) => row.metadata?.[key] === value)
      )
  );
  return page.data;
}

export async function cleanupTrial(stripe, customer, metadata, pending) {
  const owner = await stripe.customers.retrieve(customer);
  assert.ok(
    owner.id === customer &&
      owner.livemode === false &&
      Object.entries(metadata).every(([key, value]) => owner.metadata?.[key] === value)
  );
  try {
    if (pending) {
      const session = await stripe.checkout.sessions.retrieve(pending.session);
      assert.ok(
        session.id === pending.session &&
          session.mode === "setup" &&
          session.livemode === false &&
          session.customer === customer
      );
      if (session.status === "open")
        assert.equal((await stripe.checkout.sessions.expire(session.id)).status, "expired");
    }
    for (const row of await trialInvoices(stripe, customer, metadata)) {
      if (row.status === "open") assert.equal((await stripe.invoices.voidInvoice(row.id)).status, "void");
    }
  } finally {
    assert.equal((await stripe.customers.del(customer)).deleted, true);
  }
}
