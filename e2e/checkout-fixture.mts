import { expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import Stripe from "stripe";
import { StripePaymentAdapter } from "../apps/api/dist/adapters/payment.js";

const checkoutSite = "https://checkout.example.invalid";
const checkoutRoute = /^https:\/\/checkout\.example\.invalid\/(cs_[a-f0-9-]{36})$/;
const paymentRoute = /^https:\/\/checkout\.example\.invalid\/(cs_[a-f0-9-]{36})\/pay$/;

type Session = {
  id: string;
  checkoutId: string;
  amount: number;
  success: string;
  cancel: string;
  paid: boolean;
  expired: boolean;
};

// Use the real Stripe adapter with in-memory SDK responses. The application's
// checkout, fulfillment, wallet, gate and payment review endpoints share one ledger.
export function checkoutFixture(origin: string, allowedAmounts = [2500]) {
  // The admission rehearsal registers the first checkout route before buying.
  const firstId = "cs_" + randomUUID();
  const sessions = new Map<string, Session>();
  let latest: Session | undefined;
  let creations = 0;
  function lookup(url: string) {
    const match = checkoutRoute.exec(url) ?? paymentRoute.exec(url);
    return match ? sessions.get(match[1]!) : undefined;
  }
  const httpClient = Stripe.createFetchHttpClient(async (url, init = {}) => {
    const path = new URL(url instanceof Request ? url.url : url).pathname;
    if (init.method === "POST" && path === "/v1/checkout/sessions") {
      const form = Object.fromEntries(new URLSearchParams(String(init.body)));
      if (!form.client_reference_id || !form.success_url || !form.cancel_url)
        throw new Error("Checkout requires a reference and both return URLs.");
      const checkoutId = form.client_reference_id;
      const amount = Number(form["line_items[0][price_data][unit_amount]"]);
      expect(allowedAmounts).toContain(amount);
      expect(form["line_items[0][price_data][currency]"]).toBe("usd");
      expect(form["payment_intent_data[metadata][checkoutId]"]).toBe(checkoutId);
      expect(new Headers(init.headers).get("idempotency-key")).toBe("checkout:" + checkoutId);
      const success = form.success_url;
      const cancel = form.cancel_url;
      expect(success).toBe(origin + "/?checkout=" + checkoutId);
      expect(cancel).toBe(success + "&cancelled=1");
      creations++;
      const prior = [...sessions.values()].find(item => item.checkoutId === checkoutId);
      if (prior) {
        expect(prior.amount).toBe(amount);
        return Response.json({ id: prior.id, livemode: false });
      }
      const id = sessions.size ? "cs_" + randomUUID() : firstId;
      latest = { id, checkoutId, amount, success, cancel, expired: false, paid: false };
      sessions.set(id, latest);
      return Response.json({ id, livemode: false });
    }
    const session = sessions.get(path.split("/")[4] ?? "");
    if (!session) throw new Error("Unknown simulated checkout session.");
    const { id, checkoutId, amount, paid, expired } = session;
    if (init.method === "POST" && path === "/v1/checkout/sessions/" + id + "/expire") {
      session.expired = !paid;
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
    checkoutRoute,
    paymentRoute,
    session(url: string) {
      const item = lookup(url);
      if (!item) return;
      const { id, amount, cancel, success, expired, paid } = item;
      return { url: checkoutSite + "/" + id, amount, cancel, success, expired, paid };
    },
    get url() { return checkoutSite + "/" + (latest?.id ?? firstId); },
    get amount() { return latest?.amount ?? 2500; },
    get cancel() {
      return latest?.cancel ?? "";
    },
    get success() {
      return latest?.success ?? "";
    },
    get creations() {
      return creations;
    },
    complete(url?: string) {
      // A stale tab must never settle a replacement reservation.
      const item = url === undefined ? latest : lookup(url);
      if (!item || item.expired) throw new Error("Simulated checkout is unavailable.");
      item.paid = true;
      const { id, checkoutId } = item;
      return JSON.stringify({
        id: "evt_" + randomUUID(),
        livemode: false,
        type: "checkout.session.completed",
        data: { object: { id, client_reference_id: checkoutId, payment_status: "paid" } }
      });
    }
  };
}
