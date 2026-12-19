import { afterEach, describe, expect, it } from "vitest";
import { POLICY_PRESETS } from "@ihatestubhub/core";
import { createApp } from "../app.js";
import { waitlistEntries } from "../db/schema.js";
import { createDatabase, type DatabaseHandle } from "../db/client.js";
import { MockPaymentAdapter } from "../adapters/payment.js";
import { DefaultIdentityAdapter } from "../adapters/identity.js";
import { resetDemoSandbox } from "../seed.js";
import { readWallet } from "../services/wallet.js";

let handle: DatabaseHandle;
afterEach(async () => { await handle?.close(); });

async function setup() {
  handle = await createDatabase();
  const paymentAdapter = new MockPaymentAdapter();
  const identityAdapter = new DefaultIdentityAdapter("wallet-test");
  const deps = { db: handle.db, paymentAdapter, identityAdapter };
  const { app, services } = createApp(deps);
  const { ticketing, auth } = services;
  const register = (n: number) => ticketing.registerIdentity({
    email: "fan" + n + "@example.com", phoneNumber: "+1415882000" + n, displayName: "Fan " + n
  });
  const seller = await register(1);
  const buyer = await register(2);
  const { event, tiers } = await ticketing.createEvent({
    name: "Test show", slug: "show", venueName: "Test", city: "Tokyo",
    startsAt: new Date(Date.now() + 86400000), policyConfig: POLICY_PRESETS.JP_ANTI_SCALP_ACT,
    currency: "JPY", tiers: [{ name: "Floor", faceValueCents: 8800, totalCapacity: 3 }]
  });
  const session = async (identityId: string) => ({
    authorization: "Bearer " + (await auth.mintSession(identityId)).sessionToken
  });
  return { app, deps, ...services, seller, buyer, session, tier: { eventId: event.id, tierId: tiers[0]!.id } };
}

describe("Disposable demo isolation", () => {
  it("rejects persistent sandbox configuration and refuses reset on ordinary databases", async () => {
    await expect(createDatabase({ sandbox: true, pgliteDataDir: "unused" })).rejects.toThrow(/in-memory/);
    await expect(createDatabase({ sandbox: true, databaseUrl: "unused" })).rejects.toThrow(/in-memory/);
    const { app, deps, ticketing } = await setup();
    expect(() => createApp({ ...deps, demoSandboxMode: true })).toThrow(/isolated/);
    expect((await app.request("/api/demo/reset", { method: "POST" })).status).toBe(404);
    await expect(resetDemoSandbox(handle.db, deps.paymentAdapter, deps.identityAdapter)).rejects.toThrow();
    expect(await ticketing.listEvents()).toHaveLength(1);
  });

  it("rolls back deletions and partial inserts on seed failure", async () => {
    handle = await createDatabase({ sandbox: true });
    const payment = new MockPaymentAdapter();
    const identity = new DefaultIdentityAdapter("rollback-test");
    const { services } = createApp({ db: handle.db, paymentAdapter: payment, identityAdapter: identity, demoSandboxMode: true });
    await resetDemoSandbox(handle.db, payment, identity);
    const before = await services.ticketing.listEvents();
    let count = 0;
    await expect(resetDemoSandbox(handle.db, payment, {
      async verifyAndHash(input) {
        if (++count === 3) throw new Error("seed failed");
        return identity.verifyAndHash(input);
      }
    })).rejects.toThrow("seed failed");
    expect(await services.ticketing.listEvents()).toEqual(before);
    expect(await services.ticketing.listIdentities()).toHaveLength(6);
  });
});

describe("Wallet and checkout", () => {
  it("exposes only the fan’s draw and charges a winning group once at primary prices", async () => {
    const { app, seller, buyer, ticketing, tier, session, deps } = await setup();
    const entry = await ticketing.enterLottery({ ...tier, identityId: seller.id, requestedQuantity: 3 });
    await ticketing.runLotteryDraw({ eventId: tier.eventId, publicBeacon: "draw-test" });
    const headers = await session(seller.id);
    const path = "/api/lottery/" + entry.id + "/claim";
    expect((await app.request("/api/wallet")).status).toBe(401);
    const wallet = await (await app.request("/api/wallet", { headers })).json();
    expect(wallet).toMatchObject({ entries: [{ status: "WON", allocatedQuantity: 3 }], tickets: [] });
    expect((await readWallet(handle.db, buyer)).entries).toHaveLength(0);
    expect((await app.request(path, { method: "POST", headers: await session(buyer.id) })).ok).toBe(false);
    expect(deps.paymentAdapter.charges.size).toBe(0);
    const results = await Promise.all([1, 2].map(() => app.request(path, { method: "POST", headers })));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await results.find((r) => r.ok)!.json()).toMatchObject({ order: { totalChargedCents: 26400 } });
    expect(deps.paymentAdapter.charges.size).toBe(1);
    expect((await readWallet(handle.db, seller)).tickets).toHaveLength(3);
  });

  it("leaves old group requests untouched until the buyer confirms one seat", async () => {
    const { seller, buyer, exchange, ticketing, tier, deps } = await setup();
    await handle.db.insert(waitlistEntries).values({
      ...tier, id: "old-group", identityId: buyer.id, requestedQuantity: 2,
      fifoPosition: 1, status: "WAITING", autoBuySetupIntentId: "old-setup"
    });
    const { tickets } = await ticketing.issuePrimaryOrder({ ...tier, identityId: seller.id, quantity: 1 });
    const sale = await exchange.listTicketInPool({ ticketId: tickets[0]!.id, sellerIdentityId: seller.id });
    expect(sale.matchOutcome.matched).toBe(false);
    const confirmed = await exchange.joinWaitlist({ ...tier, identityId: buyer.id, requestedQuantity: 1, autoBuy: false });
    expect(confirmed.waitlistEntry).toMatchObject({
      id: "old-group", requestedQuantity: 1, fifoPosition: 1, autoBuySetupIntentId: null, status: "OFFERED"
    });
    const [offer] = (await readWallet(handle.db, buyer)).offers;
    await expect(exchange.claimManualWaitlistOffer({
      waitlistEntryId: offer!.id, buyerIdentityId: buyer.id, now: offer!.expiresAt!
    })).rejects.toThrow(/expired/);
    expect(deps.paymentAdapter.charges.size).toBe(1);
    await exchange.expireStaleOffers(offer!.expiresAt!);
    expect((await readWallet(handle.db, buyer)).offers).toHaveLength(0);
  });

  it("keeps delayed reveal active outside the opt-in demo", async () => {
    const { seller, ticketing, app, tier, session } = await setup();
    const { tickets } = await ticketing.issuePrimaryOrder({ ...tier, identityId: seller.id, quantity: 1 });
    const response = await app.request("/api/tickets/" + tickets[0]!.id + "/fairpass", {
      method: "POST", headers: await session(seller.id), body: JSON.stringify({ bypassDelayForDemo: true })
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("Delayed reveal") });
  });

  it("rejects group resale and reports a discounted manual hold only to the buyer", async () => {
    const { app, seller, buyer, exchange, ticketing, tier, session, deps } = await setup();
    const { tickets } = await ticketing.issuePrimaryOrder({ ...tier, identityId: seller.id, quantity: 1 });
    const input = { ...tier, identityId: buyer.id, autoBuy: false };
    await expect(exchange.joinWaitlist({ ...input, requestedQuantity: 2 })).rejects.toThrow(/one ticket/);
    const { waitlistEntry } = await exchange.joinWaitlist(input);
    await exchange.listTicketInPool({ ticketId: tickets[0]!.id, sellerIdentityId: seller.id, requestedPriceCents: 4400 });
    const wallet = await readWallet(handle.db, buyer);
    expect(wallet.offers).toMatchObject([{ id: waitlistEntry.id, price: 4400 }]);
    expect(wallet.offers[0]!.expiresAt!.getTime()).toBeGreaterThan(Date.now());
    expect((await readWallet(handle.db, seller)).offers).toHaveLength(0);
    const headers = await session(buyer.id);
    const claim = () => app.request("/api/waitlist/" + waitlistEntry.id + "/claim", { method: "POST", headers });
    const results = await Promise.all([claim(), claim()]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(deps.paymentAdapter.refunds[0]?.amountCents).toBe(4400);
    const after = await readWallet(handle.db, buyer);
    expect(after.offers).toHaveLength(0);
    expect(after.tickets).toHaveLength(1);
  });
});
