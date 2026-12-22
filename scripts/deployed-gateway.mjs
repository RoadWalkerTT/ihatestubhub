// The tunnel fronts the existing Next.js site. A fresh browser profile gets
// a private cookie. Stripe can only reach the signed callback for this sale.
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { verifyStripeWebhookSignature } from "../apps/api/dist/services/webhook.service.js";

const webhook = "/api-proxy/webhooks/stripe";
const cookieName = "__Host-ticket-pilot";
const nonce = () => randomBytes(32).toString("hex");

function allowed(method, path) {
  if (method === "POST")
    return /^\/api-proxy\/api\/(auth\/(fan\/request|otp\/verify|logout)|events\/evt_[a-f0-9]{12}\/purchase|checkout\/[a-f0-9-]{36}\/status|tickets\/[a-zA-Z0-9_-]+\/fairpass)$/.test(path);
  if (method !== "GET" && method !== "HEAD") return false;
  return path === "/" || (path.startsWith("/_next/static/") && !/\\|%2f|%5c|%2e|\.\./i.test(path)) ||
    /^\/api-proxy\/(health|ready|api\/(pilot|events|site|identities|wallet|auth\/(session|verification)))$/.test(path);
}

async function readBody(req, limit) {
  const parts = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > limit) throw new Error("Request too large.");
    parts.push(part);
  }
  return Buffer.concat(parts);
}

function upstream(port, method, path, headers, body) {
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: "127.0.0.1", port, method, path, agent: false, headers,
      signal: AbortSignal.timeout(25000)
    }, res => {
      readBody(res, 12 * 1024 * 1024).then(bytes =>
        resolve({ status: res.statusCode, headers: res.headers, bytes }), reject);
    });
    req.on("error", reject);
    req.end(body);
  });
}

export async function deploymentGateway() {
  const proof = nonce(), access = nonce();
  let target, sale, first, armed = false, repeated = false, returned = false;
  const server = createServer(async (req, res) => {
    res.setHeader("cache-control", "private, no-store");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("x-robots-tag", "noindex");
    const reply = (status, text = "") => res.writeHead(status).end(text);
    try {
      const { method, url, headers } = req;
      const signed = method === "POST" && url === webhook;
      if (signed && (!target || !headers["stripe-signature"])) return reply(400);
      if (!target && method === "GET" && url === "/") return reply(200, proof);
      if (!target || headers.host !== target.host) return reply(404);
      const forward = { host: target.host };
      if (signed) {
        const bytes = await readBody(req, 1024 * 1024);
        const raw = bytes.toString("utf8"), signature = headers["stripe-signature"];
        if (!verifyStripeWebhookSignature(raw, signature, target.secret)) return reply(400);
        const event = JSON.parse(raw);
        if (event.livemode !== false || event.account || event.context) return reply(400);
        if (event.type !== "checkout.session.completed") return reply(204);
        const session = event.data?.object;
        if (!sale || !/^evt_[a-zA-Z0-9]+$/.test(event.id) || session?.id !== sale.sessionId ||
            session.client_reference_id !== sale.checkoutId || session.payment_status !== "paid") return reply(400);
        const time = Number(signature.match(/(?:^|,)\s*t=(\d+)/)?.[1]);
        const afterRestart = armed;
        const result = await upstream(target.port, "POST", webhook, {
          ...forward, "stripe-signature": signature, "content-type": "application/json"
        }, bytes);
        if (result.status !== 200 || JSON.parse(result.bytes).action !== "CHECKOUT_CHECKED") return reply(503);
        first ??= { id: event.id, time };
        if (afterRestart && event.id === first.id && time > first.time) repeated = true;
        return reply(200);
      }
      const cookies = (headers.cookie ?? "").split(";").map(s => s.trim());
      if (!cookies.includes(cookieName + "=" + access)) return reply(404);
      const path = url.split("?")[0];
      if (!allowed(method, path)) return reply(404);
      if (method === "POST" && headers.origin !== "https://" + target.host) return reply(403);
      for (const key of ["content-type", "accept", "accept-language", "origin", "sec-fetch-site",
        "rsc", "next-router-state-tree", "next-router-prefetch", "next-url"]) {
        if (headers[key]) forward[key] = headers[key];
      }
      forward.cookie = cookies.filter(s => !s.startsWith(cookieName + "=")).join("; ");
      const body = method === "POST" ? await readBody(req, 16384) : undefined;
      const result = await upstream(target.port, method, url, forward, body);
      if (sale && method === "GET" && url === "/?checkout=" + sale.checkoutId && result.status === 200)
        returned = true;
      for (const key of ["content-type", "set-cookie", "content-security-policy", "vary", "x-content-type-options"])
        if (result.headers[key]) res.setHeader(key, result.headers[key]);
      return reply(result.status, result.bytes);
    } catch {
      return reply(503);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    proof, port: server.address().port,
    bind({ origin, port, secret }) {
      const site = URL.parse(origin);
      if (target || !Number.isInteger(port) || port <= 0 || port > 65535 || !secret ||
          site?.origin !== origin || site.protocol !== "https:") throw new Error("Invalid deployment target.");
      target = { port, host: site.host, secret };
      return { name: cookieName, value: access, url: origin + "/", httpOnly: true, secure: true, sameSite: "Lax" };
    },
    expect(value) {
      if (!target || sale || !value.sessionId?.startsWith("cs_test_") || !value.checkoutId)
        throw new Error("Expected one test reservation.");
      sale = value;
    },
    completed: () => first?.id,
    armRedelivery() {
      if (!first || armed) throw new Error("Expected a completed sale before redelivery.");
      armed = true;
    },
    redelivered: () => repeated,
    returned: () => returned,
    close() { server.close(); server.closeAllConnections(); }
  };
}
