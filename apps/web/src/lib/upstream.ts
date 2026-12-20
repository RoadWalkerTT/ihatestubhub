import { companyUpstream, parseCompanyRoutes } from "@ihatestubhub/core";

let registry: { raw: string; routes: ReturnType<typeof parseCompanyRoutes> } | undefined;

export function resolveTarget(host: string | null) {
  const raw = process.env.COMPANY_ROUTES_JSON;
  if (raw?.trim()) {
    // Direct browser endpoints would bypass the tenant-aware proxy. Require
    // a same-origin build and never fall back to a global API in this mode.
    if (process.env.NEXT_PUBLIC_API_BASE_URL?.trim())
      throw new Error("Company routing requires the web proxy.");
    if (registry?.raw !== raw) registry = { raw, routes: parseCompanyRoutes(raw) };
    return companyUpstream(registry.routes, host) ?? null;
  }
  return { base: singleCompanyBase(), company: undefined };
}

function singleCompanyBase(): string {
  const raw = (
    process.env.API_INTERNAL_URL?.trim() ||
    process.env.NEXT_PUBLIC_API_BASE_URL?.trim() ||
    "http://localhost:4000"
  ).replace(/\/$/, "");

  // Support bare host:port injected by Render Blueprint `fromService.property: hostport`
  if (!/^https?:\/\//i.test(raw)) {
    return `http://${raw}`;
  }
  return raw;
}
