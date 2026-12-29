import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

// A fresh local cluster only. Never run failure injection against a supplied database.
function docker(...args) {
  return execFileSync("docker", args, {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, POSTGRES_PASSWORD: password }
  }).trim();
}

const password = randomBytes(32).toString("hex");
const endpoint = process.env.DOCKER_HOST || docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}");
assert.ok(endpoint.startsWith("unix://"), "Use a local Docker socket for this test.");
const name = "issuance-" + randomBytes(8).toString("hex");
const container = docker("run", "--rm", "-d", "--name", name,
  "--tmpfs", "/var/lib/postgresql/data", "-p", "127.0.0.1::5432",
  "-e", "POSTGRES_PASSWORD", "-e", "POSTGRES_DB=issuance_test", "postgres:17");
try {
  const port = docker("port", container, "5432/tcp").match(/^127\.0\.0\.1:(\d+)$/)?.[1];
  assert.ok(port, "Expected a loopback-only PostgreSQL port.");
  const deadline = Date.now() + 45_000;
  while (true) {
    try {
      docker("exec", container, "pg_isready", "-h", "127.0.0.1", "-U", "postgres", "-d", "issuance_test");
      break;
    } catch {
      if (Date.now() >= deadline) throw new Error("Local PostgreSQL did not become ready.");
      await sleep(400);
    }
  }
  const result = spawnSync("npm", [
    "run", "test", "--workspace=@ihatestubhub/api", "--", "--no-file-parallelism",
    "email-otp.integration.test.ts", "staff.integration.test.ts", "free-events.integration.test.ts",
    "checkout.integration.test.ts", "transfer-recovery.integration.test.ts", "issuance.integration.test.ts"
  ], {
    stdio: "inherit", env: {
      ...process.env, DATABASE_URL: "", ISSUANCE_TEST_PORT: port, ISSUANCE_TEST_PASSWORD: password
    }
  });
  if (result.status !== 0) process.exitCode = 1;
} finally {
  docker("rm", "-f", container);
}
