import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { StripePaymentAdapter } from "../../apps/api/dist/adapters/payment.js";
import { signStripeWebhookPayload } from "../../apps/api/dist/services/webhook.service.js";

// No SDK credentials or network calls. The application still runs its Stripe
// adapter, validates receipts and accepts notifications through the public proxy.
export function makePayments(company) {
  const sessions = new Map();
  const refunds = new Map();
  const sessionId = (checkout) => "cs_" + company + "_" + checkout;
  const intentId = (checkout) => "pi_" + company + "_" + checkout;
  const checkout = {
    sessions: {
      async create(body, options) {
        const ref = body.client_reference_id;
        const id = sessionId(ref);
        assert.ok(options.idempotencyKey === "checkout:" + ref);
        const { currency, unit_amount: amount_total } = body.line_items[0].price_data;
        if (!sessions.has(id)) sessions.set(id, {
          ...body, id, currency, amount_total, status: "open", payment_status: "unpaid",
          url: "https://checkout.example.invalid/" + id
        });
        return { id };
      },
      async retrieve(id) {
        return sessions.get(id);
      },
      async expire(id) {
        const session = sessions.get(id);
        if (session.status === "open") session.status = "expired";
      }
    }
  };
  const adapter = new StripePaymentAdapter({
    checkout,
    refunds: {
      async create(body, { idempotencyKey }) {
        const ref = idempotencyKey.slice("direct-refund:".length);
        const session = sessions.get(sessionId(ref));
        assert.ok(session?.payment_intent?.id === body.payment_intent && session.amount_total === body.amount);
        if (!refunds.has(ref)) refunds.set(ref, {
          ...body, id: "re_" + randomUUID(), status: "succeeded", currency: session.currency
        });
        return refunds.get(ref);
      }
    }
  }, "https://" + company + ".example.invalid");
  function complete(ref) {
    const session = sessions.get(sessionId(ref));
    assert.ok(session);
    session.status = "complete";
    session.payment_status = "paid";
    session.payment_intent = {
      id: intentId(ref), status: "succeeded", amount_received: session.amount_total,
      currency: session.currency, metadata: session.payment_intent_data.metadata
    };
    return { id: session.id, client_reference_id: ref };
  }
  return { adapter, complete, intentId, refunds };
}

// Race the browser return against a signed callback and its exact replay.
// Poll once more after reconciliation for late payments that require a refund.
export async function settle(site, checkoutId, token, metric = "lottery", late = false) {
  const object = site.payments.complete(checkoutId);
  const body = JSON.stringify({
    id: randomUUID(), type: "checkout.session.completed", livemode: false, data: { object }
  });
  const headers = { "stripe-signature": signStripeWebhookPayload(body, site.webhookSecret) };
  const notify = async (op) => {
    const data = await site.call("/webhooks/stripe", { body, headers, metric: metric + op });
    assert.ok(data.processed && data.action === "CHECKOUT_CHECKED");
  };
  const poll = () => site.call("/api/checkout/" + checkoutId + "/status", {
    token, body: {}, metric: metric + ".poll"
  });
  const [result] = await Promise.all([poll(), notify(".callback"), notify(".replay")]);
  const final = late ? await poll() : result;
  assert.ok(final.checkoutId === checkoutId && final.status === (late ? "REFUNDED" : "PAID"));
  return final;
}
