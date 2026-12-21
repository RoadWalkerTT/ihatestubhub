// Loopback-only infrastructure for the rehearsal. No operator paths, routes
// or database URLs come from the caller.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { chmodSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { administer, companyReady } from "../company-admin.mjs";
import { dockerFor, openState, readPrivate, sql, writePrivate } from "../company-stack.mjs";
import { inventory } from "../hosting-migration.mjs";
import { visit } from "../load/metrics.mjs";
import { startRegistry } from "../managed-registry.mjs";
import { startManagedWeb } from "../managed-web.mjs";
import { digest, seal, unseal, writeTransfer } from "../move-package.mjs";

const loopback = "127.0.0.1";
const secret = () => randomBytes(32).toString("hex");
const host = id => id + ".example.invalid";
export const ids = ["north", "south"];

async function port() {
  const socket = createServer().listen(0, loopback);
  await once(socket, "listening");
  const value = socket.address().port;
  const done = once(socket, "close");
  socket.close();
  await done;
  return value;
}

export function operator(root, cleanup) {
  const state = join(root, "state");
  const file = join(root, "routes", "companies.local.json");
  for (const folder of [state, dirname(file)]) mkdirSync(folder, { recursive: true, mode: 0o700 });
  process.env.COMPANY_STATE_DIR = state;
  const proofs = new Map();
  const checks = {
    txt: async name => [[proofs.get(name)]],
    expiry: async () => Date.now() + 86400000,
    ready: companyReady
  };
  const run = (...args) => administer(file, args, checks);
  async function activate(id, command) {
    const [name, , value] = (await run("challenge", id)).split(" ");
    proofs.set(name, value);
    await run(command, id);
  }
  const directory = id => join(state, id);
  const entry = id => readPrivate(file).companies.find(row => row.id === id);
  const instance = id => openState(directory(id), entry(id), false);
  function track(id, project) {
    const current = instance(id);
    assert.ok(current.project === project);
    const compose = dockerFor(current, directory(id));
    cleanup.push(() => compose(["down", "--volumes", "--rmi", "local"]));
  }
  async function provision(id) {
    const dir = directory(id);
    mkdirSync(dir, { mode: 0o700 });
    writePrivate(join(dir, "settings.private.json"), { ORGANIZER_EMAIL: id + "@example.invalid" });
    writePrivate(join(dir, "site.local.json"), { site: { title: "Venue " + id } });
    const api = "http://" + loopback + ":" + await port();
    // Register cleanup even if an initial build fails before registration.
    const current = openState(dir, { id, host: host(id), api }, true);
    const compose = dockerFor(current, dir);
    cleanup.push(() => compose(["down", "--volumes", "--rmi", "local"]));
    await run("provision", id, host(id), new URL(api).port);
    await activate(id, "verify");
    return current.project;
  }
  function site(id) {
    const current = instance(id);
    const compose = dockerFor(current, directory(id));
    return {
      id,
      sql: query => sql(compose, current.current, query),
      fingerprint: () => digest(inventory(compose, current.current, true)),
      assertStorageOnly: () => assert.equal(compose(["ps", "--all", "--services"]), "postgres"),
      async call(path, { token, body, expected = 200 } = {}) {
        const response = await fetch(current.api + "/companies/" + id + path, {
          method: body === undefined ? "GET" : "POST",
          headers: { "content-type": "application/json", ...(token && { authorization: "Bearer " + token }) },
          body: JSON.stringify(body), signal: AbortSignal.timeout(10000), redirect: "error"
        });
        assert.ok([expected].flat().includes(response.status), "Unexpected API response " + response.status);
        return response.status === 204 ? null : response.json();
      }
    };
  }
  return { root, state, file, run, activate, site, provision, track };
}

export async function website({ file, root }, cleanup) {
  const tokenFile = join(root, "read.registry-token");
  writeTransfer(tokenFile, secret());
  const reader = await startRegistry({ file, tokenFile, port: 0 });
  cleanup.push(async () => {
    const done = once(reader, "close");
    reader.close();
    reader.closeAllConnections();
    await done;
  });
  const web = await port();
  const child = startManagedWeb({
    PATH: process.env.PATH, COMPANY_REGISTRY_URL: "http://" + loopback + ":" + reader.address().port,
    COMPANY_REGISTRY_TOKEN_FILE: tokenFile, MANAGED_WEB_PORT: String(web)
  }, "ignore");
  cleanup.push(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const done = once(child, "exit");
    child.kill("SIGTERM");
    await done;
  });
  for (let i = 0; i < 100 && child.exitCode === null; i++) {
    const response = await visit(web, host("unknown"), "/api-proxy/ready").catch(() => null);
    if (response?.status === 421) return async (id, status) => {
      const result = await visit(web, host(id), "/api-proxy/api/site");
      assert.equal(result.status, status);
      if (status === 200) assert.equal(JSON.parse(result.text).defaults.site.title, "Venue " + id);
    };
    await sleep(100);
  }
  throw new Error("Web process unavailable.");
}

// A small encrypted fixture, not a general archive extractor. The manifest of
// permitted destinations and the wrapping key stay outside the failed host.
export function protect(source, keys, vault) {
  const paths = ["routes/companies.local.json"];
  for (const id of ids) {
    const key = keys[id];
    const head = readPrivate(join(source.state, id, "billing-head.private.json"));
    assert.match(key, /^[a-f0-9]{24}$/);
    assert.match(head, /^[a-f0-9]{64}$/);
    for (const name of [
      "instance.private.json", "settings.private.json", "site.local.json", "hosting/account.json",
      "billing-head.private.json", "billing-" + head + ".private.json",
      key + ".dump", key + ".dump.json", key + ".checkpoint.private.json"
    ]) paths.push("state/" + id + "/" + name);
  }
  for (const name of readdirSync(source.state)) {
    if (/^receipt-[a-f0-9]{64}\.private\.json$/.test(name)) paths.push("state/" + name);
  }
  const request = { purpose: "operator-rehearsal", key: secret() };
  const plain = join(source.root, "fixture.private.json");
  const bytes = JSON.stringify(paths.map(name => readFileSync(join(source.root, name), "base64")));
  writeTransfer(plain, bytes);
  writeTransfer(vault, seal(request, { paths }, plain, digest(bytes)));
  rmSync(plain);
  return replacement => {
    const { metadata, dump } = unseal(request, vault);
    assert.deepEqual(metadata.paths, paths);
    const contents = JSON.parse(dump.toString());
    assert.equal(contents.length, paths.length);
    paths.forEach((name, i) => {
      const path = join(replacement.root, i === 0 ? "saved.private.json" : name);
      mkdirSync(dirname(path), { mode: 0o700, recursive: true });
      const account = name.endsWith("/hosting/account.json");
      writeFileSync(path, Buffer.from(contents[i], "base64"), { flag: "wx", mode: 0o600 });
      if (account) {
        chmodSync(dirname(path), 0o755);
        chmodSync(path, 0o644);
      }
    });
    return join(replacement.root, "saved.private.json");
  };
}
