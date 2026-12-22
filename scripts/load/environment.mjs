import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { getRequestListener } from "@hono/node-server";
import { hostingMonth, parseSiteConfig } from "@ihatestubhub/core";
import { createApp } from "../../apps/api/dist/app.js";
import { createDatabase } from "../../apps/api/dist/db/client.js";
import { identities } from "../../apps/api/dist/db/schema.js";
import { createCoordinator } from "../../apps/api/dist/adapters/cache.js";
import { DefaultIdentityAdapter } from "../../apps/api/dist/adapters/identity.js";
import { provisionOperator } from "../../apps/api/dist/services/staff.service.js";
import { startRegistry } from "../managed-registry.mjs";
import { startManagedWeb } from "../managed-web.mjs";
import { makePayments } from "./provider.mjs";
import { client, TrialError, visit } from "./metrics.mjs";

const loopback = "127.0.0.1";
const origin = port => "http://" + loopback + ":" + port;
const secret = () => randomBytes(32).toString("hex");
const host = id => id + ".example.invalid";

async function listen(server) {
  server.listen(0, loopback);
  await once(server, "listening");
  return server.address().port;
}

async function close(server) {
  if (!server?.listening) return;
  const done = once(server, "close");
  server.close();
  server.closeAllConnections();
  await done;
}

function infrastructure(cleanup) {
  const project = "ticket-load-" + randomBytes(6).toString("hex");
  const env = { ...process.env, POSTGRES_PASSWORD: secret(), REDIS_PASSWORD: secret() };
  const docker = (...args) => execFileSync("docker", args, {
    env, stdio: "pipe", encoding: "utf8", timeout: 120000
  }).trim();
  const endpoint = (!env.DOCKER_CONTEXT && env.DOCKER_HOST) ||
    docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}");
  if (!endpoint.startsWith("unix://")) throw new TrialError("Use a local Docker socket.");
  delete env.DOCKER_CONTEXT;
  env.DOCKER_HOST = endpoint;
  const compose = (...args) => docker("compose", "--env-file", "/dev/null", "-p", project,
    "-f", "deploy/compose.load.yml", ...args);
  cleanup.push(() => compose("down", "--volumes", "--remove-orphans"));
  compose("up", "-d", "--wait", "--wait-timeout", "60");
  function address(service, port) {
    const value = compose("port", service, String(port));
    assert.match(value, /^127\.0\.0\.1:\d+$/);
    return value;
  }
  return {
    database: id => "postgres://postgres:" + env.POSTGRES_PASSWORD + "@" + address(id, 5432) + "/postgres",
    redis: "redis://:" + env.REDIS_PASSWORD + "@" + address("redis", 6379)
  };
}

async function company(id, urls, count, root, cleanup, monthlyEvents) {
  const store = await createDatabase({ companyId: id, databaseUrl: urls.database(id) });
  cleanup.push(() => store.close());
  const db = store.db;
  const coordinator = createCoordinator(urls.redis, id);
  cleanup.push(() => coordinator.close());
  const payments = makePayments(id);
  const title = "Load venue " + id;
  const webhookSecret = secret();
  const hosting = { project: "fairfirst-" + secret().slice(0, 24), file: join(root, id + ".json") };
  const now = Date.now();
  const period = hostingMonth(now);
  const invoice = randomUUID();
  const plan = { code: id, currency: "USD", monthlyEvents, amountMinor: 1000, termsDays: 0 };
  writeFileSync(hosting.file, JSON.stringify({
    version: 1, project: hosting.project, company: id, changes: [{ effective: period, recordedAt: now, plan }],
    invoices: [{ id: invoice, period, plan, issuedAt: now, dueAt: now, resolution: { kind: "paid", at: now } }]
  }), { mode: 0o600 });
  const { app, services } = createApp({
    db, hosting, dbDriver: store.driver, coordinatorDriver: coordinator.driver, pingCoordinator: coordinator.ping,
    distributedLock: coordinator.lock, rateLimiter: coordinator.rateLimiter,
    identityAdapter: new DefaultIdentityAdapter(secret()), paymentAdapter: payments.adapter, webhookSecret,
    siteDefaults: parseSiteConfig(JSON.stringify({ site: { title } }))
  });
  const server = createServer(getRequestListener(app.fetch));
  cleanup.push(() => close(server));
  const api = origin(await listen(server));
  const operator = await provisionOperator(db, "owner@example.invalid", "ORGANIZER_ADMIN");
  const token = async user => (await services.auth.mintSession(user)).sessionToken;
  const admin = await token(operator.id);
  // Time the authenticated sales paths separately from enrollment and mail delivery.
  const users = await db.insert(identities).values(Array.from({ length: count }, (_, i) => ({
    id: randomUUID(), email: "buyer-" + i + "@example.invalid", displayName: "Guest",
    phoneHash: randomUUID(), identityDedupHash: randomUUID(), verificationLevel: "EMAIL_ONLY"
  }))).returning({ id: identities.id });
  const fans = await Promise.all(users.map(async ({ id }) => ({ id, token: await token(id) })));
  const { event } = await services.ticketing.createEvent({
    slug: "shared", name: title, city: "London", venueName: title,
    startsAt: new Date(Date.now() + 86400000), policyConfig: { identityVerificationLevel: "EMAIL_ONLY" },
    tiers: [{ name: "General", totalCapacity: count, faceValueCents: 0 }]
  });
  return { id, api, title, invoice, db, services, payments, webhookSecret, admin, fans, marker: event.id };
}

async function registry(root, sites, cleanup) {
  const file = join(root, "companies.local.json");
  const tokenFile = join(root, "read.registry-token");
  writeFileSync(tokenFile, secret(), { mode: 0o600 });
  const verifiedAt = Date.now();
  const companies = sites.map(({ id, api }) => ({
    id, api, host: host(id), challenge: randomBytes(24).toString("hex")
  }));
  function suspend(id) {
    const rows = companies.map(c => c.id === id
      ? { ...c, status: "suspended" }
      : { ...c, status: "active", verifiedAt, expiresAt: verifiedAt + 3600000 });
    writeFileSync(file, JSON.stringify({ version: 1, companies: rows }), { mode: 0o600 });
  }
  suspend();
  const options = { file, tokenFile, port: 0 };
  let reader = await startRegistry(options);
  cleanup.push(() => close(reader));
  options.port = reader.address().port;
  // Delay delivery to the actual lookup handler only in this loopback rehearsal.
  let lag = 0;
  const [resolve] = reader.listeners("request");
  reader.off("request", resolve);
  reader.on("request", (req, res) => lag ? setTimeout(resolve, lag, req, res) : resolve(req, res));
  return {
    tokenFile, url: origin(options.port), suspend,
    delay(ms) { lag = ms; },
    stop: () => close(reader),
    async restart() { reader = await startRegistry(options); }
  };
}

async function replica(registry, cleanup) {
  const socket = createServer();
  const port = await listen(socket);
  await close(socket);
  const child = startManagedWeb({
    PATH: process.env.PATH, COMPANY_REGISTRY_URL: registry.url,
    COMPANY_REGISTRY_TOKEN_FILE: registry.tokenFile, MANAGED_WEB_PORT: String(port)
  }, "ignore");
  cleanup.push(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const done = once(child, "exit");
    child.kill("SIGTERM");
    await done;
  });
  for (let i = 0; i < 100 && child.exitCode === null; i++) {
    const r = await visit(port, host("north"), "/api-proxy/ready").catch(() => null);
    if (r?.status === 200) return port;
    await sleep(100);
  }
  throw new TrialError("Web replica unavailable. Check the build and Docker readiness.");
}

export async function environment(metrics, count, cleanup, monthlyEvents = 100) {
  const root = mkdtempSync(join(tmpdir(), "ticket-load-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const urls = infrastructure(cleanup);
  const sites = [];
  for (const id of ["north", "south"]) sites.push(await company(id, urls, count, root, cleanup, monthlyEvents));
  const reader = await registry(root, sites, cleanup);
  const ports = [await replica(reader, cleanup), await replica(reader, cleanup)];
  for (const site of sites) {
    site.call = client(metrics, ports, host(site.id));
    await site.call("/api/organizer/site", {
      token: site.admin, body: { action: "save", revision: 0, config: { site: { title: site.id + " private" } } }
    });
  }
  return {
    sites, reader,
    wave(name, n, work) {
      assert.ok(n > 0 && n % 2 === 0);
      return metrics.burst(name, n, i => work(sites[i % 2], Math.floor(i / 2)));
    }
  };
}
