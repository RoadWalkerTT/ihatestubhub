import { eventSlug, requestedLocale, type SearchParams } from "@/lib/catalog";
import { getSiteConfig } from "@/lib/site";
import { FairTicketingConsole } from "@/components/FairTicketingConsole";

export default async function HomePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const config = await getSiteConfig();
  const { event, locale } = await searchParams;
  return (
    <FairTicketingConsole
      config={config}
      initialEvent={config.features.marketplace ? eventSlug(event) : null}
      initialLocale={requestedLocale(locale, config.site.locale)}
    />
  );
}
