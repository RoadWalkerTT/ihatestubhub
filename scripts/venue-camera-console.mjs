// The supervisor may deliberately present a stale image. The wallet continues
// to hide it at expiry. The ordinary online gate decides both check-ins.
import { randomBytes } from "node:crypto";
import QRCode from "qrcode";
import { localServer } from "./venue-gateway.mjs";
import { cameraDisplay } from "./venue-camera-display.mjs";

export async function venueCameraConsole({ gateway, fixture, deadline, onFinish }) {
  const secret = randomBytes(32).toString("hex");
  const name = "venue_camera_console";
  const original = await fixture.cameraPass();
  gateway.expectExpired(original.token);
  // The verifier accepts the entire second at exp + 15 for clock skew.
  const showAt = original.expires + 16000;
  const png = value => QRCode.toBuffer(value, { margin: 4, scale: 8, errorCorrectionLevel: "M" });
  let finished = false, live, issuing, generation = 0;
  async function renew() {
    const { token, expires } = await fixture.cameraPass();
    if (expires <= Date.now() || token === live?.token) throw new Error("Fresh code unavailable.");
    const image = await png(token);
    gateway.expectLive(token);
    live = { token, image, expires, refresh: expires - 15000 };
    generation++;
  }

  const server = await localServer(async (req, res) => {
    const { headers, method, url } = req;
    const reply = (status, type = "text/plain", body = "") =>
      res.writeHead(status, { "content-type": type }).end(body);
    if (headers.host !== new URL(server.origin).host ||
        !headers.cookie?.split(";").some(v => v.trim() === name + "=" + secret)) return reply(404);
    if (method === "GET" && url === "/") {
      res.setHeader("content-security-policy",
        "default-src 'none'; connect-src 'self'; img-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'");
      return reply(200, "text/html; charset=utf-8", cameraDisplay);
    }
    if (method === "POST" && url === "/finish") {
      if (headers.origin !== server.origin || headers["x-venue"] !== "finish") return reply(403);
      const state = await gateway.state();
      if (!state.ready || finished || Date.now() >= deadline) return reply(409);
      finished = true;
      onFinish(state);
      return reply(204);
    }
    if (method !== "GET") return reply(404);
    const state = await gateway.state();
    const now = Date.now();
    if (url === "/state") {
      const seconds = end => Math.max(0, Math.ceil((end - now) / 1000));
      const info = { ...state, finished, remainingSeconds: seconds(deadline), wait: seconds(showAt),
        generation, refresh: live ? seconds(live.refresh) : 0 };
      return reply(200, "application/json", JSON.stringify(info));
    }
    if (finished || now >= deadline) return reply(410);
    const path = url.replace(/\?v=\d{1,10}$/, "");
    if (path === "/pair.png" && !state.paired) return reply(200, "image/png", await png(gateway.pairingUrl()));
    if (path !== "/pass.png" || !state.paired || now < showAt || state.admitted || state.retired)
      return reply(404);
    if (!state.expired) return reply(200, "image/png", await png(original.token));
    if (!live || now >= live.refresh) {
      issuing ??= renew().finally(() => { issuing = undefined; });
      await issuing;
    }
    if (Date.now() >= live.expires || Date.now() >= deadline || finished) return reply(410);
    return reply(200, "image/png", live.image);
  });
  return {
    ...server,
    cookie: { name, value: secret, url: server.origin, httpOnly: true, sameSite: "Strict" }
  };
}
