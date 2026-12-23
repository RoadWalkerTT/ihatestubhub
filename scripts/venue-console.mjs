// Loopback only. The staff tunnel never serves pairing images, ticket values
// or the operator console. A private browser context owns the console cookie.
import { randomBytes } from "node:crypto";
import QRCode from "qrcode";
import { displayHtml } from "./venue-display.mjs";
import { localServer } from "./venue-gateway.mjs";

export async function venueConsole({ gateway, fixture, deadline, onFinish }) {
  const secret = randomBytes(32).toString("hex");
  const name = "venue_console";
  const cache = new Map();
  let finished = false;
  const server = await localServer(async (req, res) => {
    const { headers, method, url } = req;
    const reply = (status, type = "text/plain", data = "") =>
      res.writeHead(status, { "content-type": type }).end(data);
    if (headers.host !== new URL(server.origin).host ||
      !headers.cookie?.split(";").some(value => value.trim() === name + "=" + secret)) return reply(404);
    if (method === "GET" && url === "/") {
      res.setHeader("content-security-policy",
        "default-src 'none'; connect-src 'self'; img-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'");
      return reply(200, "text/html; charset=utf-8", displayHtml);
    }
    if (method === "POST" && url === "/finish") {
      if (headers.origin !== server.origin || headers["x-venue"] !== "finish") return reply(403);
      const state = await gateway.state();
      if (finished || Date.now() >= deadline || !state.ready) return reply(409);
      finished = true;
      onFinish(state);
      return reply(204);
    }
    if (method !== "GET") return reply(404);
    const state = await gateway.state();
    const remainingSeconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    if (url === "/state")
      return reply(200, "application/json", JSON.stringify({ ...state, remainingSeconds, finished }));
    if (!remainingSeconds || finished) return reply(410);
    const imagePath = url.replace(/\?v=\d{1,10}$/, "");
    const pass = imagePath.match(/^\/pass\/([0-2])\.png$/);
    let value;
    if (!state.paired && imagePath === "/pair.png") {
      value = gateway.pairingUrl();
    } else if (state.paired && pass) {
      const index = Number(pass[1]);
      const last = cache.get(index);
      if (last && (state.events[index].admitted || Date.now() - last.created < 120000)) {
        value = last.value;
      } else {
        value = await fixture.pass(index);
        cache.set(index, { value, created: Date.now() });
      }
    } else return reply(404);
    const png = await QRCode.toBuffer(value, { margin: 4, scale: 8, errorCorrectionLevel: "M" });
    return reply(200, "image/png", png);
  });
  return {
    ...server,
    cookie: { name, value: secret, url: server.origin, httpOnly: true, sameSite: "Strict" }
  };
}
