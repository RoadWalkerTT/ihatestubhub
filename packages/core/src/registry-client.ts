// Server-only entry point. Never include the reader credential in a browser bundle.
import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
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
    const response = await fetch(endpoint + lookupPath, options);
    if (response.headers.get("x-registry-request") !== requestId) throw new Error();
    if (response.status === 421) return null;
    if (response.status !== 200) throw new Error();
    const row = resolvedCompany.parse(await response.json());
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
