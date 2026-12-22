import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

// Keep the fake at the Stripe SDK boundary. The application still does all
// reservation, confirmation, fulfillment, reconciliation and refund work.
export function fakeStripe(writes, buyerCard = "pm_card_visa") {
  const objects = new Map();
  const add = (prefix, fields) => {
    const id = prefix + randomUUID();
    const row = { id, livemode: false, ...fields };
    writes.push(prefix);
    objects.set(id, row);
    return row;
  };
  const retrieve = async id => objects.get(id);
  return {
    paymentMethods: {
      async retrieve(method) {
        assert.equal(method, "pm_card_visa");
        return { object: "payment_method", livemode: false, type: "card", card: { brand: "visa" }, customer: null };
      }
    },
    customers: {
      create: async body => add("cus_", body),
      async del(id) {
        writes.push("delete");
        return { id, deleted: objects.delete(id) };
      }
    },
    setupIntents: {
      async create(body) {
        assert.ok(body.confirm && objects.has(body.customer) && body.payment_method === buyerCard);
        return add("seti_", { ...body, status: "succeeded", payment_method: "pm_" + randomUUID() });
      },
      retrieve
    },
    paymentIntents: {
      async create(body) {
        assert.equal(body.amount, 100);
        assert.equal(body.currency, "usd");
        if (body.confirm) assert.equal(body.payment_method, "pm_card_visa");
        return add("pi_", {
          ...body, status: body.confirm ? "succeeded" : "requires_confirmation",
          amount_received: body.confirm ? body.amount : 0
        });
      },
      async confirm(id, body, options) {
        writes.push("confirm");
        const intent = objects.get(id);
        assert.equal(intent.status, "requires_confirmation");
        assert.equal(body.off_session, true);
        assert.equal(options.idempotencyKey, "waitlist-confirm:" + intent.metadata.checkoutId);
        return Object.assign(intent, { status: "succeeded", amount_received: intent.amount });
      },
      retrieve
    },
    refunds: {
      async create(body, options) {
        const seller = objects.get(body.payment_intent);
        assert.ok(seller.confirm && seller.amount_received === body.amount);
        assert.equal(options.idempotencyKey, body.metadata.settlement);
        return add("re_", { ...body, currency: seller.currency, status: "succeeded" });
      },
      retrieve
    }
  };
}
