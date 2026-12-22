import { randomUUID } from "node:crypto";
import { events } from "./provider-checks.mjs";
import { publicSiteAgent } from "./setup-public.mjs";

const permissions = "Stripe sandbox requires Webhook Endpoints read and write permissions.";

function subscriptions(endpoint) {
  const enabled = endpoint.enabled_events;
  return endpoint.status === "enabled" && Array.isArray(enabled) &&
    enabled.length === events.length && events.every(type => enabled.includes(type));
}

// A lost create response can leave an endpoint behind. Only act on a new
// test endpoint with our exact URL and this run's random ownership marker.
async function removeEndpoint(api, owned, marker, id) {
  if (!id) {
    for await (const row of api.list({ limit: 100 })) {
      if (row.metadata?.ticketTrial !== marker) continue;
      if (id || !owned(row)) throw new Error();
      id = row.id;
    }
    if (!id) return;
  }
  const remove = async () => {
    const result = await api.del(id);
    if (result.id !== id || result.deleted !== true) throw new Error();
  };
  try {
    await remove();
  } catch {
    let current;
    try {
      current = await api.retrieve(id);
    } catch (error) {
      if (error?.statusCode === 404 && error.code === "resource_missing") return;
      throw new Error();
    }
    if (current.id !== id || !owned(current)) throw new Error();
    // Stop deliveries even if Stripe continues to refuse deletion.
    await api.update(id, { disabled: true }).catch(() => {});
    await remove();
  }
}

export async function withTicketEndpoint({ stripe, origin, stage, resolver }, run) {
  stage("public HTTPS origin and Stripe test mode");
  try {
    const site = URL.parse(origin);
    if (site?.protocol !== "https:" || site.origin !== origin || site.hostname.endsWith(".")) throw new Error();
    (await publicSiteAgent(site.hostname, resolver)).destroy();
    const method = await stripe.paymentMethods.retrieve("pm_card_visa");
    if (method.livemode !== false || method.object !== "payment_method" || method.type !== "card" ||
        method.card?.brand !== "visa" || method.customer !== null) throw new Error();
  } catch {
    throw new Error("Expected a public HTTPS hostname and an unattached Stripe test card.");
  }

  const api = stripe.webhookEndpoints;
  const url = origin + "/api-proxy/webhooks/stripe";
  const marker = randomUUID();
  const existing = new Set();
  const owned = item => item.object === "webhook_endpoint" && /^we_[a-zA-Z0-9]+$/.test(item.id) &&
    !existing.has(item.id) && item.livemode === false && item.application === null &&
    item.url === url && item.metadata?.ticketTrial === marker;
  let endpointId, created, attempted = false;
  try {
    stage("dedicated sandbox with no active webhook endpoints");
    for await (const item of api.list({ limit: 100 })) {
      if (item.status !== "disabled" || item.livemode !== false) throw new Error();
      existing.add(item.id);
    }
    stage("registering the temporary ticket webhook");
    attempted = true;
    created = await api.create({
      url, connect: false, enabled_events: [...events], metadata: { ticketTrial: marker }
    }, { idempotencyKey: "ticket-webhook-" + marker });
    if (!owned(created)) throw new Error();
    endpointId = created.id;
    stage("registered ticket webhook and exact event subscriptions");
    if (!subscriptions(created) || !/^whsec_[a-zA-Z0-9]{16,}$/.test(created.secret)) throw new Error();
    const saved = await api.retrieve(endpointId);
    if (saved.id !== endpointId || !owned(saved) || !subscriptions(saved)) throw new Error();
  } catch (error) {
    if (attempted) await cleanup();
    if ([401, 403].includes(error?.statusCode)) {
      stage(permissions);
      throw new Error(permissions);
    }
    throw new Error("Ticket webhook registration could not be verified.");
  }

  try {
    return await run({ secret: created.secret, endpointId });
  } finally {
    await cleanup();
  }

  async function cleanup() {
    try {
      await removeEndpoint(api, owned, marker, endpointId);
    } catch {
      stage("unconfirmed webhook removal, inspect the sandbox");
      throw new Error("Could not confirm webhook removal. Inspect the Stripe sandbox.");
    }
  }
}
