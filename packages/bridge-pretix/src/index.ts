import crypto from "node:crypto";

export interface FairTicketRevokedEvent {
  type: "ticket.revoked";
  eventId: string;
  revokedTicketId: string;
  reason: "EXCHANGE_SOLD" | "TRANSFER_ACCEPTED" | "ADMIN_REVOKED";
}

export interface FairTicketReissuedEvent {
  type: "ticket.reissued";
  eventId: string;
  newTicketId: string;
  parentTicketId: string;
  newOwnerIdentityId: string;
}

export type ExternalIssuerWebhookEvent = FairTicketRevokedEvent | FairTicketReissuedEvent;

export interface PretixPosition {
  orderCode: string;
  positionId: number;
  itemId: number;
  /** SHA-256 of the original position secret, captured when the mapping was established. */
  originalSecretDigest: string;
}

export interface PretixBridgeConfig {
  pretixBaseUrl: string;
  organizerSlug: string;
  eventSlug: string;
  /** Bind a separate receiver to each local event. */
  eventId: string;
  apiToken: string;
  webhookSecret: string;
  resolvePretixPosition: (ticketId: string, eventId: string) => Promise<PretixPosition>;
  fetchImpl?: typeof fetch;
}

export function verifyFairTicketWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  secret: string,
  toleranceSeconds = 300,
  nowUnixSec = Math.floor(Date.now() / 1000)
): boolean {
  if (!secret || !signatureHeader || !Number.isSafeInteger(nowUnixSec) ||
      !Number.isSafeInteger(toleranceSeconds) || toleranceSeconds < 0) return false;
  const parts = /^t=([1-9]\d{0,14}),\s*v1=([0-9a-f]{64})$/.exec(signatureHeader);
  if (!parts || Math.abs(nowUnixSec - Number(parts[1])) > toleranceSeconds) return false;
  const expected = crypto.createHmac("sha256", secret).update(parts[1] + "." + rawBody).digest();
  return crypto.timingSafeEqual(expected, Buffer.from(parts[2]!, "hex"));
}

function requireValue(ok: unknown, message = "Unexpected pretix response."): asserts ok {
  if (!ok) throw new Error(message);
}

function positiveId(id: unknown) {
  return Number.isSafeInteger(id) && Number(id) > 0;
}

function identifier(value: unknown, prefix: string): value is string {
  return typeof value === "string" && value.startsWith(prefix + "_") &&
    /^[a-zA-Z0-9_-]{1,96}$/.test(value.slice(prefix.length + 1));
}

function parseEvent(rawBody: string, eventId: string): ExternalIssuerWebhookEvent {
  let value;
  try { value = JSON.parse(rawBody); }
  catch { throw new Error("Invalid issuer payload."); }
  requireValue(value?.eventId === eventId, "Issuer event mismatch.");
  if (value.type === "ticket.revoked" && identifier(value.revokedTicketId, "tkt") &&
      value.reason === "EXCHANGE_SOLD") return value;
  if (value.type === "ticket.reissued" && identifier(value.newTicketId, "tkt") &&
      identifier(value.parentTicketId, "tkt") && value.newTicketId !== value.parentTicketId &&
      identifier(value.newOwnerIdentityId, "ident")) return value;
  throw new Error("Unsupported issuer event.");
}

/** One handler per company and local event. Only exchange callbacks are supported. */
export class PretixBridgeHandler {
  private readonly base: string;
  private readonly fetchFn: typeof fetch;
  private readonly config: PretixBridgeConfig;

  constructor(config: PretixBridgeConfig) {
    const base = URL.parse(config.pretixBaseUrl);
    const slug = /^[a-zA-Z0-9_-]{1,100}$/;
    requireValue(base?.protocol === "https:" && !base.username && !base.password && !base.search && !base.hash &&
      slug.test(config.organizerSlug) && slug.test(config.eventSlug) && identifier(config.eventId, "evt") &&
      config.apiToken && !/\s/.test(config.apiToken) && config.webhookSecret?.trim().length >= 32 &&
      config.apiToken !== config.webhookSecret, "Invalid pretix bridge configuration.");
    this.config = { ...config };
    this.fetchFn = config.fetchImpl ?? fetch;
    this.base = base.href.replace(/\/$/, "") + "/api/v1/organizers/" + config.organizerSlug +
      "/events/" + config.eventSlug;
  }

  private async request(path: string, mutation?: { key: string; body: object }) {
    try {
      const response = await this.fetchFn(this.base + path, {
        method: mutation ? "POST" : "GET",
        redirect: "error",
        signal: AbortSignal.timeout(3000),
        headers: {
          authorization: "Token " + this.config.apiToken,
          ...(mutation && { "content-type": "application/json", "x-idempotency-key": mutation.key })
        },
        ...(mutation && { body: JSON.stringify(mutation.body) })
      });
      if (response.status !== (path === "/vouchers/" ? 201 : 200)) {
        await response.body?.cancel();
        throw new Error();
      }
      return await response.json() as Record<string, unknown>;
    } catch {
      // Provider errors can include request headers, voucher codes and personal data.
      throw new Error("Unable to confirm pretix operation.");
    }
  }

  /** Mount only on the event's fixed POST route. Never echo issuer details. */
  async handleRequest(request: Request): Promise<Response> {
    const reply = (status: number) => new Response(null, { status, headers: { "cache-control": "no-store" } });
    if (request.method !== "POST") return reply(405);
    if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") return reply(415);
    const signature = request.headers.get("x-fairticket-signature");
    if (!signature || !request.body) return reply(400);
    try {
      const chunks: Uint8Array[] = [];
      let length = 0;
      for await (const part of request.body) {
        length += part.byteLength;
        if (length > 4096) return reply(413);
        chunks.push(part);
      }
      const raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
      await this.handleSignedWebhook(raw, signature);
      return reply(204);
    } catch {
      return reply(400);
    }
  }

  async handleSignedWebhook(rawBody: string, signatureHeader: string | undefined, nowUnixSec?: number) {
    const { webhookSecret, eventId, resolvePretixPosition } = this.config;
    requireValue(Buffer.byteLength(rawBody) <= 4096 &&
      verifyFairTicketWebhookSignature(rawBody, signatureHeader, webhookSecret, 300, nowUnixSec),
      "Invalid X-FairTicket-Signature HMAC header.");
    const event = parseEvent(rawBody, eventId);
    const parent = event.type === "ticket.revoked" ? event.revokedTicketId : event.parentTicketId;
    const pos = await resolvePretixPosition(parent, eventId);
    requireValue(pos && positiveId(pos.positionId) && positiveId(pos.itemId) &&
      typeof pos.orderCode === "string" && pos.orderCode.length && /^[a-f0-9]{64}$/.test(pos.originalSecretDigest),
      "Missing or invalid ticket mapping.");

    // Use independent identifiers for provider retries and the private voucher.
    // Neither depends on the delivery timestamp. A new handler can replay safely.
    const operation = [this.base, eventId, parent, event.type].join("|");
    const key = crypto.createHash("sha256").update(operation).digest("hex");
    const path = "/orderpositions/" + pos.positionId + "/";
    const rotated = (data: Record<string, unknown>) => {
      requireValue(data.id === pos.positionId && data.item === pos.itemId && data.order === pos.orderCode &&
        data.canceled === false && data.variation === null && data.subevent === null && data.seat == null &&
        data.addon_to === null && data.blocked === null && Array.isArray(data.checkins) && !data.checkins.length &&
        typeof data.secret === "string" && data.secret.length);
      return crypto.createHash("sha256").update(data.secret).digest("hex") !== pos.originalSecretDigest;
    };

    const alreadyRotated = rotated(await this.request(path));
    if (event.type === "ticket.revoked") {
      if (!alreadyRotated) {
        const updated = await this.request(path + "regenerate_secrets/", { key, body: {} });
        requireValue(rotated(updated), "Original position barcode is still active.");
      }
      return { handled: true, pretixAction: "REGENERATED_BARCODE_SECRET", referenceId: String(pos.positionId) };
    }

    requireValue(alreadyRotated, "Original position barcode is still active.");
    const code = crypto.createHmac("sha256", webhookSecret)
      .update(["voucher", operation, event.newTicketId, event.newOwnerIdentityId].join("|"))
      .digest("hex").slice(0, 32).toUpperCase();
    const voucher = await this.request("/vouchers/", { key, body: {
      code, max_usages: 1, item: pos.itemId, price_mode: "set", value: "0.00",
      allow_ignore_quota: false, show_hidden_items: false, tag: "fair-exchange"
    } });
    requireValue(positiveId(voucher.id) && voucher.code === code && voucher.max_usages === 1 &&
      voucher.item === pos.itemId && voucher.price_mode === "set" && voucher.allow_ignore_quota === false &&
      typeof voucher.value === "string" && /^0(?:\.0+)?$/.test(voucher.value));
    return { handled: true, pretixAction: "ISSUED_REPLACEMENT_VOUCHER", referenceId: String(voucher.id) };
  }
}
