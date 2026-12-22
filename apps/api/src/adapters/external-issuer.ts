import crypto from "node:crypto";

/**
 * Optional Bridge Adapter allowing existing primary ticketing systems
 * (e.g., pretix, Hi.Events, or custom stadium box offices) to plug into
 * the ihatestubhub closed-loop face-value exchange engine via HMAC-SHA256 signed webhooks.
 */
export interface ExternalIssuerAdapter {
  assertDestination?(webhookUrl: string): void;
  notifyTicketRevoked(input: {
    webhookUrl: string;
    eventId: string;
    revokedTicketId: string;
    reason: "EXCHANGE_SOLD" | "TRANSFER_ACCEPTED" | "ADMIN_REVOKED";
  }): Promise<void>;
  notifyTicketReissued(input: {
    webhookUrl: string;
    eventId: string;
    newTicketId: string;
    parentTicketId: string;
    newOwnerIdentityId: string;
  }): Promise<void>;
}

export function signExternalIssuerWebhook(
  rawBody: string,
  secret: string,
  timestampUnixSec = Math.floor(Date.now() / 1000)
): string {
  const sig = crypto
    .createHmac("sha256", secret)
    .update(`${timestampUnixSec}.${rawBody}`)
    .digest("hex");
  return `t=${timestampUnixSec},v1=${sig}`;
}

export function validIssuerUrl(value: string) {
  const url = URL.parse(value);
  return url?.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash &&
    url.href === value;
}

export class WebhookExternalIssuerAdapter implements ExternalIssuerAdapter {
  public readonly dispatchedEvents: Array<{
    payload: Record<string, unknown>;
    signatureHeader: string;
    webhookUrl: string;
  }> = [];

  private readonly signingSecret: string;

  constructor(
    signingSecret?: string,
    private readonly destination = process.env.EXTERNAL_ISSUER_WEBHOOK_URL?.trim(),
    private readonly fetchFn: typeof fetch = fetch
  ) {
    const resolved = signingSecret ?? process.env.EXTERNAL_ISSUER_WEBHOOK_SECRET?.trim();
    if (!resolved) {
      if (process.env.NODE_ENV === "production") {
        throw new Error(
          "EXTERNAL_ISSUER_WEBHOOK_SECRET environment variable is required in production."
        );
      }
      this.signingSecret = crypto.randomBytes(32).toString("hex");
      this.destination = undefined;
    } else {
      this.signingSecret = resolved;
    }
  }

  assertDestination(webhookUrl: string) {
    if (webhookUrl.startsWith("mock://") && process.env.NODE_ENV !== "production") return;
    if (!validIssuerUrl(webhookUrl) || webhookUrl !== this.destination || this.signingSecret.length < 32)
      throw new Error("An approved HTTPS issuer destination and signing secret are required.");
  }

  private async dispatch(webhookUrl: string, payload: Record<string, unknown>): Promise<void> {
    this.assertDestination(webhookUrl);
    const rawBody = JSON.stringify(payload);
    const signatureHeader = signExternalIssuerWebhook(rawBody, this.signingSecret);
    if (webhookUrl.startsWith("mock://")) {
      this.dispatchedEvents.push({ payload, signatureHeader, webhookUrl });
      return;
    }
    try {
      const result = await this.fetchFn(webhookUrl, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
        headers: {
          "content-type": "application/json",
          "x-fairticket-signature": signatureHeader
        },
        body: rawBody
      });
      await result.body?.cancel();
      if (result.status !== 204) throw new Error();
    } catch {
      throw new Error("Issuer did not confirm delivery.");
    }
  }

  async notifyTicketRevoked(input: {
    webhookUrl: string;
    eventId: string;
    revokedTicketId: string;
    reason: "EXCHANGE_SOLD" | "TRANSFER_ACCEPTED" | "ADMIN_REVOKED";
  }): Promise<void> {
    await this.dispatch(input.webhookUrl, {
      type: "ticket.revoked",
      eventId: input.eventId,
      revokedTicketId: input.revokedTicketId,
      reason: input.reason
    });
  }

  async notifyTicketReissued(input: {
    webhookUrl: string;
    eventId: string;
    newTicketId: string;
    parentTicketId: string;
    newOwnerIdentityId: string;
  }): Promise<void> {
    await this.dispatch(input.webhookUrl, {
      type: "ticket.reissued",
      eventId: input.eventId,
      newTicketId: input.newTicketId,
      parentTicketId: input.parentTicketId,
      newOwnerIdentityId: input.newOwnerIdentityId
    });
  }
}
