import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { checkScope, localDocker, sql } from "../company-stack.mjs";
import { ids } from "./fixture.mjs";

const secret = () => randomBytes(32).toString("hex");

async function deploy(input, cleanup) {
  const { company_id: id, site_config_json, payment_provider } = input;
  assert.ok(ids.includes(id) && payment_provider === "mock");
  const project = "ticket-cloud-" + secret().slice(0, 24);
  const password = secret();
  const cachePassword = secret();
  const env = {
    ...localDocker(),
    COMPANY_ID: id,
    COMPANY_PORT: "0",
    SITE_CONFIG_JSON: site_config_json,
    PAYMENT_PROVIDER: payment_provider,
    POSTGRES_PASSWORD: password,
    DATABASE_URL: "postgres://postgres:" + password + "@postgres:5432/postgres",
    REDIS_PASSWORD: cachePassword,
    REDIS_URL: "redis://:" + cachePassword + "@redis:6379",
    IDENTITY_PEPPER: secret(),
    STRIPE_WEBHOOK_SECRET: secret(),
    EXTERNAL_ISSUER_WEBHOOK_SECRET: secret()
  };
  function docker(args, options) {
    try {
      return execFileSync("docker", args, {
        env, timeout: 300000, encoding: "utf8", stdio: "pipe", ...options
      }).trim();
    } catch {
      // Compose output and SQL can contain private settings.
      const step = args[0] === "compose" ? "compose " + args[7] : args[0];
      throw new Error("Cloud trial Docker step failed (" + step + ").");
    }
  }
  const compose = (args, options) => docker([
    "compose", "--env-file", "/dev/null", "-p", project, "-f", "deploy/compose.cloud-trial.yml", ...args
  ], options);
  cleanup.push(() => compose(["down", "--volumes", "--rmi", "local"]));
  compose(["build", "--quiet", "api"]);
  const up = () => compose(["up", "--no-build", "-d", "--wait", "--wait-timeout", "90"]);
  up();
  const marker = randomBytes(16).toString("hex");
  sql(compose, "postgres", `INSERT INTO site_state (id, revision, draft)
    VALUES (1, 1, '{"site":{"title":"${marker}"}}')`);

  async function inspect() {
    const filter = ["--filter", "label=com.docker.compose.project=" + project];
    const ids = docker(["ps", "-aq", ...filter]).split(/\s+/).sort();
    assert.equal(ids.length, 3);
    const containers = docker(["inspect", "--format", "{{.Id}} {{.State.StartedAt}} {{.RestartCount}}", ...ids]);
    const network = docker(["network", "ls", "-q", ...filter]);
    assert.match(network, /^[a-f0-9]+$/);
    const volume = docker(["volume", "ls", "-q", ...filter]);
    assert.equal(volume, project + "_company_data");
    const created = docker(["volume", "inspect", "--format", "{{.CreatedAt}}", volume]);
    checkScope(compose, "postgres", id);
    const draft = sql(compose, "postgres", "SELECT draft->'site'->>'title' FROM site_state WHERE id=1 AND revision=1");
    assert.ok(draft === marker);
    const address = compose(["port", "api", "4000"]);
    assert.match(address, /^127\.0\.0\.1:[1-9]\d*$/);
    const origin = "http://" + address;
    const other = id === "north" ? "south" : "north";
    for (const [path, status] of [
      ["/companies/" + id + "/ready", 200],
      ["/companies/" + other + "/ready", 404],
      ["/companies/" + other + "/api/site", 404],
      ["/api/site", 404]
    ]) {
      const res = await fetch(origin + path, { redirect: "error", signal: AbortSignal.timeout(5000) });
      await res.body?.cancel();
      assert.equal(res.status, status);
    }
    return { origin, containers, network, volume, created };
  }
  const before = await inspect();
  return {
    ...before,
    async repeat() {
      up();
      assert.deepEqual(await inspect(), before);
    }
  };
}

export async function localStacks(inputs, cleanup) {
  const stacks = [];
  for (const id of ids) stacks.push(await deploy(inputs[id], cleanup));
  const count = stacks.length;
  for (const key of ["origin", "network", "volume"])
    assert.equal(new Set(stacks.map(row => row[key])).size, count);
  return {
    origins: Object.fromEntries(ids.map((id, i) => [id, stacks[i].origin])),
    async repeat() {
      for (const stack of stacks) await stack.repeat();
      return {
        companies: count, containers: 3 * count, networks: count, volumes: count,
        preservedDrafts: count, restarts: 0
      };
    }
  };
}
