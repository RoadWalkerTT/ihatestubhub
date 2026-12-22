import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DefaultIdentityAdapter } from "../apps/api/dist/adapters/identity.js";
import { createApp } from "../apps/api/dist/app.js";
import { createDatabase } from "../apps/api/dist/db/client.js";
import { directSales, paymentRechecks } from "../apps/api/dist/db/schema.js";
import { signStripeWebhookPayload } from "../apps/api/dist/services/webhook.service.js";
import { pilotId } from "./company-stack.mjs";
import { makePayments } from "./load/provider.mjs";
import { recoverCheckout } from "./ticket-recovery.mjs";

test("direct checkout expiry survives missing callbacks, a disk restart and signed replays", async (t) => {
  const pgliteDataDir = await mkdtemp(join(tmpdir(), "ticket-recovery-"));
  const { adapter, refunds } = makePayments(pilotId);
  const paymentAdapter = Object.assign(adapter, { stripeLiveMode: false });
  const webhookSecret = randomUUID();
  const pepper = randomUUID();
  const deliveries = [];
  let store, current;
  t.after(async () => {
    await store?.close();
    await rm(pgliteDataDir, { recursive: true, force: true });
  });
  async function start() {
    store = await createDatabase({ companyId: pilotId, pgliteDataDir });
    const { db } = store;
    const identityAdapter = new DefaultIdentityAdapter(pepper);
    current = { db, ...createApp({ db, identityAdapter, paymentAdapter, webhookSecret }) };
    return current;
  }
  const first = await start();
  paymentAdapter.stripeLiveMode = true;
  await assert.rejects(recoverCheckout({ open: () => first }), { code: "ERR_ASSERTION" });
  paymentAdapter.stripeLiveMode = false;
  await recoverCheckout({
    open: () => current,
    stage() {},
    async restart() {
      assert.equal(current, first);
      await store.close();
      store = undefined;
      return start();
    },
    async expire({ sessionId, id }) {
      await paymentAdapter.hostedCheckout.expire(sessionId);
      const object = { id: sessionId, client_reference_id: id, status: "expired" };
      const body = JSON.stringify({
        id: randomUUID(), type: "checkout.session.expired", livemode: false, data: { object }
      });
      // Sign once, before any restart. A delayed callback must use the new app.
      const signature = signStripeWebhookPayload(body, webhookSecret);
      return async () => {
        const response = await current.app.request("/companies/" + pilotId + "/webhooks/stripe", {
          method: "POST",
          headers: { "content-type": "application/json", "stripe-signature": signature },
          body
        });
        assert.equal(response.status, 200);
        deliveries.push({ id, restarted: current !== first });
        return (await response.json()).action;
      };
    }
  });
  const sales = await current.db.select().from(directSales);
  const checks = await current.db.select().from(paymentRechecks);
  assert.equal(sales.length, 2);
  assert.equal(checks.length, 1);
  const missed = checks[0].reference;
  const immediate = sales.find((sale) => sale.id !== missed).id;
  assert.deepEqual(deliveries, [
    { id: immediate, restarted: false }, { id: immediate, restarted: false },
    { id: missed, restarted: true }, { id: missed, restarted: true }
  ]);
  assert.equal(refunds.size, 0);
  await assert.rejects(recoverCheckout({ open: () => current }), { code: "ERR_ASSERTION" });
});
