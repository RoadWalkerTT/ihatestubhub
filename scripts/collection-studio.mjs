// Private, single-company rehearsal. Only the billing route is intercepted.
// Organizer sessions and role revocation remain authoritative at the venue API.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { companyPath, sessionCookieName } from "@ihatestubhub/core";
import { acquire } from "./company-admin.mjs";
import { loopbackOrigin } from "./company-stack.mjs";
import { consentService } from "./hosting-consent.mjs";
import { sandboxProvider, testScope, verifyProvider } from "./hosting-stripe.mjs";

const webPort = 4526;
const origin = loopbackOrigin(String(webPort));

export async function studioServer(file, id, locked, provider, clock = Date.now, onAuthentication) {
  const entry = locked(id, (entry) => {
    testScope(file, entry);
    if (entry.api !== loopbackOrigin(new URL(entry.api).port) || entry.api === origin) throw new Error();
    return entry;
  });
  const base = companyPath(id) + "/api";
  const api = entry.api + base;
  const service = consentService(file, id, locked, provider, origin, clock);
  // Do not persist an unverified account ID. A configured studio must
  // remain available for withdrawal even during a Stripe outage.
  if (!locked(id, (current) => testScope(file, current).book.studio)) await verifyProvider(provider);
  const release = acquire(file + ".billing.lock");
  try {
    service.initialize();
  } finally {
    release();
  }
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Type", "application/json");
    function send(
      status,
      data = { error: "Unable to verify hosting payment. Refresh and check the sandbox." }
    ) {
      res.writeHead(status).end(JSON.stringify(data));
    }
    try {
      if (
        req.headers.host !== "127.0.0.1:" + server.address().port ||
        req.headers.origin ||
        req.url !== base + "/organizer/hosting"
      )
        return send(403);
      const headers = {};
      const cookie = req.headers.cookie
        ?.split(/;\s*/)
        .find((value) => value.startsWith(sessionCookieName(id) + "="));
      if (req.headers.authorization?.startsWith("Bearer ")) headers.authorization = req.headers.authorization;
      else if (cookie) headers.cookie = cookie;
      else return send(401);
      const chunks = [];
      if (req.method !== "GET") {
        if (req.method !== "POST" || req.headers["content-type"]?.split(";")[0] !== "application/json")
          return send(403);
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 4096) return send(413);
          chunks.push(chunk);
        }
      }
      // Authenticate after receiving the full body and again before committing
      // changes that require a round trip to the provider.
      const get = async (path) => {
        const result = await fetch(api + path, {
          headers,
          redirect: "error",
          signal: AbortSignal.timeout(5000)
        });
        if (!result.ok) throw new Error();
        return result.json();
      };
      const actor = async () => (await get("/auth/me")).identity;
      const identity = await actor();
      const admin =
        identity?.role === "ORGANIZER_ADMIN" && typeof identity.id === "string" && identity.id.length > 0;
      if (!admin && identity?.role !== "FINANCE") return send(403);
      const recheck = async () => {
        const current = await actor();
        if (current?.id !== identity.id || current.role !== "ORGANIZER_ADMIN") throw new Error();
      };
      if (req.method === "GET") {
        const { hosting } = await get("/organizer/hosting");
        if (!admin || !hosting) return send(200, { hosting });
        const collection = await service.preview(identity.id);
        if (collection.pending) await recheck();
        return send(200, { hosting, collection });
      }
      if (!admin) return send(403);
      const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      // Withdrawal can interrupt enrollment. The writer checks the latest
      // revision and consent under the registry lock before committing.
      const unlock = input?.action === "withdraw" ? null : acquire(file + ".billing.lock");
      try {
        const result = await service.perform(input, identity.id, recheck);
        if (input.action === "authenticate" && result.redirect) onAuthentication?.(input.invoice);
        return send(200, result);
      } finally {
        unlock?.();
      }
    } catch {
      return send(409);
    }
  });
  server.requestTimeout = 15000;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, entry };
}

export function studioWeb({ server, entry }) {
  const id = entry.id;
  return spawn(
    process.execPath,
    ["node_modules/next/dist/bin/next", "start", "apps/web", "-H", "127.0.0.1", "-p", String(webPort)],
    {
      stdio: "inherit",
      env: {
        PATH: process.env.PATH,
        NODE_ENV: "production",
        NEXT_TELEMETRY_DISABLED: "1",
        COMPANY_ROUTES_JSON: JSON.stringify([{ id, host: "127.0.0.1", api: entry.api }]),
        COMPANY_ROUTES_FILE: "",
        API_INTERNAL_URL: "",
        NEXT_PUBLIC_API_BASE_URL: "",
        SITE_CONFIG_JSON: "",
        HOSTING_STUDIO_PORT: String(server.address().port)
      }
    }
  );
}
export async function startStudio(file, id, locked) {
  const studio = await studioServer(file, id, locked, sandboxProvider());
  const { server } = studio;
  const web = studioWeb(studio);
  const shutdown = () => web.kill("SIGTERM");
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  try {
    console.log("Hosting sandbox only. Open " + origin + "/organizer and choose Hosting.");
    const [code] = await once(web, "exit");
    if (code) throw new Error();
    return "Hosting studio stopped.";
  } finally {
    server.close();
    process.off("SIGTERM", shutdown);
    process.off("SIGINT", shutdown);
  }
}
