import { exchangeCloseTimeMs, type SiteConfig } from "@ihatestubhub/core";
import type { EventRecord } from "./api";
import { LOCALES, type LocaleKey } from "./i18n";

export type SearchParams = Record<string, string | string[] | undefined>;

export function requestedLocale(value: SearchParams[string], fallback: LocaleKey): LocaleKey {
  return typeof value === "string" && Object.hasOwn(LOCALES, value) ? value as LocaleKey : fallback;
}

export function eventSlug(value: SearchParams[string]): string | null {
  return typeof value === "string" && value.trim() && value.length <= 160 ? value : null;
}

export function resaleTier(tier: EventRecord["tiers"][number]) {
  return tier.faceValueCents > 0 && tier.allocatedCount >= tier.totalCapacity;
}

export function marketDeadline(event: EventRecord) {
  const exchange = event.allocation === "DIRECT" ? event.tiers.some(resaleTier) : event.lotteryStatus === "DRAWN";
  return exchange ? exchangeCloseTimeMs(new Date(event.startsAt), event.policyConfig) : Date.parse(event.startsAt);
}

// Wallet and gate views still need all events, including past events.
export function marketEvents(
  events: EventRecord[], features: SiteConfig["features"], now = Date.now(), selectedSlug: string | null = null
) {
  if (!features.marketplace) return [];
  return events.filter(event =>
    (event.allocation === "DIRECT" ? features.wallet
      : event.lotteryStatus === "DRAWN" || (features.lottery && event.lotteryStatus === "OPEN")) &&
    // Keep an open review in place so the fan hears the closing notice and can go back.
    event.tiers.length > 0 && (event.slug === selectedSlug || now < marketDeadline(event))
  );
}
