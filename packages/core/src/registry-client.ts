// Server-only entry point. Never include the reader credential in a browser bundle.
import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { get } from "node:http";
import { isAbsolute } from "node:path";
import { companyHostname, companyPath, resolvedCompany } from "./company.js";

export const lookupPath = "/v1/route";

export function readerToken(path?: string) {
  try {
    if (!path || !isAbsolute(path)) throw new Error();
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.mode & 0o077 || stat.size > 66) throw new Error();
    const value = readFileSync(path, "utf8").trim();
    if (!/^[a-f0-9]{64}$/.test(value)) throw new Error();
    return value;
  } catch {
    throw new Error("Check the private registry reader token file and permissions.");
  }
}

export function registryOrigin(value?: string) {
  const url = value && URL.parse(value);
  if (
    !url ||
    url.origin !== value ||
    !(url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port))
  )
    throw new Error("Use a private HTTPS registry origin or a loopback HTTP origin with a port.");
  return url.origin;
}

// Bursts from multiple web replicas can otherwise open hundreds of simultaneous
// connections to one private listener. Bound requests awaiting headers separately
// by origin. Never share results, cache authorization, or retry a write.
const pending = new Map<string, { active: number; queue: Set<() => void> }>();

export function fetchPrivate(url: string, init: RequestInit) {
  return withCapacity(new URL(url).origin, init.signal, () => fetch(url, init));
}

async function withCapacity<T>(origin: string, signal: AbortSignal | null | undefined, run: () => Promise<T>) {
  const pool = pending.get(origin) ?? { active: 0, queue: new Set<() => void>() };
  pending.set(origin, pool);
  if (pool.active < 24) {
    pool.active++;
  } else {
    if (pool.queue.size >= 1024) throw new Error("Upstream busy.");
    await new Promise<void>((resolve, reject) => {
      const start = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        pool.queue.delete(start);
        reject(new Error("Upstream busy."));
      }, 3000);
      pool.queue.add(start);
    });
  }
  try {
    signal?.throwIfAborted();
    return await run();
  } finally {
    const next = pool.queue.values().next().value;
    if (next) {
      pool.queue.delete(next);
      next();
    } else if (--pool.active === 0) {
      pending.delete(origin);
    }
  }
}

// The local reader returns one small JSON object per request. Use the Node
// loopback transport directly, outside the web framework's fetch pipeline.
// Never follow redirects or reuse a route decision between requests.
function localLookup(origin: string, options: { headers: Record<string, string>; signal: AbortSignal }) {
  return withCapacity(origin, options.signal, () => new Promise<unknown>((resolve, reject) => {
    const req = get(origin + lookupPath, {
      signal: options.signal, headers: { ...options.headers, "cache-control": "no-store" }
    }, response => {
      response.on("error", reject);
      if (response.headers["x-registry-request"] !== options.headers["x-registry-request"] ||
          (response.statusCode !== 200 && response.statusCode !== 421)) {
        response.destroy();
        reject(new Error("Invalid registry reply."));
        return;
      }
      let body = "";
      response.setEncoding("utf8");
      response.on("data", chunk => {
        body += chunk;
        if (body.length > 16384) response.destroy(new Error("Registry reply too large."));
      });
      response.on("end", () => {
        try {
          resolve(response.statusCode === 421 ? undefined : JSON.parse(body));
        } catch (error) {
          reject(error);
        }
      });
    });
    req.on("error", reject);
  }));
}

export async function lookupCompany(
  host: string | null,
  origin?: string,
  tokenFile?: string,
  webPort?: string
) {
  const name = companyHostname(host);
  if (!name) return null;
  const endpoint = registryOrigin(origin);
  const local = "http://127.0.0.1:" + webPort;
  if (endpoint === local) throw new Error("The registry and web server must use separate ports.");
  const requestId = randomUUID();
  try {
    // Do not forward browser credentials or accept reused responses. A new
    // lookup must see an emergency suspension even when the hostname is unchanged.
    const options = {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
      signal: AbortSignal.timeout(3000),
      headers: {
        authorization: "Bearer " + readerToken(tokenFile),
        "x-company-host": name,
        "x-registry-request": requestId
      }
    } as const;
    let data: unknown;
    if (endpoint.startsWith("http://127.0.0.1:")) {
      data = await localLookup(endpoint, options);
      if (data === undefined) return null;
    } else {
      const response = await fetchPrivate(endpoint + lookupPath, options);
      if (response.headers.get("x-registry-request") !== requestId) throw new Error();
      if (response.status === 421) return null;
      if (response.status !== 200) throw new Error();
      data = await response.json();
    }
    const row = resolvedCompany.parse(data);
    if (row.host !== name || row.api === endpoint || row.api === local) throw new Error();
    // A remote web process cannot use the operator's loopback API.
    const api = new URL(row.api);
    if (
      endpoint.startsWith("https:") &&
      (api.protocol !== "https:" || /^(127\.|localhost$)/.test(api.hostname))
    )
      throw new Error();
    if (row.expiresAt <= Date.now()) return null;
    return { base: row.api + companyPath(row.id), company: row.id, expiresAt: row.expiresAt };
  } catch {
    throw new Error("Private company registry unavailable.");
  }
}
