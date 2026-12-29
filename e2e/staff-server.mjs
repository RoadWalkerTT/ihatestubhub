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

// The hosted checkout fixture accepts a payment only over the test runner's
// private IPC channel. Navigating to the return page cannot change this state.
function hostedFixture() {
  const sessions = new Map();
  const reference = () => randomUUID().replaceAll("-", "");
  const session = (input, id) => {
    const record = sessions.get(input.id);
    if (!record || (id && id !== record.state.id) ||
        record.amountCents !== input.amountCents || record.currency !== input.currency) {
      throw new Error("Unknown test checkout.");
    }
    return record.state;
  };

  process.on("message", message => {
    if (message.type !== "approve") return;
    const open = [...sessions.values()].filter(row => row.state.status === "OPEN");
    if (open.length === 1) {
      open[0].state = {
        id: open[0].state.id, status: "PAID", paymentIntentId: "pi_" + reference(),
        refundedCents: 0, disputed: false
      };
    }
    process.send({ type: "approval", ok: open.length === 1 });
  });

  return {
    async create(input) {
      if (!sessions.has(input.id)) {
        const id = "cs_test_" + reference();
        sessions.set(input.id, {
          amountCents: input.amountCents, currency: input.currency,
          state: { id, status: "OPEN", url: "https://checkout.stripe.com/c/pay/" + id }
        });
      }
      return session(input);
    },
    async retrieve(input, id) { return session(input, id); },
    async expire(input, id) {
      if (session(input, id).status === "OPEN") sessions.get(input.id).state = { id, status: "EXPIRED" };
      return session(input, id);
    },
    async refund(input, paymentIntentId, key) {
      const state = session(input);
      if (state.status !== "PAID" || paymentIntentId !== state.paymentIntentId || !key) {
        throw new Error("Unexpected test refund.");
      }
      state.refundedCents = input.amountCents;
      return "SUCCEEDED";
    }
  };
}

process.env.IDENTITY_PEPPER = randomUUID();
const { db } = await createDatabase();
const { app, services } = createApp({
  db, identityAdapter: new DefaultIdentityAdapter(randomUUID()),
  paymentAdapter: new MockPaymentAdapter({ disabled: true }), webhookSecret: randomUUID(),
  hostedProvider: process.argv.includes("--hosted") ? hostedFixture() : undefined,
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
