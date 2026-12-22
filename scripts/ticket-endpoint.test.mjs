import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { withTicketEndpoint } from "./ticket-endpoint.mjs";

const origin = "https://tickets.example.org";
const resolver = { resolve4: async () => ["1.1.1.1"], resolve6: async () => [] };
const prior = { id: "we_previous", status: "disabled", livemode: false };

function sandbox() {
  const stages = [], mutations = [], rows = new Map([[prior.id, prior]]);
  const secret = "whsec_" + randomUUID().replaceAll("-", "");
  const api = {
    async *list() { yield* rows.values(); },
    async create(params, { idempotencyKey }) {
      mutations.push("create");
      const { url, connect, enabled_events, metadata } = params;
      assert.equal(url, origin + "/api-proxy/webhooks/stripe");
      assert.equal(connect, false);
      assert.match(metadata.ticketTrial, /^[0-9a-f-]{36}$/);
      assert.equal(idempotencyKey, "ticket-webhook-" + metadata.ticketTrial);
      assert.deepEqual(enabled_events, [
        "checkout.session.completed", "checkout.session.expired", "checkout.session.async_payment_succeeded",
        "checkout.session.async_payment_failed", "refund.created", "refund.updated", "refund.failed",
        "charge.dispute.created"
      ]);
      const item = {
        id: "we_pilot", object: "webhook_endpoint", url, metadata,
        status: "enabled", livemode: false, application: null, enabled_events
      };
      rows.set(item.id, item);
      return { ...item, secret };
    },
    async retrieve(id) {
      const item = rows.get(id);
      return { ...item, enabled_events: [...item.enabled_events].reverse() };
    },
    async del(id) {
      assert.equal(id, "we_pilot");
      mutations.push("delete");
      return { id, deleted: rows.delete(id) };
    },
    async update(id, body) {
      assert.equal(id, "we_pilot");
      assert.deepEqual(body, { disabled: true });
      mutations.push("disable");
      rows.get(id).status = "disabled";
    }
  };
  const stripe = {
    webhookEndpoints: api,
    paymentMethods: { async retrieve() {
      return { livemode: false, object: "payment_method", type: "card", card: { brand: "visa" }, customer: null };
    } }
  };
  const check = (run, options) => withTicketEndpoint({
    stripe, origin, resolver, stage: name => stages.push(name), ...options
  }, run);
  return { check, rows, stages, mutations, secret, stripe, api };
}

test("a public test endpoint is verified before use and removed without touching prior endpoints", async () => {
  const { check, rows, stages, mutations, secret } = sandbox();
  const result = await check(async info => {
    assert.deepEqual(info, { secret, endpointId: "we_pilot" });
    assert.equal(rows.get(info.endpointId).status, "enabled");
    return "complete";
  });
  assert.equal(result, "complete");
  assert.deepEqual(mutations, ["create", "delete"]);
  assert.deepEqual([...rows.values()], [prior]);
  assert.ok(!stages.join(" ").includes(secret));
});

test("invalid origins, mixed public/private DNS, live mode and other active destinations stop before writes", async () => {
  const { check, mutations, stripe, rows } = sandbox();
  for (const site of ["http://tickets.example.org", origin + "/", origin + "?trial", "https://localhost",
    "https://127.0.0.1", "https://service.internal", "https://fake@tickets.example.org"]) {
    await assert.rejects(check(assert.fail, { origin: site }), /public HTTPS/);
  }
  await assert.rejects(check(assert.fail, {
    resolver: { ...resolver, resolve4: async () => ["1.1.1.1", "10.1.1.1"] }
  }), /public HTTPS/);
  rows.set("we_existing", { status: "enabled", livemode: false });
  await assert.rejects(check(assert.fail), /registration/);
  stripe.paymentMethods.retrieve = async () => ({ livemode: true });
  await assert.rejects(check(assert.fail), /test card/);
  assert.deepEqual(mutations, []);
});

test("endpoint permission failures have a fixed message and keep Stripe errors private", async () => {
  for (const operation of ["list", "create", "retrieve"]) {
    const { api, check, secret, stages, rows } = sandbox();
    api[operation] = () => { throw Object.assign(new Error(secret), { statusCode: 403 }); };
    await assert.rejects(check(assert.fail), /Webhook Endpoints read and write/);
    assert.ok(!stages.join(" ").includes(secret));
    assert.deepEqual([...rows.values()], [prior]);
  }
});

test("a lost response finds only this run's endpoint and never sends a payment", async () => {
  const { api, check, rows, mutations } = sandbox();
  const create = api.create;
  api.create = async (...args) => {
    const item = await create(...args);
    rows.set("we_other", { ...item, id: "we_other", metadata: {} });
    throw new Error();
  };
  await assert.rejects(check(assert.fail), /registration/);
  assert.deepEqual([...rows.keys()], [prior.id, "we_other"]);
  assert.deepEqual(mutations, ["create", "delete"]);
});

test("a matching marker cannot authorize deletion at a different URL", async () => {
  const { api, check, rows, mutations } = sandbox();
  const create = api.create;
  api.create = async (...args) => {
    const item = await create(...args);
    rows.get(item.id).url = origin + "/different";
    throw new Error();
  };
  await assert.rejects(check(assert.fail), /Could not confirm webhook removal/);
  assert.deepEqual(mutations, ["create"]);
});

test("after a lost deletion response Stripe confirms that the endpoint is absent", async () => {
  const { api, check, rows, mutations } = sandbox();
  const del = api.del, retrieve = api.retrieve;
  api.del = async id => {
    await del(id);
    throw new Error();
  };
  api.retrieve = async id => {
    if (!rows.has(id)) throw Object.assign(new Error(), { statusCode: 404, code: "resource_missing" });
    return retrieve(id);
  };
  assert.equal(await check(async () => "complete"), "complete");
  assert.deepEqual(mutations, ["create", "delete"]);
});

test("a missing secret or a changed destination stops the run and cleans up the created endpoint", async () => {
  for (const patch of [{ secret: "" }, { livemode: true }, { application: "ca_other" }, { status: "disabled" },
    { metadata: {} }, { id: prior.id }, { url: origin }, { enabled_events: ["*"] }]) {
    const { api, check, mutations } = sandbox();
    const method = "secret" in patch ? "create" : "retrieve";
    const original = api[method];
    api[method] = async (...args) => ({ ...await original(...args), ...patch });
    await assert.rejects(check(assert.fail), /registration/);
    assert.deepEqual(mutations, ["create", "delete"]);
  }
});

test("failed payment checks keep their failure stage unless cleanup needs attention", async () => {
  const { check, api, stages, mutations, rows, secret } = sandbox();
  const failed = async () => {
    stages.push("order recovery");
    throw new Error("recovery interrupted");
  };
  await assert.rejects(check(failed), /recovery interrupted/);
  assert.equal(stages.at(-1), "order recovery");
  api.del = async () => { throw new Error(secret); };
  await assert.rejects(check(failed), /Could not confirm webhook removal/);
  assert.match(stages.at(-1), /unconfirmed webhook removal/);
  assert.equal(rows.get("we_pilot").status, "disabled");
  assert.deepEqual(mutations, ["create", "delete", "create", "disable"]);
});
