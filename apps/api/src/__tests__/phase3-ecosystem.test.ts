import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { InMemoryDistributedLock } from "../adapters/cache.js";
import { DefaultIdentityAdapter } from "../adapters/identity.js";
import { MockPaymentAdapter } from "../adapters/payment.js";
import { TapPayPaymentAdapter } from "../adapters/tappay.js";
import { createDatabase, type DatabaseHandle } from "../db/client.js";

describe("Phase 3 Ecosystem Suite (TapPay Taiwan Adapter, Distributed Lock, OpenAPI 3.1)", () => {
  const handles: DatabaseHandle[] = [];

  afterEach(async () => {
    while (handles.length > 0) {
      await handles.pop()!.close();
    }
  });

  it("executes TapPay Taiwan direct pay, zero-escrow pay-by-token, and refund flows", async () => {
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      requests.push({ url: String(input), body });
      return new Response(
        JSON.stringify({
          status: 0,
          msg: "Success",
          rec_trade_id: "TP202612200001",
          bank_transaction_id: "REF202612200001"
        }),
        { status: 200 }
      );
    };

    const tappay = new TapPayPaymentAdapter({
      partnerKey: "partner_test_key",
      merchantId: "merchant_tw_dome",
      sandbox: true,
      fetchImpl: mockFetch
    });

    const primary = await tappay.createPrimaryCharge({
      amountCents: 3600, // TWD 3,600 (0-decimal ISO-4217 currency)
      currency: "TWD",
      identityId: "ident_tw_1",
      eventId: "evt_taipei",
      idempotencyKey: "ord_tw_001"
    });
    expect(primary.paymentIntentId).toBe("TP202612200001");
    expect(requests[0]?.url).toContain("/payment/pay-by-prime");
    expect(requests[0]?.body.amount).toBe(3600);
    expect(requests[0]?.body.three_domain_secure).toBe(true);

    const setup = await tappay.createWaitlistSetupIntent({
      identityId: "ident_tw_2",
      eventId: "evt_taipei"
    });
    expect(setup.setupIntentId).toContain("tp_bind_");

    const reissue = await tappay.chargeOffSession({
      setupIntentId: setup.setupIntentId,
      amountCents: 3600,
      currency: "TWD",
      identityId: "ident_tw_2",
      eventId: "evt_taipei",
      idempotencyKey: "reissue_tw_001"
    });
    expect(reissue.paymentIntentId).toBe("TP202612200001");
    expect(requests[1]?.url).toContain("/payment/pay-by-token");

    const refund = await tappay.refundOriginalCharge({
      originalPaymentIntentId: primary.paymentIntentId,
      amountCents: 3600,
      idempotencyKey: "ref_tw_001"
    });
    expect(refund.refundId).toBe("REF202612200001");
    expect(requests[2]?.url).toContain("/transaction/refund");
  });

  it("throws descriptive errors when TapPay returns non-zero status code", async () => {
    const failingTapPay = new TapPayPaymentAdapter({
      partnerKey: "bad_key",
      merchantId: "merchant_tw",
      fetchImpl: async () =>
        new Response(JSON.stringify({ status: 421, msg: "Card declined by issuer" }), { status: 200 })
    });

    await expect(
      failingTapPay.createPrimaryCharge({
        amountCents: 100000,
        currency: "TWD",
        identityId: "ident_1",
        eventId: "evt_1",
        idempotencyKey: "ord_fail"
      })
    ).rejects.toThrow(/TapPay API error \(421\): Card declined/);
  });

  it("serializes overlapping critical sections via DistributedLock", async () => {
    const lock = new InMemoryDistributedLock();
    const events: string[] = [];

    const task1 = lock.withLock("match:evt1:tier1", 5000, async () => {
      events.push("t1:start");
      await new Promise((r) => setTimeout(r, 30));
      events.push("t1:end");
      return 1;
    });

    const task2 = lock.withLock("match:evt1:tier1", 5000, async () => {
      events.push("t2:start");
      events.push("t2:end");
      return 2;
    });

    const [r1, r2] = await Promise.all([task1, task2]);
    expect([r1, r2]).toEqual([1, 2]);
    expect(events).toEqual(["t1:start", "t1:end", "t2:start", "t2:end"]);
    await lock.close();
  });

  it("serves OpenAPI 3.1 contract at GET /openapi.json", async () => {
    const dbHandle = await createDatabase();
    handles.push(dbHandle);
    const { app } = createApp({
      db: dbHandle.db,
      paymentAdapter: new MockPaymentAdapter(),
      identityAdapter: new DefaultIdentityAdapter("openapi-test")
    });

    const res = await app.request("/openapi.json");
    expect(res.status).toBe(200);
    const spec = (await res.json()) as {
      openapi: string;
      info: { version: string; license: { name: string } };
      paths: Record<string, unknown>;
    };

    expect(spec.openapi).toBe("3.1.0");
    expect(spec.info.version).toBe("0.5.0");
    expect(spec.info.license.name).toBe("Apache-2.0");
    expect(Object.keys(spec.paths)).toContain("/api/exchange/listings");
    expect(Object.keys(spec.paths)).toContain("/webhooks/stripe");
    expect(Object.keys(spec.paths)).toContain("/api/privacy/gdpr-erase");
  });
});
