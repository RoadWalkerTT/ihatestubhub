import crypto from "node:crypto";

/**
 * Optional Bridge Adapter allowing existing primary ticketing systems
 * (e.g., pretix, Hi.Events, or custom stadium box offices) to plug into
 * the ihatestubhub closed-loop face-value exchange engine via HMAC-SHA256 signed webhooks.
 */
export interface ExternalIssuerAdapter {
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

export class WebhookExternalIssuerAdapter implements ExternalIssuerAdapter {
  public readonly dispatchedEvents: Array<{
    payload: Record<string, unknown>;
    signatureHeader: string;
    webhookUrl: string;
  }> = [];

  private readonly signingSecret: string;

  constructor(signingSecret?: string) {
    const resolved = signingSecret ?? process.env.EXTERNAL_ISSUER_WEBHOOK_SECRET?.trim();
    if (!resolved) {
      if (process.env.NODE_ENV === "production") {
        throw new Error(
          "EXTERNAL_ISSUER_WEBHOOK_SECRET environment variable is required in production."
        );
      }
      this.signingSecret = crypto.randomBytes(32).toString("hex");
    } else {
      this.signingSecret = resolved;
    }
  }

  private async dispatch(webhookUrl: string, payload: Record<string, unknown>): Promise<void> {
    const rawBody = JSON.stringify(payload);
    const signatureHeader = signExternalIssuerWebhook(rawBody, this.signingSecret);
    this.dispatchedEvents.push({ payload, signatureHeader, webhookUrl });
    if (webhookUrl.startsWith("mock://")) return;

    await fetch(webhookUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-fairticket-signature": signatureHeader
      },
      body: rawBody
    });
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
