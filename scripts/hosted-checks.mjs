// Only the disposable organizer trial uses these checks. A browser return,
// a paid flag or a different successful payment cannot prove a challenge.
import assert from "node:assert/strict";

export function checkApproval(book, replacement) {
  const { studio, collection } = book;
  const [first, second] = studio.history;
  assert.equal(studio.history.length, replacement ? 2 : 1);
  assert.ok(collection.enabled && !studio.pending && first.actor && first.action === "grant");
  assert.equal(studio.last4, replacement ? "3184" : "4242");
  if (replacement) {
    assert.equal(second.action, "replace");
    assert.equal(second.actor, first.actor);
    assert.notEqual(second.method, first.method);
    assert.notEqual(second.revision, first.revision);
    assert.equal(second.period, first.period);
    assert.deepEqual(second.plan, first.plan);
  }
  assert.equal(collection.method, studio.history.at(-1).method);
  assert.deepEqual(collection.attempts, {});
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

export async function verifyChallenge(stripe, customer, attempt) {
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
      card?.last4 === "3184" &&
      card.three_d_secure?.authentication_flow === "challenge" &&
      card.three_d_secure.result === "authenticated"
  );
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
