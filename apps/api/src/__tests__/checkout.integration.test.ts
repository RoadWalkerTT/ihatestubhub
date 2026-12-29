import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../app.js";
import type { HostedInput, HostedProvider, HostedState } from "../adapters/hosted.js";
import { DefaultIdentityAdapter } from "../adapters/identity.js";
import { MockPaymentAdapter, PaymentUnconfirmed } from "../adapters/payment.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDatabase, type DatabaseHandle } from "../db/client.js";
import {
  checkouts, events, identities, lotteryEntries, orders, paymentSignals, ticketTiers, tickets
} from "../db/schema.js";
import { CheckoutConflict, CheckoutService } from "../services/checkout.service.js";
import { signStripeWebhookPayload } from "../services/webhook.service.js";
import { createLocalTestDatabase } from "./local-database.js";

const secret = randomUUID();
const ref = (prefix: string) => prefix + randomUUID().replaceAll("-", "");
const states = new Map<string, HostedState>();
const provider: HostedProvider = {
  async create(input) {
    if (!states.has(input.id)) {
      const id = ref("cs_test_");
      states.set(input.id, { status: "OPEN", id, url: "https://checkout.stripe.com/c/pay/" + id });
    }
    return states.get(input.id)!;
  },
  async retrieve(input, id) {
    const state = states.get(input.id);
    if (!state || state.id !== id) throw new PaymentUnconfirmed();
    return state;
  },
  async expire(input, id) {
    const state = await this.retrieve(input, id);
    if (state.status === "OPEN") states.set(input.id, { id, status: "EXPIRED" });
    return states.get(input.id)!;
  },
  async refund(input, intent, key) {
    const state = states.get(input.id)!;
    if (state.paymentIntentId !== intent || key !== "refund:" + input.id) throw new PaymentUnconfirmed();
    states.set(input.id, { ...state, refundedCents: input.amountCents });
    return "SUCCEEDED";
  }
};
const admin = randomUUID(), buyer = randomUUID(), other = randomUUID(), gate = randomUUID();
const tokens = new Map<string,string>();
let handle: DatabaseHandle;
let api: ReturnType<typeof createApp>;
let checkout: CheckoutService;
const options = () => ({
  db: handle.db, identityAdapter: new DefaultIdentityAdapter(randomUUID()), webhookSecret: secret,
  paymentAdapter: new MockPaymentAdapter({ disabled: true })
});
beforeAll(async () => {
  handle = await createLocalTestDatabase();
  api = createApp({ ...options(), hostedProvider: provider });
  checkout = api.services.checkout;
  for (const id of [admin, buyer, other, gate]) {
    await handle.db.insert(identities).values({
      id, email: id + "@example.invalid", displayName: "Test", phoneHash: randomUUID(),
      identityDedupHash: randomUUID(), verificationLevel: "EMAIL_ONLY",
      role: id === admin ? "ORGANIZER_ADMIN" : id === gate ? "GATE_STAFF" : "FAN"
    });
    tokens.set(id, (await api.services.auth.mintSession(id)).sessionToken);
  }
});
afterAll(async () => {
  if (!handle) return;
  await handle.db.update(identities).set({ role: "FAN" }).where(eq(identities.id, admin));
  await handle.close();
});

const request = (path: string, actor?: string, body?: unknown, app = api.app) => app.request(path, {
  method: body === undefined ? "GET" : "POST",
  headers: { "content-type": "application/json", ...(actor && { authorization: "Bearer " + tokens.get(actor) }) },
  body: body === undefined ? undefined : JSON.stringify(body)
});
const draft = () => ({
  name: "Test game", city: "Test city", venueName: "Arena", venueTimeZone: "UTC", priceCents: 1250,
  capacity: 1, startsAt: new Date(Date.now() + 86400_000).toISOString(), allocationMode: "DIRECT"
});
async function event(mode = "DIRECT") {
  const response = await request("/api/organizer/events", admin, { ...draft(), allocationMode: mode });
  expect(response.status).toBe(201);
  const { event } = await response.json();
  const eventId = event.id as string, tierId = event.tiers[0].id as string;
  expect(event).toMatchObject({ paidAdmission: true, freeAdmission: false, publicationStatus: "DRAFT" });
  expect((await request("/api/organizer/events/" + eventId + "/publish", admin, {})).status).toBe(200);
  const selection = { eventId, tierId, requestId: randomUUID() };
  const ledger = async () => ({
    sold: await handle.db.select().from(orders).where(eq(orders.eventId, eventId)),
    passes: await handle.db.select().from(tickets).where(eq(tickets.eventId, eventId)),
    allocated: (await handle.db.select().from(ticketTiers).where(eq(ticketTiers.id, tierId)))[0]!.allocatedCount
  });
  return { eventId, tierId, selection, ledger };
}

async function opened() {
  const f = await event();
  const { checkout: { id } } = await checkout.start(buyer, f.selection);
  const session = states.get(id)!;
  const paid: HostedState = { id: session.id, status: "PAID", paymentIntentId: ref("pi_"), refundedCents: 0 };
  const pay = () => { states.set(id, paid); return checkout.sync(id, buyer); };
  const complete = () => ({ id: session.id, metadata: { checkoutId: id } });
  const dispute = { id: ref("dp_"), payment_intent: paid.paymentIntentId };
  return { ...f, id, paid, pay, complete, dispute };
}
function send(type: string, object: object, id = ref("evt_"), livemode = false, signingSecret = secret) {
  const body = JSON.stringify({ id, type, livemode, data: { object } });
  return api.app.request("/webhooks/stripe", {
    method: "POST", headers: { "stripe-signature": signStripeWebhookPayload(body, signingSecret) }, body
  });
}
const finished = "checkout.session.completed";
const read = async (id: string) =>
  (await handle.db.select().from(checkouts).where(eq(checkouts.id,id)))[0]!;
const markDue = async (id: string) =>
  handle.db.update(checkouts).set({ nextCheckAt: new Date(0) }).where(eq(checkouts.id, id));

describe("Paid pilot boundaries", () => {
  it("requires a configured pilot, a published draft and sufficient time", async () => {
    const off = createApp(options()).app;
    expect((await request("/api/organizer/events", admin, draft(), off)).status).toBe(409);
    expect((await request("/api/organizer/events", admin, { ...draft(), priceCents: 0 })).status).toBe(400);
    expect((await request("/api/organizer/events", admin, {
      ...draft(), startsAt: new Date(Date.now() + 30 * 60_000).toISOString()
    })).status).toBe(409);
    const input = { ...draft(), requestId: randomUUID() };
    const { event } = await (await request("/api/organizer/events", admin, input)).json();
    expect((await request("/api/organizer/events", admin, { ...input, priceCents: 800 })).status).toBe(409);
    const selection = { eventId: event.id, tierId: event.tiers[0].id, requestId: randomUUID() };
    await expect(checkout.start(buyer, selection)).rejects.toThrow(CheckoutConflict);
    expect((await request("/api/organizer/events/" + event.id + "/publish", admin, {}, off)).status).toBe(409);
    expect((await request("/api/organizer/events/" + event.id + "/publish", admin, {})).status).toBe(200);
    await handle.db.update(events).set({ startsAt: new Date() }).where(eq(events.id, event.id));
    await expect(checkout.start(buyer, selection)).rejects.toThrow(CheckoutConflict);
  });

  it("blocks spoofed price, bypasses, other fans, anonymous users and staff", async () => {
    const f = await opened();
    expect((await request("/api/checkouts", buyer, { ...f.selection, amountCents: 1 })).status).toBe(400);
    expect((await request("/api/checkouts")).status).toBe(401);
    expect((await request("/api/checkouts", gate, f.selection)).status).toBe(403);
    expect((await request("/api/events/" + f.eventId + "/direct-claim", buyer, { tierId: f.tierId })).status).toBe(409);
    expect((await request("/api/organizer/payments", gate)).status).toBe(403);
    expect((await request("/api/organizer/payments/" + f.id + "/refund", buyer, {})).status).toBe(403);
    for (const action of ["cancel", "sync"])
      expect((await request("/api/checkouts/" + f.id + "/" + action, other, {})).status).toBe(409);
    expect((await checkout.list(other)).some(row => row.id === f.id)).toBe(false);
    expect((await request("/api/privacy/gdpr-erase", buyer, {})).status).toBe(400);
    const res = await request("/api/organizer/payments/" + f.id + "/sync", admin, {});
    expect(res.ok).toBe(true);
    expect(await res.text()).not.toMatch(/checkout\.stripe|sessionId|identityId|paymentIntentId|requestId|email|url/i);
  });

  it("serializes last seat competition and idempotent parallel retries", async () => {
    const f = await event();
    const outcomes = await Promise.allSettled([buyer, other].map(id => checkout.start(id, f.selection)));
    expect(outcomes.filter(r => r.status === "fulfilled")).toHaveLength(1);
    const winner = outcomes[0]!.status === "fulfilled" ? buyer : other;
    const [a, b] = await Promise.all([checkout.start(winner, f.selection), checkout.start(winner, f.selection)]);
    expect(a.checkout.id).toBe(b.checkout.id);
    await expect(checkout.start(winner, { ...f.selection, requestId: randomUUID() })).rejects.toThrow(CheckoutConflict);
    await expect(checkout.start(winner, { ...f.selection, tierId: randomUUID() })).rejects.toThrow(CheckoutConflict);
    expect(await f.ledger()).toEqual({ allocated: 1, sold: [], passes: [] });
    await checkout.cancel(a.checkout.id, winner);
    expect(await f.ledger()).toEqual({ allocated: 0, sold: [], passes: [] });
    expect((await checkout.start(winner, f.selection)).checkout.status).toBe("CANCELLED");
    await checkout.start(winner, { ...f.selection, requestId: randomUUID() });
    expect((await f.ledger()).allocated).toBe(1);
  });

  it("requires the actual lottery winner and consumes its original allocation only once", async () => {
    const f = await event("LOTTERY");
    const path = "/api/events/" + f.eventId;
    const entry = await api.services.ticketing.enterLottery({
      identityId: buyer, eventId: f.eventId, tierId: f.tierId, requestedQuantity: 1
    });
    await expect(checkout.start(buyer, f.selection)).rejects.toThrow();
    expect((await request(path + "/lottery/draw", admin, { publicBeacon: randomUUID() })).status).toBe(200);
    const selection = { ...f.selection, lotteryEntryId: entry.id };
    await expect(checkout.start(other, selection)).rejects.toThrow();
    expect((await request("/api/lottery/" + entry.id + "/claim", buyer, {})).status).toBe(409);
    const first = await checkout.start(buyer, selection);
    await checkout.cancel(first.checkout.id, buyer);
    expect((await f.ledger()).allocated).toBe(1);
    const { checkout: { id } } = await checkout.start(buyer, { ...selection, requestId: randomUUID() });
    states.set(id, { id: states.get(id)!.id, status: "PAID", paymentIntentId: ref("pi_") });
    await Promise.all([checkout.sync(id), checkout.sync(id)]);
    expect((await f.ledger()).passes).toHaveLength(1);
    expect((await f.ledger()).allocated).toBe(1);
    const [win] = await handle.db.select().from(lotteryEntries).where(eq(lotteryEntries.id, entry.id));
    expect(win?.status).toBe("CLAIMED");
  });
});

describe("Durable settlement", () => {
  it("recovers a lost create response after a restart with the same key, amount and expiry", async () => {
    const f = await event();
    const attempts: HostedInput[] = [];
    const lost = new CheckoutService(handle.db, {
      ...provider, async create(input) {
        attempts.push(input);
        await provider.create(input);
        throw new PaymentUnconfirmed();
      }
    });
    await expect(lost.start(buyer, f.selection)).rejects.toThrow();
    const row = (await checkout.list(buyer)).find(r => r.eventId === f.eventId)!;
    expect(row.status).toBe("CREATING");
    const again = new CheckoutService(handle.db, {
      ...provider, async create(input) {
        attempts.push(input);
        return provider.create(input);
      }
    });
    await markDue(row.id);
    await again.recoverDue();
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toEqual(attempts[1]);
    expect((await read(row.id)).sessionId).toBe(states.get(row.id)!.id);
    expect((await f.ledger()).allocated).toBe(1);
  });

  it("expires a verified unpaid session and lets the worker retry ambiguous cancellation", async () => {
    const f = await opened();
    const offline = new CheckoutService(handle.db, {
      ...provider, async expire() { throw new PaymentUnconfirmed(); }
    });
    await expect(offline.cancel(f.id, buyer)).rejects.toThrow();
    expect((await f.ledger()).allocated).toBe(1);
    await markDue(f.id);
    await checkout.recoverDue();
    expect((await read(f.id)).status).toBe("CANCELLED");
    expect((await f.ledger()).allocated).toBe(0);
    const next = await checkout.start(other, { ...f.selection, requestId: randomUUID() });
    states.set(next.checkout.id, { id: states.get(next.checkout.id)!.id, status: "EXPIRED" });
    await Promise.all([checkout.sync(next.checkout.id), checkout.sync(next.checkout.id)]);
    expect((await f.ledger()).allocated).toBe(0);
    expect((await read(next.checkout.id)).status).toBe("EXPIRED");
  });

  it("never trusts unsigned, live, mismatched or replayed payment claims", async () => {
    const f = await opened();
    const incoming = ref("evt_");
    expect((await send(finished, f.complete(), incoming, false, randomUUID())).status).toBe(400);
    expect((await send(finished, f.complete(), incoming, true)).status).toBe(400);
    expect((await send(finished, { ...f.complete(), id: ref("cs_test_") }, incoming)).status).toBe(503);
    expect((await send(finished, { ...f.complete(), payment_status: "paid" })).ok).toBe(true);
    expect((await f.ledger()).passes).toHaveLength(0);
    states.set(f.id, { id: f.paid.id, status: "PENDING" });
    expect((await checkout.sync(f.id)).checkout.status).toBe("PROCESSING");
    expect((await f.ledger()).passes).toHaveLength(0);
    states.set(f.id, f.paid);
    const deliveries = await Promise.all([send(finished, f.complete(), incoming), send(finished, f.complete(), incoming),
      send("checkout.session.async_payment_succeeded", f.complete()), checkout.sync(f.id)]);
    for (const response of deliveries) if (response instanceof Response) expect(response.ok).toBe(true);
    const ledger = await f.ledger();
    expect(ledger.sold).toHaveLength(1);
    expect(ledger.sold[0]).toMatchObject({ identityId: buyer, totalChargedCents: 1250, paymentProvider: "stripe" });
    expect(ledger.passes).toHaveLength(1);
    expect(ledger.allocated).toBe(1);
    expect(await handle.db.select().from(paymentSignals).where(eq(paymentSignals.id, incoming))).toHaveLength(1);
    expect((await send(finished, f.complete(), incoming)).ok).toBe(true);
  });

  it("rolls back a failed ticket insert and reprocesses the same notification exactly once", async () => {
    const f = await opened();
    states.set(f.id, f.paid);
    const eventId = ref("evt_");
    // Only the private test database is used. Other suites run serially in PostgreSQL.
    await handle.db.execute(sql`ALTER TABLE tickets ADD CONSTRAINT test_checkout_block CHECK (false) NOT VALID`);
    try {
      expect((await send(finished, f.complete(), eventId)).status).toBe(503);
      expect(await f.ledger()).toEqual({ allocated: 1, sold: [], passes: [] });
      expect((await read(f.id)).status).toBe("OPEN");
      expect(await handle.db.select().from(paymentSignals).where(eq(paymentSignals.id, eventId))).toHaveLength(0);
    } finally {
      await handle.db.execute(sql`ALTER TABLE tickets DROP CONSTRAINT test_checkout_block`);
    }
    expect((await send(finished, f.complete(), eventId)).ok).toBe(true);
    expect((await f.ledger()).passes).toHaveLength(1);
  });

  it("does not allow a second checkout to reuse the same provider payment", async () => {
    const a = await opened(), b = await opened();
    await a.pay();
    states.set(b.id, { ...b.paid, paymentIntentId: a.paid.paymentIntentId });
    expect((await send(finished, b.complete())).status).toBe(503);
    expect(await b.ledger()).toEqual({ allocated: 1, sold: [], passes: [] });
    expect((await a.ledger()).passes).toHaveLength(1);
  });

  it("routes late money to full refund review without an order or a second seat", async () => {
    const f = await opened();
    await handle.db.update(checkouts).set({ expiresAt: new Date(0) }).where(eq(checkouts.id, f.id));
    expect((await f.pay()).checkout.status).toBe("REVIEW");
    expect(await f.ledger()).toEqual({ allocated: 0, sold: [], passes: [] });
    await checkout.start(other, { ...f.selection, requestId: randomUUID() });
    expect((await checkout.refund(f.id, admin)).checkout.status).toBe("REFUNDED");
    expect((await f.ledger()).allocated).toBe(1);
    expect((await checkout.sync(f.id)).checkout.status).toBe("REFUNDED");
  });

  it("a cancellation racing a confirmed payment cannot reclaim a sold seat", async () => {
    const f = await opened();
    states.set(f.id, f.paid);
    await Promise.allSettled([checkout.cancel(f.id, buyer), checkout.sync(f.id)]);
    expect((await read(f.id)).status).toBe("PAID");
    expect((await f.ledger()).passes).toHaveLength(1);
    expect((await f.ledger()).allocated).toBe(1);
  });
});

describe("Refunds, admission and dispute recovery", () => {
  it("freezes first, reconciles a lost refund response after restart, and never issues twice", async () => {
    const f = await opened();
    await f.pay();
    const keys: string[] = [];
    const interrupted = new CheckoutService(handle.db, {
      ...provider, async refund(input, intent, key) {
        keys.push(key);
        await provider.refund(input, intent, key);
        throw new PaymentUnconfirmed();
      }
    });
    await expect(interrupted.refund(f.id, admin)).rejects.toThrow();
    expect((await f.ledger()).passes[0]!.status).toBe("FROZEN");
    await markDue(f.id);
    await checkout.recoverDue();
    const retry = await checkout.refund(f.id, admin);
    expect(retry.checkout).toMatchObject({ status: "REFUNDED", refundedCents: 1250 });
    expect(keys).toEqual(["refund:" + f.id]);
    expect((await f.ledger()).passes[0]!.status).toBe("REVOKED");
    expect((await f.ledger()).sold[0]!.status).toBe("REFUNDED");
    states.set(f.id, f.paid);
    await send(finished, f.complete());
    expect((await f.ledger()).passes[0]!.status).toBe("REVOKED");
  });

  it("does not refund an admitted ticket or lose the original receipt", async () => {
    const f = await opened();
    await f.pay();
    const ticketId = (await f.ledger()).passes[0]!.id;
    const { token } = await api.services.gate.issueLiveFairPass({ ticketId, ownerIdentityId: buyer });
    expect((await api.services.gate.checkInAtGate({ token, gateId: "A", eventId: f.eventId })).admitted).toBe(true);
    await expect(checkout.refund(f.id, admin)).rejects.toThrow(CheckoutConflict);
    expect((await checkout.list()).find(c => c.id === f.id)).toMatchObject({ canRefund: false });
    await send("charge.dispute.created", f.dispute);
    await send("charge.dispute.closed", { ...f.dispute, status: "won" });
    expect((await f.ledger()).passes[0]!.status).toBe("CHECKED_IN");
  });

  it.each(["won", "lost"])("freezes the original pass until a signed %s closure, ignoring a delayed open", async outcome => {
    const f = await opened();
    await f.pay();
    const ticketId = (await f.ledger()).passes[0]!.id;
    const { token } = await api.services.gate.issueLiveFairPass({ ticketId, ownerIdentityId: buyer });
    const scan = () => api.services.gate.checkInAtGate({ token, eventId: f.eventId, gateId: "A" });
    const key = ref("evt_");
    expect((await send("charge.dispute.created", f.dispute, key)).ok).toBe(true);
    await send("charge.dispute.created", f.dispute, key);
    expect((await read(f.id)).status).toBe("DISPUTED");
    expect((await f.ledger()).passes[0]!).toMatchObject({ status: "FROZEN", credentialVersion: 2 });
    expect((await scan()).admitted).toBe(false);
    await expect(checkout.refund(f.id, admin)).rejects.toThrow();
    states.set(f.id, { ...f.paid, disputed: true });
    const close = { ...f.dispute, status: outcome };
    expect((await send("charge.dispute.closed", close, ref("evt_"), false, randomUUID())).status).toBe(400);
    expect((await read(f.id)).status).toBe("DISPUTED");
    expect((await send("charge.dispute.closed", close)).ok).toBe(true);
    await send("charge.dispute.created", f.dispute);
    expect((await read(f.id)).status).toBe(outcome === "won" ? "PAID" : "LOST");
    expect((await f.ledger()).passes[0]!).toMatchObject({
      status: outcome === "won" ? "ACTIVE" : "REVOKED", credentialVersion: 3
    });
    expect((await scan()).admitted).toBe(false);
  });

  it("handles signed disputes before the payment callback and closure before opening", async () => {
    const f = await opened();
    expect((await send("charge.dispute.created", f.dispute)).ok).toBe(true);
    expect((await f.pay()).checkout.status).toBe("DISPUTED");
    expect(await f.ledger()).toEqual({ allocated: 0, sold: [], passes: [] });
    await send("charge.dispute.closed", { ...f.dispute, status: "lost" });
    expect((await read(f.id)).status).toBe("LOST");
    const g = await opened();
    await send("charge.dispute.closed", { ...g.dispute, status: "won" });
    await send("charge.dispute.created", g.dispute);
    expect((await g.pay()).checkout.status).toBe("PAID");
  });

  it.each(["dispute", "refund"])("keeps a %s freeze when an older clean session read resolves late", async kind => {
    const f = await opened();
    await f.pay();
    let started!: () => void, resume!: () => void;
    const active = new Promise<void>(resolve => { started = resolve; });
    const unblock = new Promise<void>(resolve => { resume = resolve; });
    const stale = new CheckoutService(handle.db, {
      ...provider, async retrieve() { started(); await unblock; return f.paid; }
    }).sync(f.id);
    await active;
    states.set(f.id, { ...f.paid, refundPending: kind === "refund", disputed: kind === "dispute" });
    await checkout.sync(f.id);
    resume();
    expect((await stale).checkout.status).toBe(kind === "refund" ? "REFUND_PENDING" : "DISPUTED");
    expect((await f.ledger()).passes[0]!.status).toBe("FROZEN");
  });

  it("freezes on an external refund event, only reports confirmed amounts, and flags partial refunds", async () => {
    const f = await opened();
    await f.pay();
    const refund = { id: ref("re_"), payment_intent: f.paid.paymentIntentId, status: "succeeded" };
    await send("refund.updated", refund);
    expect(await read(f.id)).toMatchObject({ status: "REFUND_PENDING", refundedCents: 0 });
    states.set(f.id, { ...f.paid, refundedCents: 300 });
    await send("refund.updated", refund);
    expect(await read(f.id)).toMatchObject({ status: "REVIEW", refundedCents: 300 });
    await expect(checkout.refund(f.id, admin)).rejects.toThrow();
    states.set(f.id, { ...f.paid, refundedCents: 1250 });
    await send("charge.refunded", { ...refund, id: ref("ch_") });
    expect(await read(f.id)).toMatchObject({ status: "REFUNDED", refundedCents: 1250 });
    expect((await f.ledger()).passes[0]!.status).toBe("REVOKED");
  });

  it("leaves a failed refund in review and never repeats an old operation outside the key lifetime", async () => {
    const f = await opened();
    await f.pay();
    const refund = vi.fn(async () => "PENDING" as const);
    const slow = new CheckoutService(handle.db, { ...provider, refund });
    await slow.refund(f.id, admin);
    await handle.db.update(checkouts).set({ refundRequestedAt: new Date(0) }).where(eq(checkouts.id, f.id));
    await slow.sync(f.id);
    expect((await read(f.id)).status).toBe("REVIEW");
    await expect(slow.refund(f.id, admin)).rejects.toThrow();
    expect(refund).toHaveBeenCalledOnce();
    expect((await f.ledger()).passes[0]!.status).toBe("FROZEN");
  });
});

it("reopens a persistent database after payment and recovers one order across two workers", async () => {
  const pgliteDataDir = await mkdtemp(join(tmpdir(), "checkout-restart-"));
  let local: DatabaseHandle | undefined;
  try {
    local = await createDatabase({ pgliteDataDir });
    const setup = createApp({ ...options(), db: local.db, hostedProvider: provider });
    for (const id of [admin, buyer]) {
      await local.db.insert(identities).values({
        id, email: id + "@example.invalid", displayName: "Fixture", phoneHash: randomUUID(),
        identityDedupHash: randomUUID(), verificationLevel: "EMAIL_ONLY", role: id === admin ? "ORGANIZER_ADMIN" : "FAN"
      });
    }
    const f = await setup.services.ticketing.createGuidedDraft({
      ...draft(), actorId: admin, startsAt: new Date(Date.now() + 86400_000), allocationMode: "DIRECT"
    });
    await setup.services.ticketing.publishGuidedEvent(f.id, admin, true);
    const result = await setup.services.checkout.start(buyer, {
      eventId: f.id, tierId: f.tiers[0]!.id, requestId: randomUUID()
    });
    const id = result.checkout.id;
    await local.db.update(checkouts).set({ nextCheckAt: new Date(0) }).where(eq(checkouts.id, id));
    await local.close();
    local = undefined;
    states.set(id, { id: states.get(id)!.id, status: "PAID", paymentIntentId: ref("pi_") });
    local = await createDatabase({ pgliteDataDir });
    const recovered = new CheckoutService(local.db, provider);
    await Promise.all([recovered.recoverDue(), new CheckoutService(local.db, provider).recoverDue()]);
    expect((await recovered.list(buyer))[0]!.status).toBe("PAID");
    expect(await local.db.select().from(orders)).toHaveLength(1);
    expect(await local.db.select().from(tickets)).toHaveLength(1);
  } finally {
    await local?.close();
    await rm(pgliteDataDir, { recursive: true, force: true });
  }
}, 30_000);

it("accepts either valid rotation signature, rejects stale or oversized deliveries", async () => {
  const body = JSON.stringify({ id: ref("evt_"), type: "checkout.session.expired", livemode: false,
    data: { object: { id: ref("cs_test_") } } });
  const sign = (signature: string, payload = body) => api.app.request("/webhooks/stripe", {
    method: "POST", headers: { "stripe-signature": signature }, body: payload
  });
  const signature = signStripeWebhookPayload(body, secret);
  expect((await sign(signature + ",v1=" + "0".repeat(64))).ok).toBe(true);
  expect((await sign(signature + ",t=0")).status).toBe(400);
  expect((await sign(signStripeWebhookPayload(body, secret, Math.floor(Date.now() / 1000) - 400))).status).toBe(400);
  expect((await sign(signature, "x".repeat(524289))).status).toBe(413);
});

it("coalesces concurrent refund submissions and preserves the freeze through a separate dispute", async () => {
  const f = await opened();
  await f.pay();
  const refund = vi.fn(async () => "PENDING" as const);
  const service = new CheckoutService(handle.db, { ...provider, refund });
  await Promise.all([service.refund(f.id, admin), service.refund(f.id, admin)]);
  expect(refund).toHaveBeenCalledOnce();
  expect((await read(f.id)).status).toBe("REFUND_PENDING");
  const g = await opened();
  await g.pay();
  states.set(g.id, { ...g.paid, refundPending: true });
  await checkout.sync(g.id);
  await send("charge.dispute.created", g.dispute);
  states.set(g.id, g.paid);
  await send("charge.dispute.closed", { ...g.dispute, status: "won" });
  expect((await read(g.id)).status).toBe("REFUND_PENDING");
  expect((await g.ledger()).passes[0]!.status).toBe("FROZEN");
});
