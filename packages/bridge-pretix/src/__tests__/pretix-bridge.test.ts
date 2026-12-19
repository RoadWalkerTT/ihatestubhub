import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { PretixBridgeHandler, verifyFairTicketWebhookSignature } from "../index.js";

function sign(rawBody: string, secret: string, ts = 1797724800): string {
  const sig = crypto.createHmac("sha256", secret).update(`${ts}.${rawBody}`).digest("hex");
  return `t=${ts},v1=${sig}`;
}

describe("@ihatestubhub/bridge-pretix", () => {
  it("verifies HMAC-SHA256 signatures and rejects forged or stale timestamps", () => {
    const body = JSON.stringify({ type: "ticket.revoked", revokedTicketId: "tkt_1" });
    const sig = sign(body, "secret_123", 1797724800);

    expect(verifyFairTicketWebhookSignature(body, sig, "secret_123", 300, 1797724810)).toBe(true);
    expect(verifyFairTicketWebhookSignature(body, sig, "wrong_key", 300, 1797724810)).toBe(false);
    expect(verifyFairTicketWebhookSignature(body, sig, "secret_123", 300, 1797729999)).toBe(false);
  });

  it("translates signed ticket.revoked and ticket.reissued webhooks into pretix REST API calls", async () => {
    const calls: Array<{ url: string; method: string; body: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      calls.push({
        url: String(input),
        method: init?.method ?? "GET",
        body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const bridge = new PretixBridgeHandler({
      pretixBaseUrl: "https://tickets.example.org",
      organizerSlug: "savannah-club",
      eventSlug: "opening-night",
      apiToken: "pretix-token-abc",
      webhookSecret: "bridge-secret",
      resolvePretixPosition: async () => ({
        orderCode: "ORD99",
        positionId: 42,
        itemId: 7
      }),
      fetchImpl: mockFetch
    });

    const revokeBody = JSON.stringify({
      type: "ticket.revoked",
      eventId: "evt_1",
      revokedTicketId: "tkt_old",
      reason: "EXCHANGE_SOLD"
    });
    const revokeRes = await bridge.handleSignedWebhook(
      revokeBody,
      sign(revokeBody, "bridge-secret", 1797724800),
      1797724810
    );
    expect(revokeRes.pretixAction).toBe("REGENERATED_BARCODE_SECRET");
    expect(calls[0]?.url).toBe(
      "https://tickets.example.org/api/v1/organizers/savannah-club/events/opening-night/orderpositions/42/regenerate_secret/"
    );

    const reissueBody = JSON.stringify({
      type: "ticket.reissued",
      eventId: "evt_1",
      newTicketId: "tkt_new",
      parentTicketId: "tkt_old",
      newOwnerIdentityId: "ident_fan_2"
    });
    const reissueRes = await bridge.handleSignedWebhook(
      reissueBody,
      sign(reissueBody, "bridge-secret", 1797724800),
      1797724810
    );
    expect(reissueRes.pretixAction).toBe("ISSUED_REPLACEMENT_VOUCHER");
    expect(calls[1]?.url).toBe(
      "https://tickets.example.org/api/v1/organizers/savannah-club/events/opening-night/vouchers/"
    );
    expect(calls[1]?.body.code).toBe("FTH-TKT_NEW");
  });
});
