import { POLICY_PRESETS } from "@ihatestubhub/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DefaultIdentityAdapter } from "../adapters/identity.js";
import { MockPaymentAdapter } from "../adapters/payment.js";
import { createApp } from "../app.js";
import { createDatabase, type DatabaseHandle } from "../db/client.js";

async function setup(db: DatabaseHandle["db"]) {
  const deps = {
    db,
    paymentAdapter: new MockPaymentAdapter(),
    identityAdapter: new DefaultIdentityAdapter("listing-test")
  };
  // Identical data in both apps. Disposable storage alone must never enable demo routes.
  const { app, services: { ticketing, exchange, auth } } = createApp(deps);
  const { app: demo } = createApp({ ...deps, demoSandboxMode: true });
  const register = (n: number, role: "FAN" | "GATE_STAFF" | "ORGANIZER_ADMIN" = "FAN") =>
    ticketing.registerIdentity({
      role, displayName: "Test " + n, email: "test" + n + "@example.invalid", phoneNumber: "+1212555010" + n
    });
  const owner = await register(1);
  const recipient = await register(2);
  const other = await register(3);
  const staff = await register(4, "GATE_STAFF");
  const admin = await register(5, "ORGANIZER_ADMIN");
  const session = async (id: string) => ({
    authorization: "Bearer " + (await auth.mintSession(id)).sessionToken
  });
  const headers = {
    anonymous: {}, owner: await session(owner.id), recipient: await session(recipient.id),
    other: await session(other.id), staff: await session(staff.id), admin: await session(admin.id)
  };

  const { event, tiers } = await ticketing.createEvent({
    slug: "listing-test", name: "Test event", city: "Test", venueName: "Test", allocation: "LOTTERY",
    startsAt: new Date(Date.now() + 72 * 3600_000), policyConfig: POLICY_PRESETS.US_TRANSFER_COMPLIANT,
    tiers: [{ name: "Floor", faceValueCents: 1000, totalCapacity: 5 }]
  });
  const tier = { eventId: event.id, tierId: tiers[0]!.id, identityId: owner.id };
  const entry = await ticketing.enterLottery({ ...tier, requestedQuantity: 1 });
  const { tickets } = await ticketing.issuePrimaryOrder({ ...tier, quantity: 1 });
  const ticket = tickets[0]!;
  const transfer = await exchange.initiateControlledTransfer({
    ticketId: ticket.id, fromIdentityId: owner.id, toEmail: recipient.email
  });
  await exchange.joinWaitlist({ ...tier, identityId: other.id });
  const byEvent = "eventId=" + event.id;
  const byOwner = "ownerIdentityId=" + owner.id;
  const demoTickets = { tickets: [{ id: ticket.id, ownerIdentityId: owner.id }] };
  const listings = [
    { path: "/api/tickets", expected: demoTickets },
    { path: "/api/tickets?" + byEvent, expected: demoTickets },
    { path: "/api/tickets?" + byOwner, expected: demoTickets },
    { path: "/api/tickets?" + byEvent + "&" + byOwner, expected: demoTickets },
    { path: "/api/events/" + event.id + "/lottery", expected: { entries: [{ id: entry.id }] } },
    { path: "/api/events/" + event.id + "/transfers", expected: { transfers: [{ id: transfer.id }] } }
  ];
  return { app, demo, headers, listings, owner, recipient, other, ticket, entry, transfer };
}

let handle: DatabaseHandle;
let fixture: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => {
  handle = await createDatabase({ sandbox: true });
  fixture = await setup(handle.db);
});
afterAll(async () => { await handle?.close(); });

describe("Ticket, lottery and transfer listing privacy", () => {
  it.each(["anonymous", "owner", "recipient", "other", "staff", "admin"] as const)(
    "hides every legacy listing outside demo mode for %s", async (actor) => {
      const { app, listings, headers, ticket, entry, transfer, owner, recipient } = fixture;
      for (const { path } of listings) {
        const response = await app.request(path, { headers: headers[actor] });
        expect(response.status, path).toBe(404);
        const body = await response.text();
        for (const value of [ticket.id, entry.id, transfer.id, owner.id, recipient.email]) {
          expect(body, path).not.toContain(value);
        }
      }
    }
  );

  it("keeps the populated listings available in the explicit demo sandbox", async () => {
    for (const { path, expected } of fixture.listings) {
      const response = await fixture.demo.request(path);
      expect(response.status, path).toBe(200);
      expect(await response.json(), path).toMatchObject(expected);
    }
  });

  it("returns only counts for a public exchange and limits telemetry to administrators", async () => {
    const { app, demo, headers, ticket, other } = fixture;
    const path = "/api/events/" + ticket.eventId;
    const pool = await app.request(path + "/exchange");
    expect(pool.status).toBe(200);
    expect(await pool.json()).toEqual({ openListings: 0, waitingEntries: 1 });
    expect(await (await demo.request(path + "/exchange")).json()).toMatchObject({
      waitlist: [{ identityId: other.id }]
    });
    const telemetry = (actor: keyof typeof headers) =>
      app.request(path + "/telemetry", { headers: headers[actor] });
    expect((await telemetry("anonymous")).status).toBe(401);
    expect((await telemetry("owner")).status).toBe(403);
    expect((await telemetry("staff")).status).toBe(403);
    expect((await telemetry("admin")).status).toBe(200);
  });

  it("serves only the signed-in fan's wallet even with another fan's filters", async () => {
    const { app, headers, ticket, entry, transfer, owner, recipient } = fixture;
    expect((await app.request("/api/wallet")).status).toBe(401);
    const wallet = async (actor: "owner" | "recipient" | "other", query = "") => {
      const response = await app.request("/api/wallet" + query, { headers: headers[actor] });
      expect(response.status).toBe(200);
      return response.json();
    };
    expect(await wallet("owner")).toMatchObject({
      tickets: [{ id: ticket.id }], entries: [{ id: entry.id }], transfers: []
    });
    const incoming = await wallet("recipient");
    expect(incoming).toMatchObject({ tickets: [], entries: [] });
    expect(incoming).toHaveProperty("transfers", [{
      id: transfer.id, eventId: ticket.eventId, seatLabel: ticket.seatLabel, expiresAt: transfer.expiresAt.toISOString()
    }]);
    const other = await wallet("other", "?ownerIdentityId=" + owner.id + "&identityId=" + recipient.id);
    expect(other).toMatchObject({ tickets: [], entries: [], transfers: [] });
    expect(JSON.stringify(other)).not.toContain(recipient.email);
  });
});
