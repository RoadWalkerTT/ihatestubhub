import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

const random = () => randomBytes(32).toString("hex");
const project = "tickets-smoke-" + random().slice(0, 12);
const password = random();
const env = {
  ...process.env,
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
  compose("up", "--build", "-d");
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
  for (const service of ["api", "web"]) {
    compose("exec", "-T", service, "node", "-e", `
      const assert = require("node:assert/strict");
      assert.equal(process.arch, "x64");
      assert.notEqual(process.getuid(), 0);
      if (process.argv[1] === "web") {
        const privateKeys = /TOKEN|PASSWORD|PEPPER|SECRET|DATABASE_URL|REDIS_URL|PRIVATE_KEY|API_KEY/;
        assert.equal(Object.keys(process.env).some(key => privateKeys.test(key)), false);
      }
    `, service);
  }
  const page = await get("/");
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<html/i);
  const health = await (await get("/api-proxy/health")).json();
  assert.equal(health.dbDriver, "postgres");
  assert.equal(health.coordinator, "redis");
  assert.equal(health.demoSandboxMode, false);
  assert.equal(health.paymentProvider, "mock-psp");
  assert.deepEqual((await (await get("/api-proxy/api/events")).json()).events, []);
  console.log("Web proxy, unseeded PostgreSQL and Redis passed.");

  for (const dependency of ["redis", "postgres"]) {
    compose("stop", dependency);
    await waitForReadiness(503);
    assert.equal((await get("/api-proxy/health")).status, 200);
    compose("start", dependency);
    await waitForReadiness(200);
    console.log(`Readiness detected ${dependency} failure and recovery.`);
  }
} finally {
  compose("down", "-v", "--rmi", "local");
}
