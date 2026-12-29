import type { SiteConfig } from "@ihatestubhub/core";
import type { EventRecord } from "./api";
import { LOCALES, type LocaleKey } from "./i18n";

export type SearchParams = Record<string, string | string[] | undefined>;

export function requestedLocale(value: SearchParams[string], fallback: LocaleKey): LocaleKey {
  return typeof value === "string" && Object.hasOwn(LOCALES, value) ? value as LocaleKey : fallback;
}

export function eventSlug(value: SearchParams[string]): string | null {
  return typeof value === "string" && value.trim() && value.length <= 160 ? value : null;
}

// Keep links, event cards and the public catalog in sync. Wallet and gate views
// still need all events, including past events and already-issued tickets.
export function marketEvents(events: EventRecord[], features: SiteConfig["features"]) {
  if (!features.marketplace) return [];
  return events.filter(event =>
    event.publicationStatus !== "DRAFT" &&
    (event.freeAdmission || event.paidAdmission
      ? features.wallet && (event.allocationMode === "DIRECT" || features.lottery)
      : event.lotteryStatus === "DRAWN" || (features.lottery && event.lotteryStatus === "OPEN")) &&
    event.tiers.length > 0
  );
}
