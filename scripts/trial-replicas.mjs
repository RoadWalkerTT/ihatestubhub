// Two real production web processes. Only the API, DNS proof and certificate
// are fixtures. No default registry or provider credentials are loaded.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseSiteConfig } from "@ihatestubhub/core";
import { lookupPath } from "@ihatestubhub/core/registry-client";
import { administer, companyReady } from "./company-admin.mjs";
import { startRegistry } from "./managed-registry.mjs";
import { startManagedWeb } from "./managed-web.mjs";

const root = mkdtempSync(join(tmpdir(), "company-replicas-"));
const file = join(root, "companies.local.json");
const tokenFile = join(root, "service.registry-token");
const secret = () => randomBytes(32).toString("hex");
const save = (path, token) => writeFileSync(path, token, { mode: 0o600 });
const replicas = [],
  apis = [],
  proofs = new Map();
const run = (...args) =>
  administer(file, args, {
    txt: async (name) => [[proofs.get(name)]],
    expiry: async () => Date.now() + 600000,
    ready: companyReady
  });
async function activate(id, command = "verify") {
  const [name, , proof] = (await run("challenge", id)).split(" ");
  proofs.set(name, proof);
  await run(command, id);
}
async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}
const close = (server) => new Promise((resolve) => server.close(resolve));
const host = (id) => id + ".example.invalid";
const origin = (port) => "http://127.0.0.1:" + port;
const reader = secret();
let registry;
function visit(port, id, path = "/api-proxy/health") {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path,
        agent: false,
        headers: { host: host(id), "x-company-host": host("south"), "x-forwarded-host": host("south") }
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode, body }));
      }
    );
    req.setTimeout(6000, () => req.destroy(new Error("Request timed out.")));
    req.on("error", reject);
    req.end();
  });
}
async function check(id, status, path) {
  await Promise.all(
    replicas.map(async ({ port }) => {
      const response = await visit(port, id, path);
      assert.equal(response.status, status, id + " on port " + port);
      assert.ok(!response.body.includes(reader) && !response.body.includes("fairfirst-site-verification"));
      if (status === 200) {
        if (path) assert.ok(response.body.includes("Venue " + id));
        else assert.equal(JSON.parse(response.body).company, id);
      }
    })
  );
}
try {
  await run("init");
  save(tokenFile, reader);
  let leaked = false;
  for (const id of ["north", "south"]) {
    const api = createServer((req, res) => {
      if (req.headers.authorization || req.headers["x-registry-request"] || req.headers["x-company-host"])
        leaked = true;
      const prefix = "/companies/" + id;
      if (!req.url.startsWith(prefix + "/")) return res.writeHead(421).end();
      const site = req.url === prefix + "/api/site";
      const data = site
        ? { defaults: parseSiteConfig(JSON.stringify({ site: { title: "Venue " + id } })), published: null }
        : { status: "ready", company: id };
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(data));
    });
    apis.push(api);
    await run("register", id, host(id), origin(await listen(api)));
  }
  const options = { file, tokenFile, port: 0 };
  registry = await startRegistry(options);
  options.port = registry.address().port;
  const url = origin(options.port);
  const probe = (key, method = "GET") =>
    fetch(url + lookupPath, {
      method,
      headers: {
        "x-registry-request": randomUUID(),
        "x-company-host": host("north"),
        authorization: "Bearer " + key
      }
    });
  assert.equal((await probe(secret())).status, 401);
  assert.equal((await probe(reader, "POST")).status, 404);
  for (const id of ["a", "b"]) {
    const token = join(root, id + ".registry-token");
    save(token, reader);
    const socket = createServer();
    const port = await listen(socket);
    await close(socket);
    const child = startManagedWeb(
      {
        PATH: process.env.PATH,
        COMPANY_REGISTRY_URL: url,
        COMPANY_REGISTRY_TOKEN_FILE: token,
        MANAGED_WEB_PORT: String(port)
      },
      "ignore"
    );
    replicas.push({ child, port, token });
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) throw new Error("Web process stopped. Run npm run build first.");
      if (await visit(port, "north").catch(() => false)) break;
      await sleep(100);
    }
  }
  await check("north", 421);
  await activate("north");
  const response = await probe(reader);
  assert.equal(response.status, 200);
  assert.deepEqual(Object.keys(await response.json()).sort(), ["api", "expiresAt", "host", "id"]);
  await check("north", 200);
  await check("south", 421);
  await activate("south");
  await check("south", 200);
  await check("north", 200, "/organizer");
  await check("unknown", 421);
  await run("suspend", "north");
  await check("north", 421);
  await check("north", 421, "/organizer");
  await check("south", 200);
  await activate("north", "resume");
  await check("north", 200);
  const valid = readFileSync(file, "utf8");
  const expired = JSON.parse(valid);
  Object.assign(expired.companies[0], { verifiedAt: Date.now() - 10000, expiresAt: Date.now() - 1 });
  save(file, JSON.stringify(expired));
  await check("north", 421);
  await check("south", 200);
  save(file, "{");
  await check("south", 503);
  save(file, valid);
  const rotated = secret();
  save(tokenFile, rotated);
  await check("north", 503);
  for (const { token } of replicas) save(token, rotated);
  await check("north", 200);
  await close(registry);
  await check("north", 503);
  registry = await startRegistry(options);
  await check("north", 200);
  assert.equal(leaked, false);
  console.log(
    "Two replicas passed. Verified isolation, activation, suspension, resumption, expiry, key rotation, outage and recovery without web restarts."
  );
} finally {
  for (const { child } of replicas) {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, "exit");
      child.kill("SIGTERM");
      await exit;
    }
  }
  if (registry?.listening) await close(registry);
  for (const api of apis) await close(api);
  rmSync(root, { recursive: true, force: true });
}
