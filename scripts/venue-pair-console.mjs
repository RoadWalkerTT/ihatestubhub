// This server is private to the supervisor's browser. No QR payloads,
// assignment IDs or operator credentials belong in the status response.
import { randomBytes } from "node:crypto";
import QRCode from "qrcode";
import { localServer } from "./venue-gateway.mjs";
import { pairDisplay } from "./venue-pair-display.mjs";

export async function venuePairConsole({ gateway, fixture, deadline, onFinish }) {
  const secret = randomBytes(32).toString("hex");
  const name = "venue_pair_console";
  let finished = false, busy = false, ticket;
  const active = () => !finished && Date.now() < deadline;
  const png = value => QRCode.toBuffer(value, { margin: 4, scale: 8, errorCorrectionLevel: "M" });

  // Both scanners see the same image. Rotate before the 300-second pass
  // expires, and share the in-flight request if the console is reloaded.
  function currentTicket() {
    if (!ticket || Date.now() >= ticket.refresh) {
      const current = { refresh: Date.now() + 240000, image: Promise.resolve(fixture.pass(2)).then(png) };
      ticket = current;
      current.image.catch(() => { if (ticket === current) ticket = undefined; });
    }
    return ticket.image;
  }

  const server = await localServer(async (req, res) => {
    const { headers, method, url } = req;
    const reply = (status, type = "text/plain", data = "") =>
      res.writeHead(status, { "content-type": type }).end(data);
    if (headers.host !== new URL(server.origin).host ||
      !headers.cookie?.split(";").some(item => item.trim() === name + "=" + secret)) return reply(404);

    if (method === "POST" && (url === "/review" || url === "/finish")) {
      if (headers.origin !== server.origin || headers["x-venue"] !== url.slice(1)) return reply(403);
      if (!active() || busy) return reply(409);
      busy = true;
      try {
        const state = await gateway.state();
        if (!active()) return reply(409);
        if (url === "/review") {
          if (!state.canReview || await gateway.review() !== 1) return reply(409);
        } else {
          if (!state.ready) return reply(409);
          finished = true;
          onFinish(state);
        }
        return reply(204);
      } finally {
        busy = false;
      }
    }
    if (method !== "GET") return reply(404);
    if (url === "/") {
      res.setHeader("content-security-policy",
        "default-src 'none'; connect-src 'self'; img-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'");
      return reply(200, "text/html; charset=utf-8", pairDisplay);
    }
    const state = await gateway.state();
    if (url === "/state") {
      const remainingSeconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      return reply(200, "application/json", JSON.stringify({ ...state, remainingSeconds, finished }));
    }
    if (!active()) return reply(410);
    const imagePath = url.replace(/\?v=\d{1,10}$/, "");
    const gate = imagePath.match(/^\/pair\/([AB])\.png$/)?.[1];
    if (gate && state.lanes.some(l => l.gateId === gate && !l.paired))
      return reply(200, "image/png", await png(gateway.pairingUrl(gate)));
    if (imagePath === "/pass.png" && !state.admitted && state.lanes.length === 2 && state.lanes.every(l => l.paired))
      return reply(200, "image/png", await currentTicket());
    return reply(404);
  });
  return {
    ...server,
    cookie: { name, value: secret, url: server.origin, httpOnly: true, sameSite: /** @type {const} */ ("Strict") }
  };
}
