// One disposable staff browser. Only its gate routes cross the tunnel.
// Pairing uses a one-time URL fragment so the code stays out of request logs.
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";

const random = () => randomBytes(32).toString("hex");
const session = "__Host-venue-trial";
const pairing = `<!doctype html><html lang="zh-Hant"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>驗票演練</title><body><p role="status">正在連接驗票裝置…</p>
<script>
const message = document.querySelector("p");
let busy = false;
async function pair() {
  if (busy) return;
  const code = location.hash.slice(1);
  history.replaceState(null, "", "/pair");
  if (!/^[a-f0-9]{64}$/.test(code)) {
    message.textContent = "配對碼不完整。請用手機原生相機重新掃描，直接在瀏覽器開啟。";
    return;
  }
  busy = true;
  message.textContent = "正在連接驗票裝置…";
  try {
    const result = await fetch("/pair", { method: "POST", body: code, redirect: "error" });
    if (result.ok) return location.replace("/staff");
    message.textContent = result.status === 403
      ? "配對碼無效或已過期。請重新掃描 Mac 上最新的配對碼。"
      : "配對入口已關閉或暫時無法使用。請查看 Mac 上的演練狀態。";
  } catch {
    message.textContent = "配對連線中斷。請確認網絡及 Mac 上的配對狀態。";
  }
  busy = false;
  if (location.hash) void pair();
}
// A scanner may reopen the same tab, changing only the URL fragment.
window.addEventListener("hashchange", pair);
void pair();
</script></body></html>`;

export async function localServer(handle) {
  const server = createServer({ requestTimeout: 15000, headersTimeout: 12000 }, async (req, res) => {
    res.setHeader("cache-control", "private, no-store");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("x-robots-tag", "noindex");
    res.setHeader("x-frame-options", "DENY");
    try {
      await handle(req, res);
    } catch {
      if (res.headersSent) res.destroy();
      else res.writeHead(503).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  return {
    port, origin: "http://127.0.0.1:" + port,
    close() { server.close(); server.closeAllConnections(); }
  };
}

function hasCookie(headers, name, value) {
  return headers.cookie?.split(";").some(entry => entry.trim() === name + "=" + value);
}

async function bodyOf(req, max) {
  const parts = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > max) throw new Error("Message too large.");
    parts.push(part);
  }
  return Buffer.concat(parts);
}

export function venueGateway({ fixture, webOrigin, now = Date.now }) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(webOrigin)) throw new Error("Private website required.");
  const lane = fixture.lanes[0];
  const routes = new Set(["GET /api/auth/session", "GET /api/events", "GET /api/staff/assignments", "POST /api/auth/logout"]);
  const checkins = new Map(), duplicates = fixture.events.map(() => 0);
  for (const { id, eventId } of lane.assignments) {
    const base = "/api/events/" + eventId + "/gate/";
    routes.add("GET " + base + "bundle");
    routes.add("POST " + base + "checkin");
    routes.add("POST " + base + "sync-batch");
    checkins.set(base + "checkin", fixture.events.findIndex(item => item.id === eventId));
    for (const action of ["report", "retire"]) routes.add("POST /api/staff/assignments/" + id + "/" + action);
  }
  const proof = random(), cookie = random();
  let site, offer, paired = false, closed = false;
  const handle = async (req, res) => {
    const { headers, method, url } = req;
    const reply = (status, content = "", type = "text/plain") =>
      res.writeHead(status, { "content-type": type }).end(content);
    if (!site || closed || headers.host !== site.host) return reply(404);
    if (method === "GET" && url === "/probe") return reply(200, proof);
    if (method === "POST" && headers.origin !== site.origin) return reply(403);
    if (url === "/pair" && !paired) {
      if (method === "GET") {
        res.setHeader("content-security-policy", "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'");
        return reply(200, pairing, "text/html; charset=utf-8");
      }
      if (method !== "POST") return reply(405);
      const code = (await bodyOf(req, 64)).toString("utf8");
      if (paired || !offer || now() >= offer.until || code !== offer.code) return reply(403);
      paired = true;
      offer = undefined;
      res.setHeader("set-cookie", session + "=" + cookie + "; Path=/; Secure; HttpOnly; SameSite=Strict");
      return reply(204);
    }
    if (!paired || !hasCookie(headers, session, cookie)) return reply(404);
    if (method === "GET" && (url === "/staff" ||
        (/^\/_next\/static\/[a-zA-Z0-9._/~-]+(?:\?[a-zA-Z0-9_=-]+)?$/.test(url) && !url.includes("..")))) {
      const source = await fetch(webOrigin + url, { redirect: "error", signal: AbortSignal.timeout(15000) });
      if (!source.ok) return reply(404);
      return reply(200, Buffer.from(await source.arrayBuffer()), source.headers.get("content-type") ?? "application/octet-stream");
    }
    if (!url.startsWith("/api-proxy/")) return reply(404);
    const path = url.slice("/api-proxy".length);
    if (!routes.has(method + " " + path)) return reply(404);
    // Always act as the assigned test lane. Never forward browser credentials,
    // user-supplied authorization headers or cookies to the internal API.
    const response = await fixture.app.fetch(new Request("http://127.0.0.1" + path, {
      method, headers: { authorization: "Bearer " + lane.token, "content-type": "application/json" },
      body: method === "POST" ? await bodyOf(req, 256 * 1024) : undefined
    }));
    const data = await response.json();
    const index = checkins.get(path);
    if (response.status === 409 && index >= 0 && data.reasonCode === "DUPLICATE_SCAN") duplicates[index]++;
    if (path === "/api/auth/logout" && response.ok) {
      res.setHeader("set-cookie", session + "=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0");
      closed = true;
    }
    return reply(response.status, JSON.stringify(data), "application/json");
  };
  return {
    handle, proof,
    bind(origin) {
      const value = new URL(origin);
      if (site || value.origin !== origin || value.protocol !== "https:") throw new Error("Expected one HTTPS site.");
      site = value;
    },
    pairingUrl() {
      if (!site || paired || closed) throw new Error("Pairing unavailable.");
      if (!offer || now() >= offer.until) offer = { code: random(), until: now() + 120000 };
      return site.origin + "/pair#" + offer.code;
    },
    async state() {
      const rows = await fixture.summary();
      const events = rows.map((row, i) => ({ ...row, name: fixture.events[i].name, duplicates: duplicates[i] }));
      const ready = paired && events.length === 3 && duplicates[0] > 0 && events.every((event, i) =>
        event.orders === 1 && event.tickets === 1 && event.receipts === 1 && event.admitted === 1 &&
        event.lane === lane.gateId && event.offline === Number(i === 2) && event.pending === 0 &&
        event.conflicts === 0 && event.reports === 1 && event.retired === 1);
      return { paired, events, ready };
    },
    close() { closed = true; offer = undefined; }
  };
}
