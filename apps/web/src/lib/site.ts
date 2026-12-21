import { fetchPrivate } from "@ihatestubhub/core/registry-client";
import { cache } from "react";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { parseSiteConfig, SiteConfigSchema } from "@ihatestubhub/core";
import { resolveTarget } from "./upstream";

export const getTarget = cache(async () => {
  const target = await resolveTarget((await headers()).get("host"));
  if (!target) notFound();
  return target;
});

// One request-scoped snapshot supplies layout, metadata, preview and widgets.
// Global SITE_CONFIG_JSON belongs only to a standalone installation.
const snapshot = cache(async () => {
  const { base, company } = await getTarget();
  const standalone = company ? null : parseSiteConfig(process.env.SITE_CONFIG_JSON);
  try {
    const response = await fetchPrivate(base + "/api/site", {
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(3000)
    });
    if (response.ok) {
      const { defaults: remote, published } = await response.json();
      const defaults = standalone ?? SiteConfigSchema.parse(remote);
      return { defaults, config: published ? SiteConfigSchema.parse(published) : defaults };
    }
  } catch {
    // The standalone theme remains usable during upgrades and API recovery.
  }
  if (!standalone) notFound();
  return { defaults: standalone, config: standalone };
});

export async function getDeploymentConfig() {
  return (await snapshot()).defaults;
}
export async function getSiteConfig() {
  return (await snapshot()).config;
}
