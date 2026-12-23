import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const random = () => randomBytes(32).toString("hex");
const project = "tickets-smoke-" + random().slice(0, 12);
const password = random();
const env = {
  ...process.env,
  SITE_CONFIG_JSON: JSON.stringify({ site: { title: "Example Venue", logo: "/branding/01-consumer-home.png" } }),
  POSTGRES_PASSWORD: password,
  DATABASE_URL: `postgres://postgres:${password}@postgres:5432/postgres`,
  IDENTITY_PEPPER: random(),
  STRIPE_WEBHOOK_SECRET: random(),
  EXTERNAL_ISSUER_WEBHOOK_SECRET: random()
};

function compose(...args) {
  return execFileSync("docker", [
    "compose", "--env-file", "/dev/null", "-p", project, "-f", "deploy/compose.smoke.yml", ...args
  ], { env, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
}

try {
  compose("create", "--build");
  // Copy a public asset before Next.js starts, even on hosts without shared volumes.
  const temp = mkdtempSync(join(tmpdir(), "branding-"));
  try {
    const image = join(temp, "01-consumer-home.png");
    copyFileSync("docs/assets/01-consumer-home.png", image);
    chmodSync(image, 0o644);
    compose("cp", image, "web:/app/apps/web/public/branding/");
  } finally {
    rmSync(temp, { recursive: true });
  }
  compose("up", "-d", "--no-recreate");
  const address = compose("port", "web", "8080");
  assert.match(address, /^127\.0\.0\.1:\d+$/);
  const get = path => fetch(`http://${address}${path}`, { signal: AbortSignal.timeout(5000) });

  async function waitForReadiness(status) {
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
      const response = await get("/api-proxy/ready").catch(() => null);
      if (response?.status === status) {
        assert.deepEqual(await response.json(), { status: status === 200 ? "ready" : "unavailable" });
        return;
      }
      await response?.body?.cancel();
      await sleep(1000);
    }
    throw new Error(`Timed out waiting for readiness status ${status}`);
  }

  await waitForReadiness(200);
  assert.equal((await get("/api-proxy/api/pilot")).status, 404);
  const launch = compose("exec", "-T", "api", "node", "--input-type=module", "-e", `
    process.env.OTP_DELIVERY_URL = "https://mail.example.invalid/send";
    process.env.OTP_DELIVERY_TOKEN = crypto.randomUUID();
    await import("./scripts/check-readiness.mjs");
  `);
  assert.match(launch, /Free-event configuration passed/);
  for (const service of ["api", "web"]) {
    compose("exec", "-T", service, "node", "-e", `
      const assert = require("node:assert/strict");
      assert.equal(process.arch, "x64");
      assert.equal(JSON.parse(process.env.SITE_CONFIG_JSON).site.title, "Example Venue");
      assert.notEqual(process.getuid(), 0);
      if (process.argv[1] === "web") {
        const privateKeys = /TOKEN|PASSWORD|PEPPER|SECRET|DATABASE_URL|REDIS_URL|PRIVATE_KEY|API_KEY/;
        assert.equal(Object.keys(process.env).some(key => privateKeys.test(key)), false);
      }
    `, service);
  }
  // Whitespace and non-ASCII bytes must reach the verifier unchanged.
  const payload = JSON.stringify({ id: random(), type: "ping", data: { object: { label: "試演" } } }, null, 2);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", env.STRIPE_WEBHOOK_SECRET).update(timestamp + "." + payload).digest("hex");
  const deliver = body => fetch(`http://${address}/api-proxy/webhooks/stripe`, {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": `t=${timestamp},v1=${signature}` },
    body,
    signal: AbortSignal.timeout(5000)
  });
  assert.equal((await deliver(payload + " ")).status, 400);
  assert.deepEqual(await (await deliver(payload)).json(), { processed: true, action: "ping" });
  console.log("Signed webhook delivery through the web proxy passed.");

  const page = await get("/");
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes("<title>Example Venue</title>"), "Page must use the runtime site title");
  for (const secret of [password, env.IDENTITY_PEPPER, env.STRIPE_WEBHOOK_SECRET, env.EXTERNAL_ISSUER_WEBHOOK_SECRET]) {
    assert.equal(html.includes(secret), false);
  }
  const logo = await get("/branding/01-consumer-home.png");
  assert.equal(logo.status, 200);
  assert.match(logo.headers.get("content-type"), /^image\/png/);
  await logo.body.cancel();
  for (const name of ["music", "arts", "community"]) {
    const banner = await get("/templates/" + name + ".svg");
    assert.equal(banner.status, 200);
    assert.match(banner.headers.get("content-type"), /^image\/svg\+xml/);
    assert.match(await banner.text(), /^<svg /);
  }
  console.log("All three self-hosted template banners passed.");
  const sdk = await get("/tickets.js");
  assert.equal(sdk.status, 200);
  assert.ok((await sdk.text()).includes("window.FairTickets"));
  const embed = await get("/embed");
  assert.equal(embed.status, 200);
  assert.ok((await embed.text()).includes("No upcoming events."));
  const catalog = await get("/embed/v1/events");
  assert.equal(catalog.status, 200);
  assert.deepEqual(await catalog.json(), { events: [] });
  const health = await (await get("/api-proxy/health")).json();
  assert.equal(health.dbDriver, "postgres");
  assert.equal(health.coordinator, "redis");
  assert.equal(health.demoSandboxMode, false);
  assert.equal(health.paymentProvider, "mock-psp");
  assert.deepEqual((await (await get("/api-proxy/api/events")).json()).events, []);
  assert.equal(health.version, "0.7.0");
  for (const path of ["organizer/site", "organizer/staff", "organizer/members", "organizer/finance", "organizer/payments", "staff/assignments"]) {
    const response = await get(`/api-proxy/api/${path}`);
    assert.equal(response.status, 401);
    await response.body.cancel();
  }
  assert.deepEqual(await (await get("/api-proxy/api/site")).json(), { published: null });
  for (const path of ["/organizer", "/staff"]) {
    const response = await get(path);
    assert.equal(response.status, 200);
    await response.body.cancel();
  }
  for (const path of ["gate/bundle", "telemetry"]) {
    const response = await get(`/api-proxy/api/events/sample/${path}`);
    assert.equal(response.status, 401);
    await response.body.cancel();
  }
  console.log("Web proxy, private venue operations, unseeded PostgreSQL and Redis passed.");

  // Two companies may share a PostgreSQL server, but never a database.
  // All databases in this compose project are disposable.
  compose("exec", "-T", "postgres", "createdb", "-U", "postgres", "company_test");
  compose("exec", "-T", "api", "node", "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { createDatabase } from "./apps/api/dist/db/client.js";
    import { createCoordinator } from "./apps/api/dist/adapters/cache.js";
    import { Hono } from "hono";
    import { provisionOperator } from "./apps/api/dist/services/staff.service.js";
    import { changeMember, financeSummary } from "./apps/api/dist/services/members.service.js";
    import { AuthService } from "./apps/api/dist/services/auth.service.js";
    const database = new URL(process.env.DATABASE_URL);
    database.pathname = "/company_test";
    const open = companyId => createDatabase({databaseUrl:database.href,companyId});
    await (await open("north")).close();
    await assert.rejects(open("south"), /does not match/);
    await assert.rejects(open(), /does not match/);
    const {db, close} = await open("north");
    try {
      const admin = await provisionOperator(db, "admin@example.invalid", "ORGANIZER_ADMIN");
      const member = await changeMember(db, admin.id, {email:"team@example.invalid", role:"FINANCE"});
      const auth = new AuthService(db);
      const session = await auth.mintSession(member.id);
      assert.deepEqual(await financeSummary(db), []);
      const sameRevision = {id:member.id, revision:member.revision};
      const changes = await Promise.all([
        changeMember(db,admin.id,{...sameRevision,role:"INACTIVE"}),
        changeMember(db,admin.id,{...sameRevision,role:"SITE_DESIGNER"})
      ]);
      assert.equal(changes.filter(Boolean).length,1);
      assert.equal(await auth.resolveSession(session.sessionToken),null);
    } finally {
      await close();
    }
    const north = createCoordinator(process.env.REDIS_URL,"north");
    const south = createCoordinator(process.env.REDIS_URL,"south");
    try {
      const fingerprint = crypto.randomUUID();
      await north.pilotCache.remember(fingerprint);
      assert.deepEqual(await north.pilotCache.received([fingerprint]), [true]);
      assert.deepEqual(await south.pilotCache.received([fingerprint]), [false]);
      await north.lock.withLock("checkout", 5000, async () => {
        await south.lock.withLock("checkout", 1000, async () => true);
      });
      function server(coord) {
        const app = new Hono();
        app.use("*", coord.rateLimiter.middleware({keyPrefix:"signin", windowMs:60000, maxRequests:1}));
        app.get("/", c => c.text("ok"));
        return app;
      }
      const a = server(north);
      assert.equal((await a.request("/")).status,200);
      assert.equal((await a.request("/")).status,429);
      assert.equal((await server(south).request("/")).status,200);
    } finally {
      await Promise.all([north.close(),south.close()]);
    }
  `);
  console.log("Company database binding, concurrent role changes and Redis isolation passed.");

  // The first isolated process exits inside a simulated provider read. The
  // second must recover the same checkout from PostgreSQL with no new payment.
  for (const phase of ["interrupt", "resume"]) {
    compose("exec", "-T", "api", "node", "--input-type=module", "-e", `
      import assert from "node:assert/strict";
      import { POLICY_PRESETS } from "@ihatestubhub/core";
      import { eq } from "drizzle-orm";
      import { createApp } from "./apps/api/dist/app.js";
      import { MockPaymentAdapter } from "./apps/api/dist/adapters/payment.js";
      import { DefaultIdentityAdapter } from "./apps/api/dist/adapters/identity.js";
      import { createDatabase } from "./apps/api/dist/db/client.js";
      import { tickets, orders, identities, pendingStripeDisputes, ticketAuditEvents } from "./apps/api/dist/db/schema.js";
      import { signStripeWebhookPayload } from "./apps/api/dist/services/webhook.service.js";
      import { provisionOperator } from "./apps/api/dist/services/staff.service.js";
      import { CheckoutService } from "./apps/api/dist/services/checkout.service.js";
      const database = new URL(process.env.DATABASE_URL);
      database.pathname = "/company_test";
      const {db,close} = await createDatabase({ databaseUrl:database.href, companyId:"north" });
      const interrupt = process.argv[1] === "interrupt";
      const dispute = async () => {
        const body = JSON.stringify({
          id:"local-delivery", type:"charge.dispute.created",
          data:{ object:{id:"local-dispute", payment_intent:"local-receipt",reason:"duplicate"} }
        });
        const response = await app.request("/companies/north/webhooks/stripe", {
          method:"POST",body,headers:{
            "stripe-signature":signStripeWebhookPayload(body,process.env.STRIPE_WEBHOOK_SECRET)
          }
        });
        assert.equal(response.status,200);
        return (await response.json()).action;
      };
      const identityAdapter = new DefaultIdentityAdapter();
      let created = 0;
      let started = false;
      const hostedCheckout = {
        async create() { created++; return "local-session"; },
        async read(price, session) {
          assert.equal(session, "local-session");
          if (interrupt && !started) return {status:"PENDING"};
          if (interrupt) process.exit(0);
          return {status:"PAID",charge:{ paymentIntentId:"local-receipt", paidAt:new Date(), gatewayFeeCents:0 }};
        }
      };
      const paymentAdapter = Object.assign(new MockPaymentAdapter(), {hostedCheckout});
      const {app, services:{ticketing,auth}} = createApp({db, identityAdapter, paymentAdapter});
      const admin = await provisionOperator(db,"admin@example.invalid","ORGANIZER_ADMIN");
      const headers = {authorization:"Bearer " + (await auth.mintSession(admin.id)).sessionToken};
      const path = "/companies/north/api/organizer/payments";
      const list = async () => (await app.request(path+"?view=all",{headers})).json();
      if (interrupt) {
        assert.deepEqual((await list()).items, []);
        const fan = await ticketing.registerIdentity({
          email:"fan@example.invalid",displayName:"Fan",phoneNumber:"+12025550100"
        });
        const {event, tiers} = await ticketing.createEvent({
          slug:"concert", name:"Concert", city:"Atlanta", venueName:"Hall", currency:"USD",
          startsAt:new Date(Date.now()+86400000), policyConfig:POLICY_PRESETS.STRICT_FACE_VALUE,
          tiers:[{name:"Seats", totalCapacity:1, faceValueCents:2500}]
        });
        const entry = await ticketing.enterLottery({
          identityId:fan.id, eventId:event.id, tierId:tiers[0].id, requestedQuantity:1
        });
        await ticketing.runLotteryDraw({eventId:event.id,publicBeacon:"draw"});
        await new CheckoutService(db,hostedCheckout,paymentAdapter,identityAdapter).start(entry.id,fan.id);
        assert.equal(created,1);
        assert.equal(await dispute(), "DISPUTE_QUEUED");
        started = true;
      }
      assert.equal((await db.select().from(pendingStripeDisputes)).length,1);
      const [item] = (await list()).items;
      assert.equal(item.status,"PENDING");
      if (!interrupt) assert.equal(item.checks[0].outcome,"STARTED");
      const check = () => app.request(path+"/PRIMARY/"+item.id+"/recheck",{method:"POST",headers});
      if (!interrupt) {
        // Payment succeeded while the buyer's verification lapsed. Keep both
        // the payment and the early dispute recoverable without issuing a ticket.
        const [fan] = await db.select().from(identities).where(eq(identities.role, "FAN"));
        const level = verificationLevel => db.update(identities).set({verificationLevel}).where(eq(identities.id, fan.id));
        await level("EMAIL_ONLY");
        assert.deepEqual(await (await check()).json(),{outcome:"ERROR",after:"FULFILLMENT_FAILED"});
        assert.equal((await db.select().from(tickets)).length,0);
        assert.equal((await db.select().from(orders)).length,0);
        assert.equal((await db.select().from(pendingStripeDisputes)).length,1);
        await level(fan.verificationLevel);
      }
      const response = await check();
      assert.equal(interrupt,false,"Expected an interrupted provider read");
      assert.deepEqual(await response.json(),{outcome:"CHECKED",after:"PAID"});
      assert.equal((await check()).status,409);
      assert.equal(created,0);
      assert.equal((await db.select().from(tickets)).length,1);
      assert.equal((await db.select().from(orders)).length,1);
      assert.equal((await db.select().from(pendingStripeDisputes)).length,0);
      assert.deepEqual(await Promise.all([dispute(),dispute()]),["DISPUTE_ALREADY_RECORDED","DISPUTE_ALREADY_RECORDED"]);
      assert.equal((await db.select().from(identities)).find(row=>row.role==="FAN").riskScore,50);
      assert.equal((await db.select().from(ticketAuditEvents)).filter(row=>row.action==="CHARGEBACK_DISPUTE_OPENED").length,1);
      assert.deepEqual((await list()).items[0].checks.map(c=>c.outcome),["CHECKED","ERROR","STARTED"]);
      await close();
    `, phase);
  }
  console.log("Payment and a queued dispute recovered after restart and restored verification on PostgreSQL.");

  for (const dependency of ["redis", "postgres"]) {
    compose("stop", dependency);
    await waitForReadiness(503);
    assert.equal((await get("/api-proxy/health")).status, 200);
    compose("start", dependency);
    await waitForReadiness(200);
    console.log(`Readiness detected ${dependency} failure and recovery.`);
  }

  compose("stop", "api");
  const unavailable = await get("/embed/v1/events");
  assert.equal(unavailable.status, 502);
  assert.deepEqual(await unavailable.json(), { error: "Catalog unavailable" });
  const fallback = await (await get("/embed")).text();
  assert.ok(fallback.includes("Could not load events.") && fallback.includes("Try again"));
  console.log("Widget, SDK and catalog unavailable state passed.");
} finally {
  compose("down", "-v", "--rmi", "local");
}
