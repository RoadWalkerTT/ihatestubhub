import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { request } from "node:https";
import { setTimeout as sleep } from "node:timers/promises";
import { publicSiteAgent } from "./setup-public.mjs";
import { pilotId } from "./company-stack.mjs";
import { verifyStripeWebhookSignature } from "../apps/api/dist/services/webhook.service.js";

const hook = "/api-proxy/webhooks/stripe";
const privateHook = "/companies/" + pilotId + "/webhooks/stripe";

export async function waitFor(read, signal, seconds = 120) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    signal?.throwIfAborted();
    const value = read();
    if (value) return value;
    await sleep(300, undefined, { signal });
  }
  throw new Error("Public trial timed out.");
}

// Withhold paid notifications until the organizer has recovered this session.
// A repeat of the original signature is never counted as redelivery.
export function signedEvents(secret, current) {
  let sessionId, buyerIntent, first, ready = false, completed = false;
  const disputes = new Map();
  return {
    expectSession(id) {
      if (sessionId || !id.startsWith("cs_test_")) throw new Error("Expected one test session.");
      sessionId = id;
    },
    expectBuyerIntent(id) {
      if (buyerIntent || !id.startsWith("pi_")) throw new Error("Expected a single test payment.");
      buyerIntent = id;
    },
    missed: () => first?.id,
    resume(id) {
      if (!first || id !== first.id) throw new Error("Unexpected Checkout event.");
      ready = true;
    },
    completed: () => completed,
    dispute: id => disputes.get(id),
    async receive(body, signature) {
      if (!verifyStripeWebhookSignature(body, signature, secret)) return 400;
      const event = JSON.parse(body);
      if (event.livemode !== false || event.account || event.context || !/^evt_[A-Za-z0-9]+$/.test(event.id))
        return 400;
      const object = event.data.object;
      const deliver = async () => {
        const response = await current().app.request(privateHook, {
          method: "POST", headers: { "stripe-signature": signature, "content-type": "application/json" }, body
        });
        if (!response.ok) throw new Error("Webhook processing failed.");
        return (await response.json()).action;
      };
      if (event.type === "checkout.session.completed") {
        if (!sessionId || object.id !== sessionId || object.payment_status !== "paid") return 400;
        const time = Number(signature.match(/(?:^|,)\s*t=(\d+)/)?.[1]);
        first ??= { id: event.id, time };
        if (event.id !== first.id || !ready || !(time > first.time)) return 503;
        if (await deliver() !== "CHECKOUT_CHECKED") return 503;
        completed = true;
      } else if (event.type === "charge.dispute.created") {
        if (!buyerIntent || object.payment_intent !== buyerIntent || !object.id) return 400;
        const action = await deliver();
        if (!["DISPUTE_QUEUED", "DISPUTE_ALREADY_RECORDED", "DISPUTE_FROZEN_AND_EVIDENCE_COLLECTED"].includes(action))
          return 503;
        disputes.set(object.payment_intent, { id: event.id, deliver });
      } else {
        // No other test traffic is evidence for either of these two checks.
        return 204;
      }
      return 200;
    }
  };
}

// Only the invitation, the neutral return page and the signed webhook are
// reachable. Do not tunnel a general API, a wallet or the organizer studio.
export async function gateway() {
  const proof = randomUUID(), invite = "/tickets/" + randomUUID();
  let checkout, accept, returned = false, reference;
  const server = createServer(async (req, res) => {
    const reply = (status, text = "") => res.writeHead(status, {
      "content-type": "text/plain; charset=utf-8", "cache-control": "no-store",
      "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; frame-ancestors 'none'"
    }).end(text);
    try {
      if (req.method === "GET" && req.url === "/") return reply(200, proof);
      if (req.method === "GET" && req.url === invite && checkout) {
        res.writeHead(303, { location: checkout, "cache-control": "no-store", "referrer-policy": "no-referrer" });
        checkout = undefined;
        return res.end();
      }
      if (req.method === "GET" && reference && req.url === "/?checkout=" + reference) {
        returned = true;
        return reply(200, "Test checkout returned. Check the private terminal for the verified payment result.");
      }
      if (req.method === "GET" && reference && req.url === "/?checkout=" + reference + "&cancelled=1")
        return reply(200, "Checkout cancelled. Return to the private terminal.");
      if (req.method !== "POST" || req.url !== hook) return reply(404);
      if (!req.headers["stripe-signature"] || !accept) return reply(400);
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 1024 * 1024) return reply(413);
        chunks.push(chunk);
      }
      return reply(await accept(Buffer.concat(chunks).toString("utf8"), req.headers["stripe-signature"]));
    } catch {
      return reply(503);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    port: server.address().port, proof, returned: () => returned,
    bind(handler) { accept = handler; },
    offer(session) {
      // The hosted path is opaque. Use the SDK's verified open session.
      const link = URL.parse(session.url);
      if (reference || !/^[a-f0-9-]{36}$/.test(session.client_reference_id) ||
          !session.id?.startsWith("cs_test_") || session.livemode !== false || session.status !== "open" ||
          session.payment_status !== "unpaid" || session.amount_total !== 100 || session.currency !== "usd" ||
          link?.origin !== "https://checkout.stripe.com" || link.username || link.password)
        throw new Error("Expected a hosted test URL.");
      checkout = session.url;
      reference = session.client_reference_id;
      return invite;
    },
    close() {
      server.close();
      server.closeAllConnections();
    }
  };
}

export async function verifyPublicRoute(origin, proof, signal, stage = () => {}) {
  const site = URL.parse(origin);
  if (site?.protocol !== "https:" || site.origin !== origin) throw new Error("Expected HTTPS.");
  // The Quick Tunnel banner can precede DNS publication. An immediate query
  // may cache a negative answer even after the edge has connected.
  await sleep(5000, undefined, { signal });
  const end = Date.now() + 26000;
  let last;
  const checking = step => {
    if (last !== step) stage(step);
    last = step;
  };
  while (Date.now() < end) {
    signal?.throwIfAborted();
    let agent;
    try {
      if (!last) checking("public DNS resolution");
      agent = await publicSiteAgent(site.hostname);
      checking("HTTPS challenge on the temporary hostname");
      const get = (path, method) => new Promise((resolve, reject) => {
        const req = request(origin + path, { method, agent, signal: AbortSignal.timeout(6000) }, res => {
          let body = "";
          res.on("error", reject);
          res.on("data", chunk => { if (body.length < 128) body += chunk; });
          res.on("end", () => resolve({ status: res.statusCode, body }));
        });
        req.on("error", reject);
        req.end();
      });
      const ready = await get("/", "GET");
      if (ready.status === 200 && ready.body === proof) {
        checking("unsigned webhook rejection and organizer isolation");
        if ((await get(hook, "POST")).status === 400 && (await get("/organizer", "GET")).status === 404)
          return;
      }
    } catch {
      // Allow DNS and the edge route to come up. Never follow redirects.
    } finally {
      agent?.destroy();
    }
    await sleep(1500, undefined, { signal });
  }
  throw new Error("Public HTTPS route unavailable.");
}
