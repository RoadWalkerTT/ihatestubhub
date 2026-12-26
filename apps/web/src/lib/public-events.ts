import { fetchPrivate } from "@ihatestubhub/core/registry-client";
import { getCurrencySpec, SUPPORTED_CURRENCIES } from "@ihatestubhub/core";
import type { EventRecord } from "./api";
import { eventSlug, marketEvents, type SearchParams } from "./catalog";
import { getSiteConfig, getTarget } from "./site";

export function catalogQuery({ event, limit, offset }: SearchParams) {
  const slug = eventSlug(event);
  if (event !== undefined && !slug) return null;
  if (limit !== undefined && (typeof limit !== "string" || !/^(?:[1-9]|1\d|20)$/.test(limit))) return null;
  if (offset !== undefined && (typeof offset !== "string" || !/^\d+$/.test(offset) || !Number.isSafeInteger(Number(offset)))) return null;
  return { slug, limit: Number(limit ?? 6), offset: Number(offset ?? 0) };
}

export async function publicEvents(query: NonNullable<ReturnType<typeof catalogQuery>>, withTiers = false) {
  const { features, eventArtwork } = await getSiteConfig();
  if (!features.marketplace) return [];

  // Intentionally independent of the proxy. Never forward cookies, bearer
  // credentials, query strings or upstream headers across this boundary.
  const { base } = await getTarget();
  const response = await fetchPrivate(`${base}/api/events`, {
    cache: "no-store", credentials: "omit", redirect: "error", signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw new Error("Catalog unavailable");
  const { events }: { events: EventRecord[] } = await response.json();
  const now = Date.now();
  return marketEvents(events, features, now)
    .filter(event =>
      Date.parse(event.startsAt) > now && eventSlug(event.slug) &&
      SUPPORTED_CURRENCIES.some(code => code === event.currency.toUpperCase()) &&
      (query.slug === null || event.slug === query.slug)
    )
    .slice(query.offset, query.offset + query.limit)
    .map(event => ({
      slug: event.slug,
      name: event.name,
      venueName: event.venueName,
      city: event.city,
      startsAt: event.startsAt,
      currency: event.currency.toUpperCase(),
      priceFromMinor: Math.min(...event.tiers.map(tier => tier.faceValueCents)),
      decimals: getCurrencySpec(event.currency).decimals,
      entry: event.allocation === "DIRECT" ? "direct" as const : event.lotteryStatus === "DRAWN" ? "waitlist" as const : "lottery" as const,
      ...(withTiers && {
        timeZone: event.timeZone ?? null,
        limit: event.lotteryStatus === "DRAWN" ? 1 : event.policyConfig.maxTicketsPerIdentity,
        tiers: event.tiers.map(tier => ({
          id: tier.id, name: tier.name, priceMinor: tier.faceValueCents,
          available: event.allocation === "DIRECT"
            ? Math.max(0, tier.totalCapacity - tier.allocatedCount - (tier.heldCount ?? 0)) : null
        }))
      }),
      artwork: Object.hasOwn(eventArtwork, event.slug) ? eventArtwork[event.slug] : null
    }));
}
