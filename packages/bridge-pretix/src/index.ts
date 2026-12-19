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

export interface PretixBridgeConfig {
  pretixBaseUrl: string;
  organizerSlug: string;
  eventSlug: string;
  apiToken: string;
  webhookSecret: string;
  /** Maps ihatestubhub ticketId -> pretix order position ID / order code */
  resolvePretixPosition: (ticketId: string) => Promise<{
    orderCode: string;
    positionId: number;
    itemId: number;
  }>;
  fetchImpl?: typeof fetch;
}

export function verifyFairTicketWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  secret: string,
  toleranceSeconds = 300,
  nowUnixSec = Math.floor(Date.now() / 1000)
): boolean {
  if (!signatureHeader) return false;
  const parts = Object.fromEntries(
    signatureHeader.split(",").map((kv) => {
      const [k, v] = kv.split("=");
      return [k?.trim(), v?.trim()];
    })
  );
  const ts = Number(parts.t);
  const v1 = parts.v1;
  if (!Number.isFinite(ts) || !v1) return false;
  if (Math.abs(nowUnixSec - ts) > toleranceSeconds) return false;

  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${ts}.${rawBody}`)
    .digest("hex");

  const bufA = Buffer.from(expected, "hex");
  const bufB = Buffer.from(v1, "hex");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Translates HMAC-verified ihatestubhub face-value exchange events into pretix REST API mutations:
 * - On `ticket.revoked`: cancels or regenerates the old pretix order position secret so the old barcode dies immediately.
 * - On `ticket.reissued`: issues a locked single-use replacement voucher / order position for the verified new owner.
 */
export class PretixBridgeHandler {
  private readonly fetchFn: typeof fetch;

  constructor(private readonly config: PretixBridgeConfig) {
    this.fetchFn = config.fetchImpl ?? fetch;
  }

  async handleSignedWebhook(
    rawBody: string,
    signatureHeader: string | undefined,
    nowUnixSec?: number
  ): Promise<{ handled: boolean; pretixAction: string; referenceId: string }> {
    const valid = verifyFairTicketWebhookSignature(
      rawBody,
      signatureHeader,
      this.config.webhookSecret,
      300,
      nowUnixSec
    );
    if (!valid) {
      throw new Error("Invalid X-FairTicket-Signature HMAC header.");
    }

    const event = JSON.parse(rawBody) as ExternalIssuerWebhookEvent;
    const base = `${this.config.pretixBaseUrl.replace(/\/$/, "")}/api/v1/organizers/${this.config.organizerSlug}/events/${this.config.eventSlug}`;
    const authHeaders = {
      authorization: `Token ${this.config.apiToken}`,
      "content-type": "application/json"
    };

    if (event.type === "ticket.revoked") {
      const pos = await this.config.resolvePretixPosition(event.revokedTicketId);
      const res = await this.fetchFn(
        `${base}/orderpositions/${pos.positionId}/regenerate_secret/`,
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            comment: `Revoked via ihatestubhub (${event.reason})`
          })
        }
      );
      if (!res.ok) {
        throw new Error(`pretix revoke API failed (${res.status})`);
      }
      return {
        handled: true,
        pretixAction: "REGENERATED_BARCODE_SECRET",
        referenceId: `${pos.orderCode}#${pos.positionId}`
      };
    }

    if (event.type === "ticket.reissued") {
      const parentPos = await this.config.resolvePretixPosition(event.parentTicketId);
      const res = await this.fetchFn(`${base}/vouchers/`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          code: `FTH-${event.newTicketId.toUpperCase()}`,
          max_usages: 1,
          item: parentPos.itemId,
          price_mode: "set",
          value: "0.00",
          tag: "ihatestubhub-face-value-reissue",
          comment: `Reissued from ${event.parentTicketId} to ${event.newOwnerIdentityId}`
        })
      });
      if (!res.ok) {
        throw new Error(`pretix reissue voucher API failed (${res.status})`);
      }
      return {
        handled: true,
        pretixAction: "ISSUED_REPLACEMENT_VOUCHER",
        referenceId: `FTH-${event.newTicketId.toUpperCase()}`
      };
    }

    throw new Error("Unsupported external issuer webhook event type.");
  }
}
