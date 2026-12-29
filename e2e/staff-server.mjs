// Test-only process. The inbox lives on the parent's private IPC channel.
// No HTTP route can read it, even on loopback.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { getRequestListener } from "@hono/node-server";
import { POLICY_PRESETS } from "@ihatestubhub/core";
import next from "next";
import { DefaultIdentityAdapter } from "../apps/api/dist/adapters/identity.js";
import { MockPaymentAdapter } from "../apps/api/dist/adapters/payment.js";
import { createApp } from "../apps/api/dist/app.js";
import { createDatabase } from "../apps/api/dist/db/client.js";
import { provisionFirstOrganizer } from "../apps/api/dist/services/staff.service.js";

if (!process.send) throw new Error("The staff fixture requires a test runner.");
process.once("disconnect", () => process.exit(0));

const hostname = "127.0.0.1";
async function listen(handler) {
  const server = createServer(handler).listen(0, hostname);
  await once(server, "listening");
  return `http://${hostname}:${server.address().port}`;
}

process.env.IDENTITY_PEPPER = randomUUID();
const { db } = await createDatabase();
const { app, services } = createApp({
  db, identityAdapter: new DefaultIdentityAdapter(randomUUID()),
  paymentAdapter: new MockPaymentAdapter({ disabled: true }), webhookSecret: randomUUID(),
  mail: {
    async sendCode({ to, code }) {
      process.send({ type: "code", to, code });
    },
    async sendInvitation({ to, eventName, gateId }) {
      process.send({ type: "invitation", to, eventName, gateId });
    }
  }
});

await provisionFirstOrganizer(db, "organizer@example.invalid");
const eventIds = [];
const fixtures = process.argv.includes("--empty") ? [] : [["first", "Other match"], ["second", "Assigned match"]];
for (const [slug, name] of fixtures) {
  const { event } = await services.ticketing.createEvent({
    slug, name, venueName: "Test ground", city: "Test city",
    startsAt: new Date(Date.now() + (eventIds.length + 1) * 3600_000),
    policyConfig: POLICY_PRESETS.US_TRANSFER_COMPLIANT,
    tiers: [{ name: "East", faceValueCents: 0, totalCapacity: 10 }]
  });
  eventIds.push(event.id);
}

process.env.API_INTERNAL_URL = await listen(getRequestListener(app.fetch));
const web = next({ dev: false, dir: "apps/web", hostname, port: 0 });
await web.prepare();
const origin = await listen(web.getRequestHandler());
process.send({ type: "ready", origin, eventIds });
