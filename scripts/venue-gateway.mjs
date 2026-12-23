// Each disposable staff browser gets a single lane. Only its gate routes cross the tunnel.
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

function sessionCookies(headers) {
  return (headers.cookie ?? "").split(";").map(s => s.trim()).filter(s => s.startsWith(session + "="));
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

function client(lane, event, mode = "both") {
  const routes = new Set(["GET /api/auth/session", "GET /api/events", "GET /api/staff/assignments", "POST /api/auth/logout"]);
  const grants = event ? lane.assignments.filter(a => a.eventId === event.id) : lane.assignments;
  if (event && (grants.length !== 1 || grants[0].gateId !== lane.gateId))
    throw new Error("Expected a single matching gate assignment.");
  for (const { id, eventId } of grants) {
    const base = "/api/events/" + eventId + "/gate/";
    routes.add("GET " + base + "bundle");
    if (mode !== "offline") routes.add("POST " + base + "checkin");
    if (mode !== "online") routes.add("POST " + base + "sync-batch");
    for (const action of ["report", "retire"]) routes.add("POST /api/staff/assignments/" + id + "/" + action);
  }
  return { lane, routes, grant: event && grants[0], cookie: session + "=" + random(), paired: false, revoked: false };
}

function staffGateway({ fixture, webOrigin, now = Date.now }, clients, onResponse) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(webOrigin)) throw new Error("Private website required.");
  const proof = random();
  let site, closed = false;
  const handle = async (req, res) => {
    const { headers, method, url } = req;
    const reply = (status, content = "", type = "text/plain") =>
      res.writeHead(status, { "content-type": type }).end(content);
    if (!site || closed || headers.host !== site.host) return reply(404);
    if (method === "GET" && url === "/probe") return reply(200, proof);
    if (method === "POST" && headers.origin !== site.origin) return reply(403);
    const cookies = sessionCookies(headers);
    if (url === "/pair" && clients.some(item => !item.paired)) {
      if (method === "GET") {
        res.setHeader("content-security-policy", "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'");
        return reply(200, pairing, "text/html; charset=utf-8");
      }
      if (method !== "POST") return reply(405);
      const code = (await bodyOf(req, 64)).toString("utf8");
      const item = clients.find(item => item.offer?.code === code);
      // Reject an already paired browser before consuming the other phone's offer.
      if (closed || cookies.length || !item || item.paired || now() >= item.offer.until) return reply(403);
      item.paired = true;
      item.offer = undefined;
      res.setHeader("set-cookie", item.cookie + "; Path=/; Secure; HttpOnly; SameSite=Strict");
      return reply(204);
    }
    const item = clients.find(item => item.paired && !item.revoked && item.cookie === cookies[0]);
    if (cookies.length !== 1 || !item) return reply(404);
    if (method === "GET" && (url === "/staff" ||
        (/^\/_next\/static\/[a-zA-Z0-9._/~-]+(?:\?[a-zA-Z0-9_=-]+)?$/.test(url) && !url.includes("..")))) {
      const source = await fetch(webOrigin + url, { redirect: "error", signal: AbortSignal.timeout(15000) });
      if (!source.ok) return reply(404);
      return reply(200, Buffer.from(await source.arrayBuffer()), source.headers.get("content-type") ?? "application/octet-stream");
    }
    if (!url.startsWith("/api-proxy/")) return reply(404);
    const path = url.slice("/api-proxy".length);
    if (!item.routes.has(method + " " + path)) return reply(404);
    // Always act as the assigned test lane. Never forward browser credentials,
    // user-supplied authorization headers or cookies to the internal API.
    const body = method === "POST" ? await bodyOf(req, 256 * 1024) : undefined;
    const response = await fixture.app.fetch(new Request("http://127.0.0.1" + path, {
      method, headers: { authorization: "Bearer " + item.lane.token, "content-type": "application/json" },
      body
    }));
    const data = await response.json();
    if (response.ok && item.grant) {
      if (path === "/api/events") data.events = data.events.filter(row => row.id === item.grant.eventId);
      if (path === "/api/staff/assignments")
        data.assignments = data.assignments.filter(row => row.id === item.grant.id);
    }
    await onResponse?.(path, response, data, body);
    if (path === "/api/auth/logout" && response.ok) {
      res.setHeader("set-cookie", session + "=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0");
      item.revoked = true;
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
    pairingUrl(gateId) {
      const item = clients.find(item => item.lane.gateId === gateId);
      if (!site || !item || item.paired || closed) throw new Error("Pairing unavailable.");
      if (!item.offer || now() >= item.offer.until) item.offer = { code: random(), until: now() + 120000 };
      return site.origin + "/pair#" + item.offer.code;
    },
    close() { closed = true; for (const item of clients) item.offer = undefined; }
  };
}

export function venueGateway(options) {
  const { fixture } = options;
  const lane = fixture.lanes[0], phone = client(lane);
  const duplicates = fixture.events.map(() => 0);
  const gateway = staffGateway(options, [phone], (path, response, data) => {
    if (response.status !== 409 || data.reasonCode !== "DUPLICATE_SCAN") return;
    const index = fixture.events.findIndex(event => path === "/api/events/" + event.id + "/gate/checkin");
    if (index >= 0) duplicates[index]++;
  });
  return {
    ...gateway,
    pairingUrl: () => gateway.pairingUrl(lane.gateId),
    async state() {
      const paired = phone.paired;
      const rows = await fixture.summary();
      const events = rows.map((row, i) => ({ ...row, name: fixture.events[i].name, duplicates: duplicates[i] }));
      const ready = paired && events.length === 3 && duplicates[0] > 0 && events.every((event, i) =>
        event.orders === 1 && event.tickets === 1 && event.receipts === 1 && event.admitted === 1 &&
        event.lane === lane.gateId && event.offline === Number(i === 2) && event.pending === 0 &&
        event.conflicts === 0 && event.reports === 1 && event.retired === 1);
      return { paired, events, ready };
    }
  };
}

// The private display supplies the expired and renewed values. Count only
// verdicts for those exact scans and never include the credentials in state.
export function venueCameraGateway(options) {
  const { fixture } = options;
  const direct = fixture.events[0], lane = fixture.lanes.find(row => row.gateId === "A");
  if (direct?.name !== "Direct" || !lane) throw new Error("Expected the Direct event and gate A.");
  const phone = client(lane, direct, "online");
  const live = new Set();
  let original, expired = false, rotated = false, admittedOnce = false;
  const gateway = staffGateway(options, [phone], async (path, response, data, body) => {
    if (path !== "/api/events/" + direct.id + "/gate/checkin" || admittedOnce) return;
    const accepted = response.status === 200 && data.admitted === true;
    const denied = response.status === 409 && data.reasonCode === "TOKEN_EXPIRED" && data.admitted === false;
    if (!accepted && !denied) return;
    if (accepted) admittedOnce = true;
    const { gateId, token } = JSON.parse(body.toString("utf8"));
    if (gateId !== lane.gateId || !original) return;
    if (accepted) rotated = expired && live.has(token);
    if (denied && token === original && !expired) {
      const [row] = await fixture.summary();
      expired = !admittedOnce && row.admitted === 0 && row.receipts === 0;
    }
  });
  return {
    ...gateway,
    pairingUrl: () => gateway.pairingUrl(lane.gateId),
    expectExpired(token) {
      if (original || typeof token !== "string" || !token) throw new Error("Expected one initial test pass.");
      original = token;
    },
    expectLive(token) {
      if (!expired || typeof token !== "string" || !token || token === original)
        throw new Error("Expected a renewed test pass after expiry rejection.");
      live.add(token);
    },
    async state() {
      const [row, ...others] = await fixture.summary();
      const { paired } = phone;
      const { admitted, receipts, reports, retired, pending, conflicts } = row;
      const ready = paired && expired && rotated && row.orders === 1 && row.tickets === 1 &&
        admitted === 1 && receipts === 1 && row.lane === lane.gateId && row.offline === 0 &&
        reports === 1 && retired === 1 && pending === 0 && conflicts === 0 && row.reviewed === 0 &&
        others.every(other => other.admitted === 0 && other.receipts === 0 && other.reports === 0);
      return { paired, expired, rotated, admitted, receipts, reports, retired, pending, conflicts, ready };
    }
  };
}

export function venuePairGateway(options) {
  const { fixture } = options;
  const offline = fixture.events[2];
  if (offline?.name !== "Offline" || fixture.lanes.length !== 2 ||
      !["A", "B"].every(gate => fixture.lanes.some(lane => lane.gateId === gate)))
    throw new Error("Expected offline gates A and B.");
  const phones = fixture.lanes.map(lane => client(lane, offline, "offline"));
  const gateway = staffGateway(options, phones);
  const paired = () => phones.every(phone => phone.paired);
  return {
    ...gateway,
    async state() {
      const state = await fixture.pairState();
      const lanes = state.lanes.map(row => ({
        ...row, paired: phones.find(phone => phone.lane.gateId === row.gateId).paired
      }));
      return { ...state, lanes, ready: paired() && state.ready, canReview: paired() && state.canReview };
    },
    async review() {
      if (!paired()) throw new Error("Both phones must be paired before review.");
      return fixture.reviewPair();
    }
  };
}
