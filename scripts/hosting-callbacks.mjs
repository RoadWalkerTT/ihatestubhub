import { createServer } from "node:http";
import { once } from "node:events";
import { collector, sandboxProvider, testScope, verifyProvider } from "./hosting-stripe.mjs";

// A dispute can arrive while the invoice payment is still being recorded.
// Resolve the signed payment reference through Stripe and only consider
// known invoices in this company's ledger. Settlement still runs all checks.
async function findAdjustment(stripe, attempts, intent) {
  if (typeof intent !== "string" || !/^pi_[a-zA-Z0-9_]+$/.test(intent)) return;
  const entries = Object.entries(attempts);
  const local = entries.find(([, row]) => row.intent === intent);
  if (local) return local[0];
  const candidates = entries.filter(
    ([, row]) =>
      !row.intent && row.remote && ["submitted", "action_required", "failed", "paid"].includes(row.status)
  );
  if (!candidates.length) return;
  const result = await stripe.invoicePayments.list({
    payment: { type: "payment_intent", payment_intent: intent },
    status: "paid",
    limit: 2
  });
  const [payment] = result.data;
  if (!payment) return;
  if (
    result.has_more ||
    result.data.length !== 1 ||
    payment.livemode !== false ||
    payment.status !== "paid" ||
    payment.payment?.type !== "payment_intent" ||
    payment.payment.payment_intent !== intent
  )
    throw new Error("Unverified hosting invoice payment.");
  return candidates.find(([, row]) => row.remote === payment.invoice)?.[0];
}

export const callbackPath = "/webhooks/hosting-stripe";
const changes = new Set([
  "refund.created",
  "refund.updated",
  "refund.failed",
  "charge.refunded",
  "charge.dispute.created",
  "charge.dispute.updated",
  "charge.dispute.closed",
  "charge.dispute.funds_withdrawn",
  "charge.dispute.funds_reinstated"
]);
const types = new Set([
  "invoice.paid",
  "invoice.payment_failed",
  "invoice.payment_action_required",
  "invoice.voided"
]);
export function callbackSecret(env = process.env) {
  const value = env.HOSTING_STRIPE_WEBHOOK_SECRET;
  if (!/^whsec_[a-zA-Z0-9]{16,}$/.test(value ?? "") || value === env.STRIPE_WEBHOOK_SECRET)
    throw new Error("Separate hosting webhook secret required.");
  return value;
}

// The signed notification is a wake-up signal only. The current provider
// invoice and its payment are read independently, even for delayed events.
export function callbacks(file, id, locked, provider, secret, observed = () => {}) {
  return async (raw, signature) => {
    let event;
    try {
      event = provider.stripe.webhooks.constructEvent(raw, signature, secret);
    } catch {
      return 400;
    }
    if (event.livemode !== false || event.account || event.context) return 400;
    const adjustment = changes.has(event.type);
    if (!types.has(event.type) && !adjustment) return 204;
    const invoice = event.data?.object;
    const kind = !adjustment
      ? "invoice"
      : event.type.startsWith("refund.")
        ? "refund"
        : event.type === "charge.refunded"
          ? "charge"
          : "dispute";
    if (
      invoice?.object !== kind ||
      (kind === "refund" ? invoice.livemode === true : invoice.livemode !== false) ||
      !invoice.id
    )
      return 400;
    try {
      const auth = locked(id, (entry) => testScope(file, entry).book.collection);
      if (!auth || auth.accountId !== provider.accountId) return 204;
      const local = adjustment
        ? await findAdjustment(provider.stripe, auth.attempts, invoice.payment_intent)
        : invoice.customer === auth.customer &&
          Object.keys(auth.attempts).find((key) => auth.attempts[key].remote === invoice.id);
      if (!local) return 204;
      const [status] = await collector(file, id, locked, provider).sync("sync", local);
      if (adjustment) {
        const verified = locked(
          id,
          (entry) => testScope(file, entry).book.collection?.attempts[local]?.intent
        );
        if (status !== "paid" || verified !== invoice.payment_intent) return 503;
      }
      observed(event.type, local, status);
      return 204;
    } catch {
      return 503;
    }
  };
}

export async function serve(handler, port = 4525) {
  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== callbackPath) return res.writeHead(404).end();
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 262144) return res.writeHead(413).end();
        chunks.push(chunk);
      }
      res.writeHead(await handler(Buffer.concat(chunks), req.headers["stripe-signature"])).end();
    } catch {
      res.writeHead(503).end();
    }
  });
  server.requestTimeout = 15000;
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  return server;
}

export async function listen(file, id, locked) {
  const provider = sandboxProvider();
  const secret = callbackSecret();
  locked(id, (entry) => {
    const { collection, studio } = testScope(file, entry).book;
    if ((collection?.accountId ?? studio?.accountId) !== provider.accountId) throw new Error();
  });
  await verifyProvider(provider);
  const server = await serve(callbacks(file, id, locked, provider, secret));
  console.log("Hosting sandbox callbacks listening on loopback port 4525.");
  await once(server, "close");
  return "Hosting sandbox listener stopped.";
}
