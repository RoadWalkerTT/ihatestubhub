// Only a freshly provisioned self-hosted ticket pilot may create this fixture.
// All database access stays inside the API container under its application role.
import { hash } from "node:crypto";
import { z } from "zod";
import { pilotId } from "./company-stack.mjs";

const eventName = "Ticket pilot";
const eventId = z.string().regex(/^evt_[0-9a-f]{12}$/);
const sessionId = z.string().regex(/^cs_test_[A-Za-z0-9_]+$/);
const intentId = z.string().regex(/^pi_[A-Za-z0-9_]+$/);

// This function runs unchanged in the container and in the offline tests.
// Keep it self-contained. Never return the event keys, sessions or addresses.
export async function inspectPilot(client, ticketing, input) {
  const one = async (query, values = []) => {
    const { rows } = await client.query(query, values);
    if (rows.length !== 1) throw new Error("Unexpected pilot records.");
    return rows[0];
  };
  await one("SELECT 1 FROM installation_scope WHERE id = 1 AND company_id = $1", [input.company]);
  if (input.mode === "prepare") {
    const admin = await one(`
      SELECT id FROM identities WHERE role = 'ORGANIZER_ADMIN' AND NOT is_banned
        AND (SELECT count(*) FROM identities) = 1
        AND NOT EXISTS (SELECT FROM events)
        AND NOT EXISTS (SELECT FROM site_state)
        AND NOT EXISTS (SELECT FROM site_images)
        AND NOT EXISTS (SELECT FROM ticket_audit_events)
        AND NOT EXISTS (SELECT FROM payment_rechecks)
        AND NOT EXISTS (SELECT FROM pending_stripe_disputes)
        AND NOT EXISTS (SELECT FROM auth_challenges WHERE kind = 'FAN_SIGNUP')`);
    const { event, tiers: [tier] } = await ticketing.createEvent({
      actorIdentityId: admin.id, slug: "ticket-pilot", name: input.eventName,
      city: "Test City", venueName: "Hall", startsAt: new Date(Date.now() + 7200000),
      currency: "USD", allocation: "DIRECT",
      policyConfig: { identityVerificationLevel: "EMAIL_ONLY", maxTicketsPerIdentity: 1, credentialRevealHoursBeforeStart: 4 },
      tiers: [{ name: "General", faceValueCents: 100, totalCapacity: 1 }]
    });
    return { eventName: event.name, eventId: event.id, tierId: tier.id };
  }
  const sale = await one(`
    SELECT s.id, s.session_id, s.status, s.order_id, s.payment_intent_id, s.identity_id
    FROM direct_sales s
    JOIN identities f ON f.id = s.identity_id
    JOIN events e ON e.id = s.event_id
    JOIN ticket_tiers t ON t.id = s.tier_id AND t.event_id = e.id
    WHERE e.id = $1 AND e.slug = 'ticket-pilot' AND e.allocation = 'DIRECT' AND e.currency = 'USD'
      AND t.total_capacity = 1 AND t.face_value_cents = 100
      AND t.allocated_count = CASE WHEN s.status = 'PAID' THEN 1 ELSE 0 END
      AND s.quantity = 1 AND s.currency = 'USD' AND s.amount_cents = 100 AND s.refund_id IS NULL
      AND f.role = 'FAN' AND f.verification_level = 'EMAIL_ONLY' AND NOT f.is_banned
      AND ($2::text IS NULL OR encode(sha256(convert_to(f.email, 'UTF8')), 'hex') = $2)
      AND (SELECT count(*) FROM identities WHERE role = 'FAN') = 1
      AND (SELECT count(*) FROM direct_sales) = 1
      AND NOT EXISTS (SELECT FROM hosted_checkouts)
      AND NOT EXISTS (SELECT FROM exchange_payments)
      AND NOT EXISTS (SELECT FROM pending_settlements)
      AND NOT EXISTS (SELECT FROM pending_stripe_disputes)`, [input.eventId, input.emailHash ?? null]);
  if (input.mode === "pending") {
    if (sale.status !== "PENDING" || sale.payment_intent_id || sale.order_id)
      throw new Error("Expected an unpaid reservation.");
    await one("SELECT 1 WHERE NOT EXISTS (SELECT FROM tickets) AND NOT EXISTS (SELECT FROM orders)");
    return { sessionId: sale.session_id, checkoutId: sale.id };
  }
  if (sale.status !== "PAID" || sale.session_id !== input.sessionId || sale.payment_intent_id !== input.paymentIntentId)
    throw new Error("Payment does not match.");
  await one(`
    SELECT 1 FROM direct_sales s
    JOIN orders o ON o.id = s.order_id AND o.event_id = s.event_id AND o.identity_id = s.identity_id
    JOIN tickets t ON t.order_id = o.id AND t.event_id = o.event_id AND t.tier_id = s.tier_id
    JOIN ticket_audit_events a ON a.ticket_id = t.id AND a.actor_identity_id = s.identity_id
    WHERE s.id = $1 AND o.payment_intent_id = $2 AND o.payment_provider = 'stripe'
      AND o.status = 'PAID' AND o.order_type = 'PRIMARY' AND o.total_charged_cents = 100
      AND t.owner_identity_id = o.identity_id AND t.status = 'ACTIVE' AND t.face_value_cents = 100
      AND a.event_id = s.event_id AND a.action = 'TICKET_ISSUED_PRIMARY' AND a.metadata->>'orderId' = o.id
      AND (SELECT count(*) FROM orders) = 1 AND (SELECT count(*) FROM tickets) = 1`,
    [sale.id, input.paymentIntentId]);
  await one(`
    SELECT 1 FROM auth_sessions s JOIN identities f ON f.id = s.identity_id
    WHERE f.id = $1 AND f.access_revision = s.access_revision AND s.expires_at > now()
      AND (s.revoked_at IS NOT NULL) = $2
      AND (SELECT count(*) FROM auth_sessions WHERE identity_id = f.id) = 1
      AND (SELECT count(*) FROM auth_challenges WHERE kind = 'FAN_SIGNUP'
        AND consumed_at IS NOT NULL AND signup_email IS NULL) = 1`, [sale.identity_id, input.loggedOut]);
  return { orders: 1, tickets: 1, sessions: 1, refunds: 0, loggedOut: input.loggedOut };
}

function run(compose, input, schema) {
  try {
    const options = { ...input, company: pilotId };
    const program = `
      import pg from "pg";
      import { drizzle } from "drizzle-orm/node-postgres";
      import { TicketingService } from "./apps/api/dist/services/ticketing.service.js";
      import { DefaultIdentityAdapter } from "./apps/api/dist/adapters/identity.js";
      import { StripePaymentAdapter } from "./apps/api/dist/adapters/payment.js";
      import { readinessProblems } from "./apps/api/dist/readiness.js";
      const input = ${JSON.stringify(options)};
      const env = process.env;
      if (env.COMPANY_ID !== input.company || env.PAYMENT_PROVIDER !== "stripe" ||
          env.CLOUD_DEPLOYMENT !== "true" || readinessProblems(env, "pilot").length) throw new Error();
      async function get(path) {
        const response = await fetch("http://127.0.0.1:4000/companies/" + input.company + "/" + path,
          { signal: AbortSignal.timeout(5000), redirect: "error" });
        if (!response.ok) throw new Error();
        return response.json();
      }
      const [health, ready, pilot] = await Promise.all([get("health"), get("ready"), get("api/pilot")]);
      if (health.dbDriver !== "postgres" || health.coordinator !== "redis" || health.demoSandboxMode ||
          health.paymentProvider !== "stripe" || ready.status !== "ready" || pilot.origin !== env.WEB_ORIGIN ||
          !pilot.stripe || !pilot.email) throw new Error();
      const client = new pg.Client({ connectionString: env.DATABASE_URL });
      await client.connect();
      try {
        const service = new TicketingService(drizzle(client),
          new StripePaymentAdapter(env.STRIPE_SECRET_KEY), new DefaultIdentityAdapter());
        const inspect = ${inspectPilot.toString()};
        console.log(JSON.stringify(await inspect(client, service, input)));
      } finally {
        await client.end();
      }
    `;
    const output = compose(["exec", "-T", "api", "node", "--input-type=module", "-"], {
      input: program, timeout: 20000
    });
    return schema.parse(JSON.parse(output));
  } catch {
    throw new Error("Deployed ticket pilot check failed at " + input.mode + ".");
  }
}

export function prepareSale({ compose }) {
  return run(compose, { mode: "prepare", eventName }, z.strictObject({
    eventName: z.literal(eventName), eventId, tierId: z.string().regex(/^tier_[0-9a-f]{12}$/)
  }));
}

export function pendingSale({ compose, eventId: id }) {
  if (!eventId.safeParse(id).success) throw new Error("Expected a test event.");
  return run(compose, { mode: "pending", eventId: id }, z.strictObject({
    sessionId, checkoutId: z.uuid()
  }));
}

export function saleEvidence({ compose, eventId: id, sessionId: checkout, paymentIntentId, email, loggedOut = false }) {
  if (!eventId.safeParse(id).success || !sessionId.safeParse(checkout).success ||
      !intentId.safeParse(paymentIntentId).success || typeof loggedOut !== "boolean")
    throw new Error("Expected ticket pilot payment references.");
  const emailHash = email ? hash("sha256", email.trim().toLowerCase()) : null;
  return run(compose, {
    mode: "paid", eventId: id, sessionId: checkout, paymentIntentId, emailHash, loggedOut
  }, z.strictObject({
    orders: z.literal(1), tickets: z.literal(1), sessions: z.literal(1), refunds: z.literal(0),
    loggedOut: z.literal(loggedOut)
  }));
}
