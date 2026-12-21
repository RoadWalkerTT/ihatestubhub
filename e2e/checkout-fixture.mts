import { expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import Stripe from "stripe";
import { StripePaymentAdapter } from "../apps/api/dist/adapters/payment.js";

const checkoutSite = "https://checkout.example.invalid";

// Use the real Stripe adapter with in-memory SDK responses. The application's
// checkout, fulfillment, wallet, gate and payment review endpoints share one ledger.
export function checkoutFixture(origin: string, allowedAmounts = [2500]) {
  let amount = 2500;
  let expired = false;
  const id = "cs_" + randomUUID();
  let checkoutId = "";
  let paid = false;
  let creations = 0;
  let cancel = "",
    success = "";
  const httpClient = Stripe.createFetchHttpClient(async (url, init = {}) => {
    const path = new URL(url instanceof Request ? url.url : url).pathname;
    if (init.method === "POST" && path === "/v1/checkout/sessions") {
      const form = Object.fromEntries(new URLSearchParams(String(init.body)));
      if (!form.client_reference_id || !form.success_url || !form.cancel_url)
        throw new Error("Checkout requires a reference and both return URLs.");
      checkoutId = form.client_reference_id;
      amount = Number(form["line_items[0][price_data][unit_amount]"]);
      expect(allowedAmounts).toContain(amount);
      expect(form["line_items[0][price_data][currency]"]).toBe("usd");
      expect(form["payment_intent_data[metadata][checkoutId]"]).toBe(checkoutId);
      expect(new Headers(init.headers).get("idempotency-key")).toBe("checkout:" + checkoutId);
      success = form.success_url;
      cancel = form.cancel_url;
      expect(success).toBe(origin + "/?checkout=" + checkoutId);
      expect(cancel).toBe(success + "&cancelled=1");
      creations++;
      return Response.json({ id, livemode: false });
    }
    if (init.method === "POST" && path === "/v1/checkout/sessions/" + id + "/expire") {
      expired = !paid;
      return Response.json({ id, livemode: false });
    }
    expect(init.method).toBe("GET");
    expect(path).toBe("/v1/checkout/sessions/" + id);
    return Response.json({
      id,
      livemode: false,
      mode: "payment",
      client_reference_id: checkoutId,
      metadata: { checkoutId },
      amount_total: amount,
      currency: "usd",
      url: checkoutSite + "/" + id,
      status: paid ? "complete" : expired ? "expired" : "open",
      payment_status: paid ? "paid" : "unpaid",
      payment_intent: paid
        ? {
            id: "pi_" + checkoutId,
            metadata: { checkoutId },
            status: "succeeded",
            currency: "usd",
            amount_received: amount
          }
        : null
    });
  });
  const client = new Stripe(randomUUID(), { httpClient, maxNetworkRetries: 0 });
  return {
    adapter: Object.assign(new StripePaymentAdapter(client, origin), { stripeLiveMode: false }),
    url: checkoutSite + "/" + id,
    get amount() { return amount; },
    get cancel() {
      return cancel;
    },
    get success() {
      return success;
    },
    get creations() {
      return creations;
    },
    complete() {
      paid = true;
      return JSON.stringify({
        id: "evt_" + randomUUID(),
        livemode: false,
        type: "checkout.session.completed",
        data: { object: { id, client_reference_id: checkoutId, payment_status: "paid" } }
      });
    }
  };
}
