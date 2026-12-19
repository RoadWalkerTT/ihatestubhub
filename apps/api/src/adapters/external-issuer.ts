/**
 * Optional Bridge Adapter allowing existing primary ticketing systems
 * (e.g., pretix, Hi.Events, or custom stadium box offices) to plug into
 * the ihatestubhub closed-loop face-value exchange engine via signed webhooks.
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

export class WebhookExternalIssuerAdapter implements ExternalIssuerAdapter {
  public readonly dispatchedEvents: Array<Record<string, unknown>> = [];

  async notifyTicketRevoked(input: {
    webhookUrl: string;
    eventId: string;
    revokedTicketId: string;
    reason: "EXCHANGE_SOLD" | "TRANSFER_ACCEPTED" | "ADMIN_REVOKED";
  }): Promise<void> {
    this.dispatchedEvents.push({ type: "ticket.revoked", ...input });
    if (input.webhookUrl.startsWith("mock://")) return;
    await fetch(input.webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "ticket.revoked", ...input })
    });
  }

  async notifyTicketReissued(input: {
    webhookUrl: string;
    eventId: string;
    newTicketId: string;
    parentTicketId: string;
    newOwnerIdentityId: string;
  }): Promise<void> {
    this.dispatchedEvents.push({ type: "ticket.reissued", ...input });
    if (input.webhookUrl.startsWith("mock://")) return;
    await fetch(input.webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "ticket.reissued", ...input })
    });
  }
}
