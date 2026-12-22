// Disposable pilot only. Allow one provider attempt per approved alias.
// Mount handler on a private HTTPS listener or behind its loopback proxy.
// Supply a verified bare sender, a sending key and an independent relay token.
// Each array position identifies one approved inbox for the duration of a trial.
import { createHash, timingSafeEqual } from "node:crypto";

const digest = value => createHash("sha256").update(value).digest();
const invalid = () => new Error("Check private Resend relay settings.");

// Keep the API's case folding, including the complete plus tag. Reject display
// names, lists, line breaks and non-ASCII lookalikes before normalization.
function mailbox(value) {
  if (typeof value !== "string" || /[^ -~]/.test(value)) throw invalid();
  const email = value.trim().toLowerCase();
  const [local, domain, ...extra] = email.split("@");
  if (email.length > 254 || extra.length || !domain || local.length > 64 ||
      !/^[a-z0-9_+'.-]+$/.test(local) || local.startsWith(".") || local.endsWith(".") ||
      local.includes("..") || !/\.[a-z]{2,63}$/.test(domain) ||
      !domain.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) throw invalid();
  return email;
}

async function readJson(stream) {
  const parts = [];
  let size = 0;
  for await (const part of stream) {
    size += part.byteLength;
    if (size > 4096) throw invalid();
    parts.push(part);
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts)));
}

function validChallenge(data) {
  if (!data || typeof data !== "object" || Object.keys(data).length !== 3 ||
      typeof data.email !== "string" || typeof data.code !== "string" || !/^\d{6}$/.test(data.code) ||
      typeof data.expiresAt !== "string") return false;
  const expiry = Date.parse(data.expiresAt);
  const remaining = expiry - Date.now();
  // API challenges last ten minutes. Allow a small clock difference.
  return remaining > 0 && remaining <= 11 * 60_000 && new Date(expiry).toISOString() === data.expiresAt;
}

export function createResendRelay({ apiKey, token, from, recipients, onAccepted, fetchImpl = fetch } = {}) {
  if (typeof apiKey !== "string" || !/^re_[!-~]+$/.test(apiKey) ||
      typeof token !== "string" || !/^[!-~]{32,}$/.test(token) || token === apiKey ||
      !Array.isArray(recipients) || !recipients.length || typeof fetchImpl !== "function" ||
      (onAccepted !== undefined && typeof onAccepted !== "function")) throw invalid();
  const sender = mailbox(from);
  const allowed = Array.from(recipients, mailbox);
  if (new Set(allowed).size !== allowed.length) throw invalid();
  const bearer = digest("Bearer " + token);
  const attempted = new Set();
  let mode = "send";

  // Faults are selected by the local test runner only, never by HTTP input.
  function setMode(next) {
    if (!["offline", "redirect", "send"].includes(next)) throw invalid();
    mode = next;
  }

  async function handler(req, res) {
    res.setHeader("cache-control", "private, no-store");
    const reply = status => {
      if (status !== 204) res.shouldKeepAlive = false;
      res.writeHead(status).end();
    };
    if (req.method !== "POST" || req.url !== "/send") return reply(404);
    if (req.headersDistinct.authorization?.length !== 1 ||
        !timingSafeEqual(bearer, digest(req.headers.authorization))) return reply(401);
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers["content-type"] ?? "") ||
        req.headers["content-encoding"]) return reply(415);
    if (Number(req.headers["content-length"]) > 4096) return reply(413);

    // The API gives the entire exchange eight seconds. Bound both uploads and
    // the upstream request, without a retry on uncertain provider acceptance.
    const deadline = AbortSignal.timeout(6500);
    const cancel = new AbortController();
    res.once("close", () => cancel.abort());
    const signal = AbortSignal.any([deadline, cancel.signal]);
    const interrupt = () => req.destroy();
    signal.addEventListener("abort", interrupt, { once: true });
    let data, recipientIndex;
    try {
      data = await readJson(req);
      if (!validChallenge(data)) return reply(400);
      recipientIndex = allowed.indexOf(mailbox(data.email));
    } catch {
      return reply(400);
    } finally {
      signal.removeEventListener("abort", interrupt);
    }
    if (recipientIndex === -1) return reply(403);
    if (mode === "offline") return reply(503);
    if (mode === "redirect") {
      res.setHeader("location", "/refused");
      return reply(307);
    }

    // Reserve before the first network await, even if acceptance later times
    // out. A concurrent challenge or uncertain delivery must not send twice.
    if (attempted.has(recipientIndex)) return reply(409);
    attempted.add(recipientIndex);
    try {
      const result = await fetchImpl("https://api.resend.com/emails", {
        method: "POST", redirect: "error", signal,
        headers: { authorization: "Bearer " + apiKey, "content-type": "application/json" },
        body: JSON.stringify({
          from: sender, to: [allowed[recipientIndex]], subject: "Ticket pilot sign-in",
          text: "Your ticket pilot sign-in code is " + data.code + ".\n" +
            "It expires at " + data.expiresAt + ". Do not share this code."
        })
      });
      if (!result.ok) {
        await result.body?.cancel();
        return reply(503);
      }
      const { id } = await readJson(result.body);
      if (typeof id !== "string" || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) return reply(503);
      // Provider acceptance is separate from inbox delivery or user sign-in.
      // A reporting failure must never cause the same message to be sent again.
      if (onAccepted) Promise.resolve().then(() => onAccepted({ recipientIndex, id })).catch(() => {});
      return reply(204);
    } catch {
      return reply(503);
    }
  }

  return { handler, setMode };
}
