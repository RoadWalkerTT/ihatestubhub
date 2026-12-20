import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { companyUpstream, managedCompanyRoutes, parseCompanyRoutes } from "@ihatestubhub/core";

let registry: { managed: boolean; raw: string; routes: ReturnType<typeof parseCompanyRoutes> } | undefined;

export function resolveTarget(host: string | null) {
  const staticRoutes = process.env.COMPANY_ROUTES_JSON?.trim();
  const file = process.env.COMPANY_ROUTES_FILE;
  if (file || staticRoutes) {
    if (file && (staticRoutes || !isAbsolute(file))) throw new Error("Invalid company registry settings.");
    // Direct browser endpoints would bypass the tenant-aware proxy. Require
    // a same-origin build and never fall back to a global API in this mode.
    if (process.env.NEXT_PUBLIC_API_BASE_URL?.trim())
      throw new Error("Company routing requires the web proxy.");
    // The operator replaces a small local file atomically. Check every request
    // so a suspension takes effect without restarting the web service.
    const managed = !!file;
    let raw: string;
    try {
      raw = file ? readFileSync(file, "utf8") : staticRoutes!;
    } catch {
      throw new Error("Company registry unavailable.");
    }
    if (registry?.raw !== raw || registry.managed !== managed) {
      registry = { raw, managed, routes: managed ? managedCompanyRoutes(raw) : parseCompanyRoutes(raw) };
    }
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
