import crypto from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { PretixBridgeHandler, verifyFairTicketWebhookSignature, type PretixBridgeConfig } from "../index.js";

const id = () => crypto.randomUUID();
const secret = id();
const original = id();
const originalSecretDigest = crypto.createHash("sha256").update(original).digest("hex");
const position = {
  id: 42, order: "ORD99", item: 7, secret: original, checkins: [], canceled: false,
  variation: null, addon_to: null, subevent: null, seat: null, blocked: null
};
const base = "https://venue.example.invalid/api/v1/organizers/test/events/test";
const revoked = {
  type: "ticket.revoked", eventId: "evt_1", revokedTicketId: "tkt_old", reason: "EXCHANGE_SOLD"
};
const reissued = {
  type: "ticket.reissued", eventId: "evt_1", parentTicketId: "tkt_old",
  newTicketId: "tkt_new", newOwnerIdentityId: "ident_buyer"
};

function sign(rawBody: string, ts = Math.floor(Date.now() / 1000)): string {
  const sig = crypto.createHmac("sha256", secret).update(ts + "." + rawBody).digest("hex");
  return "t=" + ts + ",v1=" + sig;
}

function config(fetchImpl: typeof fetch): PretixBridgeConfig {
  return {
    pretixBaseUrl: "https://venue.example.invalid/",
    organizerSlug: "test", eventSlug: "test", eventId: "evt_1", apiToken: id(), webhookSecret: secret,
    resolvePretixPosition: async () => ({
      orderCode: position.order, positionId: position.id, itemId: position.item, originalSecretDigest
    }),
    fetchImpl
  };
}

async function deliver(handler: PretixBridgeHandler, payload: object) {
  const raw = JSON.stringify(payload);
  return handler.handleSignedWebhook(raw, sign(raw));
}

describe("pretix exchange receiver", () => {
  it("requires a single exact signature for the original body within the allowed window", () => {
    const raw = JSON.stringify(revoked);
    const timestamp = 1797724800;
    const sig = sign(raw, timestamp);
    const valid = (header: string) => verifyFairTicketWebhookSignature(raw, header, secret, 300, timestamp);
    expect(valid(sig)).toBe(true);
    for (const header of [sig + "a", sig + "zz", sig + "," + sig, sig.slice(0, -1),
      sign(raw, timestamp - 301), sign(raw, timestamp + 301)]) expect(valid(header)).toBe(false);
    expect(verifyFairTicketWebhookSignature(raw + " ", sig, secret, 300, timestamp)).toBe(false);
    expect(verifyFairTicketWebhookSignature(raw, sig, id(), 300, timestamp)).toBe(false);
  });

  it("rejects configuration mistakes, unexpected events and oversized requests before lookup", async () => {
    const send = vi.fn();
    const options = { ...config(send), resolvePretixPosition: vi.fn() };
    for (const change of [
      { pretixBaseUrl: "http://example.invalid" }, { pretixBaseUrl: "https://example.invalid?q=1" },
      { organizerSlug: ".." }, { eventSlug: "a/b" }, { webhookSecret: options.apiToken },
      { eventId: "" }, { webhookSecret: "" }, { apiToken: "" }
    ]) expect(() => new PretixBridgeHandler({ ...options, ...change })).toThrow();
    const handler = new PretixBridgeHandler(options);
    for (const event of [
      { ...revoked, eventId: "evt_2" }, { ...revoked, reason: "other" }, { ...revoked, type: "ticket.new" },
      { ...revoked, revokedTicketId: "old" }, { ...reissued, newTicketId: reissued.parentTicketId },
      { ...reissued, newOwnerIdentityId: 4 }
    ]) await expect(deliver(handler, event)).rejects.toThrow();
    const post = (body: string, signature?: string) => handler.handleRequest(new Request(base, {
      method: "POST", body, headers: {
        "content-type": "application/json", "x-fairticket-signature": signature ?? sign(body)
      }
    }));
    expect((await post("x".repeat(4097))).status).toBe(413);
    expect((await post(JSON.stringify(revoked), "invalid")).status).toBe(400);
    expect((await post("{")).status).toBe(400);
    expect((await handler.handleRequest(new Request(base))).status).toBe(405);
    expect(send).not.toHaveBeenCalled();
    expect(options.resolvePretixPosition).not.toHaveBeenCalled();
  });

  it("refuses out-of-order reissue and mismatched, used or unsupported positions", async () => {
    for (const change of [
      { id: 43 }, { order: "OTHER" }, { item: 10 }, { canceled: true }, { checkins: [{}] },
      { subevent: 1 }, { addon_to: 2 }, { variation: 3 }, { seat: "A" }, { blocked: ["blocked"] }
    ]) {
      const request = vi.fn(async () => Response.json({ ...position, ...change }));
      await expect(deliver(new PretixBridgeHandler(config(request)), revoked)).rejects.toThrow();
      expect(request).toHaveBeenCalledTimes(1);
    }
    const request = vi.fn(async () => Response.json(position));
    const handler = new PretixBridgeHandler(config(request));
    await expect(deliver(handler, reissued)).rejects.toThrow(/still active/);
    expect(request).toHaveBeenCalledTimes(1);
    await expect(deliver(handler, revoked)).rejects.toThrow(/still active/);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("validates provider responses and keeps provider errors private", async () => {
    const rotated = { ...position, secret: id() };
    for (const change of [
      { code: "OTHER" }, { id: null }, { max_usages: 2 }, { item: 8 }, { price_mode: "subtract" },
      { value: "1.00" }, { allow_ignore_quota: true }
    ]) {
      const handler = new PretixBridgeHandler(config(async (_url, init) =>
        init?.method === "GET" ? Response.json(rotated) :
          Response.json({ id: 4, ...JSON.parse(String(init?.body)), ...change }, { status: 201 })));
      await expect(deliver(handler, reissued)).rejects.toThrow(/Unexpected pretix response/);
    }
    for (const send of [
      () => Promise.reject(new Error(secret)), () => Promise.resolve(new Response(secret, { status: 503 }))
    ]) await expect(deliver(new PretixBridgeHandler(config(send)), revoked))
      .rejects.toThrow(/^Unable to confirm pretix operation\.$/);
  });

  it("uses the single position endpoint and stable, separate mutation keys after a restart", async () => {
    const calls: Array<{ url: string; key: string; body: Record<string, unknown> }> = [];
    const current = { ...position };
    const options = config(async (url, init) => {
      expect(init?.redirect).toBe("error");
      expect(init?.signal).toBeDefined();
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization") === "Token " + options.apiToken).toBe(true);
      if (init?.method === "GET") return Response.json(current);
      const body = JSON.parse(String(init?.body));
      const key = headers.get("x-idempotency-key")!;
      calls.push({ url: String(url), key, body });
      if (String(url).endsWith("/regenerate_secrets/")) {
        current.secret = id();
        return Response.json(current);
      }
      return Response.json({ id: 35, ...body }, { status: 201 });
    });
    for (let i = 0; i < 2; i++) {
      const bridge = new PretixBridgeHandler(options);
      expect((await deliver(bridge, revoked)).pretixAction).toBe("REGENERATED_BARCODE_SECRET");
      expect(await deliver(bridge, reissued)).toEqual({
        handled: true, pretixAction: "ISSUED_REPLACEMENT_VOUCHER", referenceId: "35"
      });
    }
    expect(calls.map(c => c.url)).toEqual([
      base + "/orderpositions/42/regenerate_secrets/", base + "/vouchers/", base + "/vouchers/"
    ]);
    expect(calls[0]?.body).toEqual({});
    expect(calls[0]?.key).not.toBe(calls[1]?.key);
    expect(calls[1]?.key).toMatch(/^[0-9a-f]{64}$/);
    expect(calls[2]).toEqual(calls[1]);
    expect(calls[1]?.body).toMatchObject({
      max_usages: 1, item: 7, price_mode: "set", value: "0.00", allow_ignore_quota: false
    });
    expect(JSON.stringify(calls)).not.toContain(reissued.newOwnerIdentityId);
    expect(JSON.stringify(calls)).not.toContain(reissued.newTicketId);
  });
});
