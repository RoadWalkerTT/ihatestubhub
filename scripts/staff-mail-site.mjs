// Disposable, operator-only fixture. Never mount this on an existing company.
// The caller keeps the API on loopback behind an authenticated HTTPS proxy
// and supplies the private relay. No access to a payments provider is needed.
import { randomBytes, randomUUID } from "node:crypto";
import { companyPath } from "@ihatestubhub/core";
import { deliveryFromEnvironment } from "../apps/api/dist/adapters/code-delivery.js";
import { DefaultIdentityAdapter } from "../apps/api/dist/adapters/identity.js";
import { MockPaymentAdapter } from "../apps/api/dist/adapters/payment.js";
import { createApp } from "../apps/api/dist/app.js";
import { createDatabase } from "../apps/api/dist/db/client.js";
import { authChallenges, authSessions, events, gateAssignments, identities } from "../apps/api/dist/db/schema.js";
import { provisionOperator } from "../apps/api/dist/services/staff.service.js";
import { pilotId } from "./company-stack.mjs";
import { staffInboxes } from "./role-mail-trial.mjs";

function check(ok) {
  if (!ok) throw new Error("Unexpected staff rehearsal state.");
}

export async function createStaffMailSite({ origin, roles, addresses, relayUrl, relayToken }) {
  const inbox = staffInboxes(roles, addresses);
  const selected = Object.keys(inbox);
  check(process.env.NODE_ENV === "production" && URL.parse(origin)?.origin === origin &&
    origin.startsWith("https://") && typeof relayToken === "string" && relayToken.length >= 32);
  const deliverCode = deliveryFromEnvironment({ OTP_DELIVERY_URL: relayUrl, OTP_DELIVERY_TOKEN: relayToken });
  check(deliverCode);
  const store = await createDatabase({ companyId: pilotId });
  try {
    const { db } = store;
    const pepper = randomUUID();
    const { app, services } = createApp({
      db, demoSandboxMode: false, deliverCode, webhookSecret: randomUUID(),
      paymentAdapter: new MockPaymentAdapter(), identityAdapter: new DefaultIdentityAdapter(pepper),
      verification: { providers: {}, pepper }
    });
    const owner = await provisionOperator(db, inbox.ORGANIZER_ADMIN, "ORGANIZER_ADMIN");
    const { event } = await services.ticketing.createEvent({
      actorIdentityId: owner.id, slug: "staff-trial", name: "Staff rehearsal", city: "Test City",
      venueName: "Test Hall", startsAt: new Date(Date.now() + 86400000), policyConfig: {},
      tiers: [{ name: "General", faceValueCents: 0, totalCapacity: 1 }]
    });
    const proof = randomBytes(32).toString("hex");
    const eventId = event.id;
    // Only this in-memory app exposes the marker. Pass its expected value to
    // the operator out of band, independently of the hostname being tested.
    app.get(companyPath(pilotId) + "/api/staff-trial", c =>
      c.json({ origin, eventId, proof, email: true, stripe: false }, 200, { "cache-control": "no-store" }));

    async function verify() {
      const [users, challenges, sessions, gates, listings] = await db.transaction(async tx => {
        const rows = [];
        for (const table of [identities, authChallenges, authSessions, gateAssignments, events])
          rows.push(await tx.select().from(table));
        return rows;
      });
      const count = selected.length;
      check(listings.length === 1 && listings[0].id === eventId &&
        users.length === count && sessions.length === count && challenges.length === count);
      for (const role of selected) {
        const user = users.find(row => row.role === role && row.email === inbox[role]);
        check(user && challenges.some(c => c.identityId === user.id && c.kind === "OTP" && c.consumedAt) &&
          sessions.some(s => s.identityId === user.id && s.revokedAt));
      }
      check(gates.length === Number(selected.includes("GATE_STAFF")));
      if (gates.length) {
        const gate = gates[0];
        check(gate.invitedBy === owner.id && gate.staffId === users.find(row => row.role === "GATE_STAFF").id &&
          gate.eventId === eventId && gate.gateId === "PILOT" && gate.acceptedAt && !gate.revokedAt);
      }
      return { roles: count, consumed: challenges.length, revoked: sessions.length, acceptedGates: gates.length };
    }
    return { fetch: app.fetch, proof, eventId, verify, close: store.close };
  } catch {
    await store.close();
    throw new Error("Unable to initialize the isolated staff rehearsal.");
  }
}
