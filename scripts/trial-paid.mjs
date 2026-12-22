// Local only. Never load an operator's provider settings, visit a checkout
// URL or send a payment to the Stripe SDK during this rehearsal.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { signStripeWebhookPayload } from "../apps/api/dist/services/webhook.service.js";
import { dockerFor, localDocker, readPrivate } from "./company-stack.mjs";
import { certificate, portNumber, removeBuilds, siteRequest, startRelay } from "./install-fixture.mjs";
import { rehearseSales } from "./pilot-sales.mjs";

if (process.argv.length !== 2) {
  console.error("Run npm run trial:paid without arguments. Only disposable local services are supported.");
  process.exit(2);
}

const docker = localDocker();
const root = mkdtempSync(join(realpathSync(tmpdir()), "ticket-pilot-"));
const freeDir = join(root, "free");
const pilotDir = join(root, "pilot");
const file = dir => join(dir, "instance.private.json");
const mail = () => randomUUID() + "@example.invalid";
const admin = mail(), customer = mail(), token = randomUUID() + "$test";
const secret = () => randomBytes(24).toString("hex");
const hook = "whsec_" + secret(), apiKey = "sk_test_" + secret();
const env = { ...docker, SELF_HOST_DIR: freeDir, PILOT_DIR: pilotDir };
const relayName = "pilot-mail-" + randomUUID();
let relay;
let stage = "free installation";

function run(args, inputs = {}, expected = 0) {
  const child = spawnSync(process.execPath, ["scripts/setup.mjs", ...args], {
    env: { ...env, ...inputs }, encoding: "utf8", timeout: 420000, stdio: ["ignore", "pipe", "pipe"]
  });
  const output = child.stdout + child.stderr;
  for (const value of [admin, customer, token, hook, apiKey, "https://relay:8443"])
    assert.ok(!output.includes(value));
  // A failed setup can contain private inputs. Report only the fixed stage.
  assert.equal(child.status, expected);
  return output;
}

async function nextLine(lines) {
  const signal = AbortSignal.timeout(12000);
  return Promise.race([
    lines.next().then(line => line.value),
    new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error()), { once: true }))
  ]);
}

async function trial() {
  const freePort = String(await portNumber());
  const freeHost = "free.example.invalid";
  const pilotHost = "pilot.example.invalid";
  const relayURL = "https://relay:8443/send";
  run([], {
    SELF_HOST_ORIGIN: "https://" + freeHost, SELF_HOST_PORT: freePort,
    ORGANIZER_EMAIL: mail(), OTP_DELIVERY_URL: relayURL, OTP_DELIVERY_TOKEN: randomUUID(),
    PAYMENT_PROVIDER: "stripe", PROVIDER_PILOT: "true", STRIPE_SECRET_KEY: apiKey
  });
  const before = readFileSync(file(freeDir));
  const free = readPrivate(file(freeDir));
  const checkFree = async () => {
    const request = path => siteRequest(freePort, "/api-proxy/" + path, undefined, undefined, freeHost);
    assert.equal(JSON.parse((await request("health")).body).paymentProvider, "mock-psp");
    assert.equal((await request("api/pilot")).status, 404);
    assert.deepEqual(JSON.parse((await request("api/events")).body).events, []);
    assert.ok(readFileSync(file(freeDir)).equals(before));
  };
  await checkFree();
  stage = "offline plan";
  const port = String(await portNumber());
  const config = {
    PILOT_WEB_ORIGIN: "https://" + pilotHost, PILOT_PORT: port, PILOT_ORGANIZER_EMAIL: admin,
    PILOT_OTP_DELIVERY_URL: relayURL, PILOT_OTP_DELIVERY_TOKEN: token,
    PILOT_STRIPE_SECRET_KEY: apiKey, PILOT_STRIPE_WEBHOOK_SECRET: hook
  };
  run(["pilot", "plan"], { ...config, PILOT_PORT: freePort }, 1);
  run(["pilot", "plan"], { ...config, PILOT_STRIPE_SECRET_KEY: "sk_live_" + secret() }, 1);
  assert.match(run(["pilot", "plan"], config), /Offline plan only/);
  assert.ok(!existsSync(pilotDir));
  console.log("Free mode and read-only pilot plan passed. Starting a separate test site.");
  stage = "pilot startup";
  const cert = join(pilotDir, "relay-ca.pem"), key = join(root, "key.pem");
  mkdirSync(pilotDir, { mode: 0o700 });
  certificate("relay", key, cert);
  run(["pilot", "start"], config);
  const state = readPrivate(file(pilotDir));
  const compose = dockerFor(state, pilotDir);
  assert.ok(free.project !== state.project && free.id !== state.id && !state.hostingVersion);
  const request = (path, data, cookie, headers) =>
    siteRequest(port, "/api-proxy/" + path, data, cookie, pilotHost, headers);
  stage = "route isolation";
  await checkFree();
  assert.equal((await siteRequest(port, "/api-proxy/health", undefined, undefined, freeHost)).status, 421);
  assert.equal((await siteRequest(freePort, "/api-proxy/health", undefined, undefined, pilotHost)).status, 421);
  stage = "private HTTPS relay";
  relay = startRelay({
    name: relayName, image: compose(["images", "-q", "api"]), project: state.project, docker,
    email: admin, staffInbox: customer, token, key, cert
  });
  assert.equal(await nextLine(relay.lines), "ready");
  async function login(address, role) {
    const path = role === "FAN" ? "fan/request" : "otp/request";
    const challenge = await request("api/auth/" + path, { email: address });
    assert.equal(challenge.status, 201);
    const { challengeId, devPreviewCode } = JSON.parse(challenge.body);
    assert.equal(devPreviewCode, undefined);
    const code = await nextLine(relay.lines);
    const verify = () => request("api/auth/otp/verify", { challengeId, code });
    const result = await verify();
    assert.equal(JSON.parse(result.body).identity.role, role);
    assert.equal((await verify()).status, 400);
    const header = result.headers["set-cookie"][0];
    assert.ok(header.includes("Secure") && header.includes("HttpOnly") && header.includes("SameSite=Lax"));
    return header.split(";")[0];
  }
  stage = "organizer and customer sign-in";
  const organizer = await login(admin, "ORGANIZER_ADMIN");
  assert.deepEqual(JSON.parse((await request("api/organizer/hosting", undefined, organizer)).body), { hosting: null });
  const fan = await login(customer, "FAN");
  assert.equal((await request("api/wallet", undefined, fan)).status, 200);
  assert.equal((await siteRequest(freePort, "/api-proxy/api/wallet", undefined, fan, freeHost)).status, 401);
  stage = "paid event publication";
  const published = await request("api/events", {
    name: "Pilot sale", slug: "pilot-sale", venueName: "Hall", city: "Test City",
    allocation: "DIRECT", currency: "USD", startsAt: new Date(Date.now() + 3600000).toISOString(),
    policyConfig: { identityVerificationLevel: "EMAIL_ONLY" },
    tiers: [{ name: "Stand", faceValueCents: 2000, totalCapacity: 1 }]
  }, organizer);
  assert.equal(published.status, 201);
  const { event } = JSON.parse(published.body);
  const checkCatalog = async () => {
    const { events } = JSON.parse((await request("api/events")).body);
    assert.equal(events.length, 1);
    assert.ok(events[0].id === event.id && events[0].allocation === "DIRECT");
    assert.equal(events[0].tiers[0].faceValueCents, 2000);
  };
  await checkCatalog();
  await checkFree();
  stage = "signed test callback";
  const runId = randomUUID(), sessionId = "cs_" + secret();
  const body = {
    id: randomUUID(), type: "checkout.session.expired", livemode: false,
    data: { object: { id: sessionId, status: "expired", client_reference_id: "pilot_" + runId } }
  };
  const deliver = key => request("webhooks/stripe", body, undefined, {
    "stripe-signature": signStripeWebhookPayload(JSON.stringify(body), key)
  });
  assert.equal((await deliver(free.credentials.STRIPE_WEBHOOK_SECRET)).status, 400);
  for (let i = 0; i < 2; i++)
    assert.equal(JSON.parse((await deliver(hook)).body).action, "PILOT_RECEIVED");
  const receipts = await request("api/pilot/receipts", { runId, sessionId, intentId: "pi_test", refundId: "re_test" });
  assert.deepEqual(JSON.parse(receipts.body), { expiry: true, refund: false, dispute: false });
  stage = "restart and free site check";
  run(["pilot", "stop"]);
  await checkFree();
  run(["pilot", "status"], {}, 1);
  run(["pilot", "start"]);
  run(["pilot", "status"]);
  assert.equal((await request("api/wallet", undefined, fan)).status, 200);
  run(["status"]);
  await checkCatalog();
  await checkFree();
  console.log("Both sites passed routing, private sign-in, signed expiry replay and pilot restart checks.");
  stage = "simulated purchase and admission";
  assert.deepEqual(await rehearseSales(), { paid: 1, tickets: 1, refunds: 1, admitted: 1, duplicates: 1 });
}

try {
  await trial();
} catch {
  console.error("Local ticket pilot failed during " + stage + ". Check Docker, the build and the setup tests.");
  process.exitCode = 1;
} finally {
  if (relay) spawnSync("docker", ["rm", "-f", relayName], { env: docker, stdio: "ignore" });
  let clean = true;
  for (const dir of [pilotDir, freeDir]) {
    if (!existsSync(file(dir))) continue;
    try {
      const state = readPrivate(file(dir));
      assert.match(state.project, /^fairfirst-[a-f0-9]{24}$/);
      dockerFor(state, dir)(["down", "-v", "--rmi", "local"]);
      removeBuilds(state.project, docker);
    } catch { clean = false; }
  }
  if (clean) rmSync(root, { recursive: true, force: true });
  else {
    console.error("Check the disposable Docker projects and ticket-pilot temporary directory before retrying.");
    process.exitCode = 1;
  }
}
if (!process.exitCode)
  console.log("Local paid pilot passed. One order, one ticket, one late refund, one admission and one rejected duplicate. Cleanup complete.");
