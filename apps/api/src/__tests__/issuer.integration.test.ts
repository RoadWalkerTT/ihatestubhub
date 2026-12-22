import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { PretixBridgeHandler } from "../../../../packages/bridge-pretix/src/index.js";
import { WebhookExternalIssuerAdapter } from "../adapters/external-issuer.js";
import { DefaultIdentityAdapter } from "../adapters/identity.js";
import { MockPaymentAdapter } from "../adapters/payment.js";
import { createApp } from "../app.js";
import { createDatabase } from "../db/client.js";
import { gateCheckins, orders, ticketAuditEvents, tickets } from "../db/schema.js";
import { provisionOperator } from "../services/staff.service.js";

const endpoint = "https://bridge.example.invalid/exchange";

it("sends only to the configured destination and requires an explicit confirmation", async () => {
  const send = vi.fn(async () => new Response(null, { status: 202 }));
  const issuer = new WebhookExternalIssuerAdapter(randomUUID(), endpoint, send);
  const data = { eventId: "evt_test", revokedTicketId: "tkt_old", reason: "EXCHANGE_SOLD" as const };
  for (const webhookUrl of [endpoint + "/other", "http://example.invalid/", endpoint + "?code=1"]) {
    await expect(issuer.notifyTicketRevoked({ ...data, webhookUrl })).rejects.toThrow(/approved/);
  }
  expect(send).not.toHaveBeenCalled();
  await expect(issuer.notifyTicketRevoked({ ...data, webhookUrl: endpoint })).rejects.toThrow(/confirm/);
  expect(send).toHaveBeenCalledTimes(1);
  expect(issuer.dispatchedEvents).toHaveLength(0);
});

it("holds an external replacement through lost acknowledgements and restart, then admits exactly once", async () => {
  const directory = await mkdtemp(join(tmpdir(), "issuer-trial-"));
  const options = { pgliteDataDir: directory, companyId: "test-venue" };
  let store = await createDatabase(options);
  try {
    const signing = randomUUID(), token = randomUUID(), pepper = randomUUID();
    const original = randomUUID();
    const position = {
      id: 8, order: "TEST", item: 12, secret: original, canceled: false,
      variation: null, addon_to: null, seat: null, blocked: null, subevent: null, checkins: []
    };
    const mutationKeys = new Map<string, string>();
    let rotations = 0, vouchers = 0, eventId = "", ticketId = "", code = "";
    const provider: typeof fetch = async (url, init) => {
      const headers = new Headers(init?.headers);
      if (headers.get("authorization") !== "Token " + token) throw new Error("Wrong account.");
      const base = "https://pretix.example.invalid/api/v1/organizers/pilot/events/exchange";
      if (init?.method === "GET" && url === base + "/orderpositions/8/") return Response.json(position);
      const key = headers.get("x-idempotency-key");
      if (!key || init?.method !== "POST") throw new Error("Missing operation key.");
      const replay = mutationKeys.get(key);
      if (replay) return new Response(replay, { status: 201 });
      if (url === base + "/orderpositions/8/regenerate_secrets/") {
        rotations++;
        position.secret = randomUUID();
        return Response.json(position);
      }
      if (url !== base + "/vouchers/" || position.secret === original) throw new Error("Invalid sequence.");
      const body = JSON.parse(String(init.body));
      if (body.item !== position.item || body.max_usages !== 1 || body.value !== "0.00")
        throw new Error("Invalid replacement.");
      vouchers++;
      mutationKeys.set(key, JSON.stringify({ id: 47, ...body }));
      throw new Error("The provider committed the voucher but the response was lost.");
    };
    let requests = 0;
    const bridge: typeof fetch = async (url, init) => {
      if (url !== endpoint) throw new Error();
      requests++;
      // Fail the first revocation. The sender must not proceed to reissue.
      if (requests === 1) return new Response(null, { status: 503 });
      const receiver = new PretixBridgeHandler({
        eventId, pretixBaseUrl: "https://pretix.example.invalid", organizerSlug: "pilot", eventSlug: "exchange",
        apiToken: token, webhookSecret: signing, fetchImpl: provider,
        resolvePretixPosition: async (id, event) => {
          if (ticketId !== id || event !== eventId) throw new Error("Unknown mapping.");
          return { orderCode: position.order, positionId: position.id, itemId: position.item,
            originalSecretDigest: createHash("sha256").update(original).digest("hex") };
        }
      });
      return receiver.handleRequest(new Request(url, init));
    };
    const paymentAdapter = new MockPaymentAdapter();
    const setup = (destination = endpoint) => createApp({
      db: store.db, paymentAdapter, identityAdapter: new DefaultIdentityAdapter(pepper),
      externalIssuerAdapter: new WebhookExternalIssuerAdapter(signing, destination, bridge),
      verification: { providers: {}, pepper },
      deliverCode: async (_email, value) => { code = value; }
    });
    let current = setup();
    const call = async (path: string, session?: string, data?: object, status = 200) => {
      const result = await current.app.request("/companies/test-venue/api/" + path, {
        method: data ? "POST" : "GET",
        headers: { "content-type": "application/json", ...(session && { authorization: "Bearer " + session }) },
        body: data && JSON.stringify(data)
      });
      expect(result.status, path).toBe(status);
      if (path.startsWith("organizer/issuer") && status === 200) {
        expect(result.headers.get("cache-control")).toBe("private, no-store");
      }
      return result.json();
    };
    const fan = async () => {
      const email = randomUUID() + "@example.invalid";
      const { challengeId } = await call("auth/fan/request", undefined, { email }, 201);
      return (await call("auth/otp/verify", undefined, { challengeId, code })).sessionToken;
    };
    const operator = await provisionOperator(store.db, randomUUID() + "@example.invalid", "ORGANIZER_ADMIN");
    const admin = (await current.services.auth.mintSession(operator.id)).sessionToken;
    const seller = await fan(), buyer = await fan();
    const event = {
      slug: "external", name: "Issuer test", venueName: "Hall", city: "Test",
      startsAt: new Date(Date.now() + 7200000).toISOString(),
      policyConfig: { identityVerificationLevel: "EMAIL_ONLY", credentialRevealHoursBeforeStart: 4 },
      tiers: [{ name: "General", faceValueCents: 100, totalCapacity: 1 }],
      externalIssuerWebhookUrl: endpoint
    };
    await call("events", admin, { ...event, externalIssuerWebhookUrl: "http://example.invalid" }, 400);
    await call("events", admin, { ...event, externalIssuerWebhookUrl: endpoint + "/other" }, 400);
    expect(requests).toBe(0);
    const created = await call("events", admin, event, 201);
    eventId = created.event.id;
    const tierId = created.tiers[0].id;
    const path = "events/" + eventId;
    const { entry } = await call(path + "/lottery/entries", seller, { tierId, requestedQuantity: 1 }, 201);
    await call(path + "/lottery/draw", admin, { publicBeacon: randomUUID() });
    ticketId = (await call("lottery/" + entry.id + "/claim", seller, {}, 201)).tickets[0].id;
    const passPath = (id: string) => "tickets/" + id + "/fairpass";
    const oldPass = await call(passPath(ticketId), seller, {});
    const scan = (token: string, status: number) => call(path + "/gate/checkin", admin, { token }, status);
    await call(path + "/waitlist", buyer, { tierId, autoBuy: true }, 201);
    current = setup(endpoint + "/other");
    await call("exchange/listings", seller, { ticketId }, 400);
    expect(paymentAdapter.charges.size).toBe(1);
    expect(requests).toBe(0);
    current = setup();
    const { matchOutcome } = await call("exchange/listings", seller, { ticketId }, 201);
    expect(matchOutcome.issuerSync).toBe("PENDING");
    const replacement = matchOutcome.newTicketId;
    expect(requests).toBe(1);
    expect((await scan(oldPass.token, 409)).reasonCode).toBe("TICKET_REVOKED");
    await call(passPath(replacement), buyer, {}, 400);
    const bundle = await call(path + "/gate/bundle", admin);
    expect(bundle.revocationList.revokedTicketIds.sort()).toEqual([ticketId, replacement].sort());

    const queue = "organizer/issuer", retry = queue + "/" + replacement + "/retry";
    await call(queue, buyer, undefined, 403);
    await call(retry, seller, {}, 403);
    expect((await call(queue, admin)).pending).toEqual([{
      ticketId: replacement, eventId, createdAt: expect.any(String), retryBefore: expect.any(String)
    }]);
    await call(retry, admin, {}, 409);
    expect([rotations, vouchers]).toEqual([1, 1]);
    expect(position.secret !== original).toBe(true);
    await call(passPath(replacement), buyer, {}, 400);
    await store.close();
    store = await createDatabase(options);
    current = setup();
    const ledger = store.db;
    const [reserved] = await ledger.select().from(tickets).where(eq(tickets.id, replacement));
    await ledger.update(tickets).set({ createdAt: new Date(Date.now() - 24 * 3600000) })
      .where(eq(tickets.id, replacement));
    const before = requests;
    await call(retry, admin, {}, 409);
    expect(requests).toBe(before);
    await ledger.update(tickets).set({ createdAt: reserved!.createdAt }).where(eq(tickets.id, replacement));
    expect(await call(retry, admin, {})).toEqual({ issuerSync: "CONFIRMED" });
    expect(await call(queue, admin)).toEqual({ pending: [] });
    const sent = requests;
    await call(retry, admin, {}, 409);
    expect(requests).toBe(sent);
    expect([rotations, vouchers]).toEqual([1, 1]);
    expect(paymentAdapter.charges.size).toBe(2);
    expect(paymentAdapter.refunds).toHaveLength(1);
    expect(await ledger.select().from(orders)).toHaveLength(2);
    expect(await ledger.select().from(tickets)).toHaveLength(2);
    const confirmed = await ledger.select().from(ticketAuditEvents)
      .where(eq(ticketAuditEvents.action, "ISSUER_EXCHANGE_CONFIRMED"));
    expect(confirmed).toMatchObject([{ actorIdentityId: operator.id, ticketId: replacement }]);
    await call(passPath(ticketId), seller, {}, 400);
    await call(passPath(replacement), seller, {}, 400);
    const pass = await call(passPath(replacement), buyer, {});
    expect((await scan(oldPass.token, 409)).reasonCode).toBe("TICKET_REVOKED");
    expect((await scan(pass.token, 200)).receipt.signatureHex).toHaveLength(128);
    expect((await scan(pass.token, 409)).reasonCode).toBe("DUPLICATE_SCAN");
    expect(await ledger.select().from(gateCheckins)).toHaveLength(1);
  } finally {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 30000);
