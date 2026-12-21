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

type Target = { base: string; company: string; expiresAt?: number };
export function companyPath(value: string) {
  return "/companies/" + id.parse(value);
}

function validateUnique(entries: z.infer<typeof route>[]) {
  for (const field of ["id", "host", "api"] as const) {
    if (new Set(entries.map((entry) => entry[field])).size !== entries.length) {
      throw new Error("Duplicate company mapping.");
    }
  }
}

// Only server-owned configuration supplies an API address. Do not echo
// configuration or upstream URLs when reporting invalid routes.
export function parseCompanyRoutes(raw: string) {
  try {
    const entries = z.array(route).min(1).parse(JSON.parse(raw));
    const routes = new Map<string, Target>();
    validateUnique(entries);
    for (const entry of entries) {
      routes.set(entry.host, { base: entry.api + companyPath(entry.id), company: entry.id });
    }
    return routes as ReadonlyMap<string, Target>;
  } catch {
    throw new Error("Invalid COMPANY_ROUTES_JSON. Check each company ID, hostname and API origin.");
  }
}

export function companyHostname(host: string | null) {
  // Browser cookies are shared across ports, so one hostname always maps to
  // the same company. Only the Host header participates in selection.
  const match = /^([a-z0-9.-]+)(?::([1-9]\d{0,4}))?$/i.exec(host ?? "");
  if (!match || (match[2] && Number(match[2]) > 65535)) return undefined;
  const name = match[1]!.toLowerCase();
  return hostname.safeParse(name).success ? name : undefined;
}

export function companyUpstream(routes: ReadonlyMap<string, Target>, host: string | null, now = Date.now()) {
  const name = companyHostname(host);
  if (!name) return undefined;
  const target = routes.get(name);
  if (target?.expiresAt !== undefined && target.expiresAt <= now) return undefined;
  return target;
}

// A managed registry is separate from the legacy trusted list of static routes.
// Pending and suspended entries reserve their names and upstreams without serving traffic.
export const verificationPrefix = "_fairfirst.";
const managed = route.extend({
  host: hostname
    .max(253 - verificationPrefix.length)
    .refine((value) => value.includes(".") && /[a-z]/.test(value.split(".").at(-1)!)),
  challenge: z.string().regex(/^[a-f0-9]{48}$/)
});
const timestamp = z.number().int().positive().max(8_640_000_000_000_000);
// Minimal record returned by the read-only registry service. DNS challenges
// and other administrative fields never leave the operator.
export const resolvedCompany = managed.omit({ challenge: true }).extend({ expiresAt: timestamp });

const managedCompany = z.discriminatedUnion("status", [
  managed.extend({ status: z.literal("pending") }),
  managed.extend({ status: z.literal("suspended") }),
  managed.extend({
    status: z.literal("active"),
    verifiedAt: timestamp,
    expiresAt: timestamp
  })
]);
const registrySchema = z.strictObject({
  version: z.literal(1),
  companies: z.array(managedCompany)
});

export function parseManagedRegistry(raw: string) {
  try {
    const registry = registrySchema.parse(JSON.parse(raw));
    validateUnique(registry.companies);
    for (const entry of registry.companies) {
      if (entry.status === "active" && entry.expiresAt <= entry.verifiedAt) throw new Error();
    }
    return registry;
  } catch {
    throw new Error(
      "Invalid company registry. Check the format and unique company IDs, hosts and API origins."
    );
  }
}

export function managedCompanyRoutes(raw: string) {
  const routes = new Map<string, Target>();
  for (const entry of parseManagedRegistry(raw).companies) {
    if (entry.status !== "active") continue;
    routes.set(entry.host, {
      company: entry.id,
      base: entry.api + companyPath(entry.id),
      expiresAt: entry.expiresAt
    });
  }
  return routes as ReadonlyMap<string, Target>;
}
