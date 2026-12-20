import { z } from "zod";

const id = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/);
const hostname = z
  .string()
  .max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
const route = z.strictObject({
  id,
  host: hostname,
  api: z
    .string()
    .max(512)
    .refine((value) => {
      try {
        const url = new URL(value);
        return (
          (url.protocol === "https:" || url.protocol === "http:") &&
          value === url.origin &&
          hostname.safeParse(url.hostname).success
        );
      } catch {
        return false;
      }
    })
});

export function companyId(raw?: string) {
  if (!raw?.trim()) return undefined;
  if (!id.safeParse(raw).success) throw new Error("Invalid COMPANY_ID.");
  return raw;
}

export function sessionCookieName(company?: string) {
  return company ? "fth_session_" + id.parse(company) : "fth_session";
}

type Target = { base: string; company: string };
export function companyPath(value: string) {
  return "/companies/" + id.parse(value);
}

// Only server-owned configuration supplies an API address. Do not echo
// configuration or upstream URLs when reporting invalid routes.
export function parseCompanyRoutes(raw: string) {
  try {
    const entries = z.array(route).min(1).parse(JSON.parse(raw));
    const routes = new Map<string, Target>();
    const ids = new Set<string>();
    const apis = new Set<string>();
    for (const entry of entries) {
      if (routes.has(entry.host) || ids.has(entry.id) || apis.has(entry.api)) throw new Error();
      routes.set(entry.host, { base: entry.api + companyPath(entry.id), company: entry.id });
      ids.add(entry.id);
      apis.add(entry.api);
    }
    return routes as ReadonlyMap<string, Target>;
  } catch {
    throw new Error("Invalid COMPANY_ROUTES_JSON. Check each company ID, hostname and API origin.");
  }
}

export function companyUpstream(routes: ReadonlyMap<string, Target>, host: string | null) {
  // Browser cookies are shared across ports, so one hostname always maps to
  // the same company. Only the Host header participates in selection.
  const match = /^([a-z0-9.-]+)(?::([1-9]\d{0,4}))?$/i.exec(host ?? "");
  if (!match || (match[2] && Number(match[2]) > 65535)) return undefined;
  return routes.get(match[1]!.toLowerCase());
}
