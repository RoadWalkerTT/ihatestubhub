// Read-only lookup service. Only a local process or trusted private TLS
// reverse proxy should reach this port. Never publish the operator CLI.
import { timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { companyHostname, parseManagedRegistry } from "@ihatestubhub/core";
import { lookupPath, readerToken } from "@ihatestubhub/core/registry-client";
import { loopbackOrigin } from "./company-stack.mjs";

export async function startRegistry({ file, tokenFile, port }) {
  if (!file || !isAbsolute(file)) throw new Error("Check the registry path.");
  readerToken(tokenFile);
  let cache;
  function routes() {
    const raw = readFileSync(file, "utf8");
    if (cache?.raw !== raw) {
      const { companies } = parseManagedRegistry(raw);
      const active = new Map();
      for (const { id, host, api, status, expiresAt } of companies)
        if (status === "active") active.set(host, { id, host, api, expiresAt });
      cache = { raw, active };
    }
    return cache.active;
  }
  routes();
  const server = createServer((request, response) => {
    response.setHeader("cache-control", "private, no-store");
    const stop = (status) => response.writeHead(status).end();
    if (request.method !== "GET" || request.url !== lookupPath) return stop(404);
    try {
      const supplied = Buffer.from(request.headers.authorization ?? "");
      const expected = Buffer.from("Bearer " + readerToken(tokenFile));
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return stop(401);
      const reference = request.headers["x-registry-request"];
      const name = request.headers["x-company-host"];
      if (
        typeof reference !== "string" ||
        !/^[0-9a-f-]{36}$/.test(reference) ||
        !name ||
        companyHostname(name) !== name
      )
        return stop(400);
      response.setHeader("x-registry-request", reference);
      const route = routes().get(name);
      if (!route || route.expiresAt <= Date.now()) return stop(421);
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(route));
    } catch {
      stop(503);
    }
  });
  server.requestTimeout = 5000;
  server.headersTimeout = 5000;
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const env = process.env;
    if (process.argv.length !== 2 || env.COMPANY_ROUTES_JSON?.trim() || env.COMPANY_REGISTRY_URL)
      throw new Error();
    const port = env.COMPANY_REGISTRY_PORT ?? "4530";
    loopbackOrigin(port);
    await startRegistry({
      file: env.COMPANY_ROUTES_FILE,
      tokenFile: env.COMPANY_REGISTRY_TOKEN_FILE,
      port: Number(port)
    });
    console.log("Read-only company registry listening on loopback port " + port + ".");
  } catch {
    console.error(
      "Check the private registry, reader token file, service port and environment. See docs/REPLICAS.md."
    );
    process.exitCode = 1;
  }
}
