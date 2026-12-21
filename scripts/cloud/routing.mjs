// Local transport rehearsal for the scoped cloud APIs. All listeners bind
// to loopback. A disposable trust store is used only by this trial's clients.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer, get } from "node:https";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { companyPath } from "@ihatestubhub/core";
import { portNumber } from "../install-fixture.mjs";
import { visit } from "../load/metrics.mjs";
import { startRegistry } from "../managed-registry.mjs";
import { webOptions } from "../managed-web.mjs";
import { ids } from "./fixture.mjs";

const local = "127.0.0.1";
const name = id => id + ".private.invalid";
const host = id => id + ".example.invalid";
const save = (file, data) => writeFileSync(file, data, { mode: 0o600, flag: "wx" });

async function close(server) {
  if (!server?.listening) return;
  const done = once(server, "close");
  server.close();
  server.closeAllConnections();
  await done;
}

function issue(root, id, label = id) {
  const key = join(root, label + ".key");
  const cert = join(root, label + ".pem");
  // The renewed leaf has a different subject and key but retains the DNS SAN.
  execFileSync("openssl", [
    "req", "-x509", "-nodes", "-newkey", "rsa:2048", "-days", "1",
    "-subj", "/CN=" + name(label), "-addext", "subjectAltName=DNS:" + name(id),
    "-keyout", key, "-out", cert
  ], { stdio: "pipe" });
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

async function ingress(tls, id, destination, cleanup, observe) {
  const server = createServer(tls, (req, res) => {
    const port = destination();
    if (!port) return res.writeHead(503).end();
    observe(req.headers);
    const upstream = request({
      hostname: local, port, path: req.url, method: req.method, headers: req.headers,
      signal: AbortSignal.timeout(5000)
    }, response => {
      res.writeHead(response.statusCode, response.headers);
      response.pipe(res);
    });
    upstream.on("error", () => res.headersSent ? res.destroy() : res.writeHead(503).end());
    req.pipe(upstream);
  });
  cleanup.push(() => close(server));
  server.listen(0, local);
  await once(server, "listening");
  return { server, url: "https://" + name(id) + ":" + server.address().port };
}

async function replica(root, index, url, reader, trust, cleanup) {
  const token = join(root, "web-" + index + ".registry-token");
  save(token, reader);
  const port = await portNumber();
  const { args, env } = webOptions({
    PATH: process.env.PATH, COMPANY_REGISTRY_URL: url,
    COMPANY_REGISTRY_TOKEN_FILE: token, MANAGED_WEB_PORT: String(port)
  });
  const dns = new URL("./routing-dns.mjs", import.meta.url).href;
  const child = spawn(process.execPath, ["--import", dns, ...args], {
    env: { ...env, NODE_EXTRA_CA_CERTS: trust }, stdio: "ignore"
  });
  cleanup.push(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const done = once(child, "exit");
    child.kill("SIGTERM");
    await done;
  });
  for (let i = 0; i < 100 && child.exitCode === null; i++) {
    const result = await visit(port, host("unknown"), "/api-proxy/ready").catch(() => null);
    if (result?.status === 421) return port;
    await sleep(100);
  }
  throw new Error("Private registry unavailable from the web replica. Check the production web build.");
}

export async function privateRoutes(root, cleanup) {
  const reader = randomBytes(32).toString("hex");
  const tokenFile = join(root, "operator.registry-token");
  save(tokenFile, reader);
  const keys = Object.fromEntries([...ids, "registry"].map(id => [id, issue(root, id)]));
  const renewed = issue(root, "north", "renewed");
  const trust = join(root, "trust.pem");
  const ca = [...Object.values(keys), renewed].map(pair => pair.cert);
  save(trust, Buffer.concat(ca));
  let leaked = false;
  const services = {};
  const upstreamPorts = {};
  function attach(origins) {
    for (const id of Object.keys(origins)) {
      assert.ok(ids.includes(id));
      const origin = new URL(origins[id]);
      assert.ok(origin.port && origins[id] === "http://" + local + ":" + origin.port);
      upstreamPorts[id] = origin.port;
    }
  }
  for (const id of ids) {
    services[id] = await ingress(keys[id], id, () => upstreamPorts[id], cleanup, headers => {
      if (headers.authorization === "Bearer " + reader || headers["x-registry-request"] ||
          headers["x-company-host"]) leaked = true;
    });
  }
  const apis = Object.fromEntries(ids.map(id => [id, services[id].url]));

  async function ready({ api, id }) {
    if (!Object.values(apis).includes(api)) return false;
    return new Promise((resolve, reject) => {
      const req = get(api + companyPath(id) + "/ready", {
        ca, agent: false, signal: AbortSignal.timeout(5000),
        lookup: (_, options, done) => options.all
          ? done(null, [{ address: local, family: 4 }]) : done(null, local, 4)
      }, async res => {
        try {
          let body = "";
          for await (const chunk of res) body += chunk;
          resolve(res.statusCode === 200 && JSON.parse(body).status === "ready");
        } catch (error) { reject(error); }
      });
      req.on("error", reject);
    });
  }

  async function verify(file, run) {
    const options = { file, tokenFile, port: 0 };
    let registry = await startRegistry(options);
    cleanup.push(() => close(registry));
    options.port = registry.address().port;
    const { url } = await ingress(keys.registry, "registry", () => options.port, cleanup, headers => {
      if (headers.cookie || headers.authorization !== "Bearer " + reader) leaked = true;
    });
    const ports = [];
    for (const i of [1, 2]) ports.push(await replica(root, i, url, reader, trust, cleanup));
    async function check(id, expected, path = "/api-proxy/api/site") {
      for (const port of ports) {
        const other = host(id === "north" ? "south" : "north");
        const { status, text } = await visit(port, host(id), path, {
          token: "browser-fixture",
          headers: { cookie: "browser=fixture", "x-forwarded-host": other, "x-company-host": other }
        });
        assert.equal(status, expected);
        assert.ok(!text.includes(reader) && !text.includes("fairfirst-site-verification"));
        if (status === 200) assert.equal(JSON.parse(text).defaults.site.title, "Venue " + id);
      }
    }

    for (const id of ids) {
      const other = id === "north" ? "south" : "north";
      assert.equal(await ready({ id, api: apis[other] }), false);
      await check(id, 200);
      await check(id, 400, "/api-proxy/companies/" + other + "/api/site");
    }
    await check("unknown", 421);
    // Force new handshakes to check both the reader's API probe and the web
    // clients reject another company's trusted certificate on this endpoint.
    services.north.server.setSecureContext(keys.south);
    services.north.server.closeAllConnections();
    const probe = () => ready({ id: "north", api: apis.north });
    await assert.rejects(probe(), { code: "ERR_TLS_CERT_ALTNAME_INVALID" });
    await check("north", 502);
    await check("south", 200);
    services.north.server.setSecureContext(renewed);
    services.north.server.closeAllConnections();
    assert.equal(await probe(), true);
    await run("suspend", "south");
    await check("south", 421);
    await check("north", 200);
    await close(registry);
    for (const id of ids) await check(id, 503);
    registry = await startRegistry(options);
    await check("south", 421);
    await check("north", 200);
    await check("west", 200);
    assert.equal(leaked, false);
    return { replicas: ports.length, scopedApis: ids.length, rotatedCertificate: true, registryRecovered: true };
  }
  return { apis, attach, ready, verify };
}
