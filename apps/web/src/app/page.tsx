import { eventSlug, requestedLocale, type SearchParams } from "@/lib/catalog";
import { getSiteConfig } from "@/lib/site";
import { FairTicketingConsole } from "@/components/FairTicketingConsole";

export default async function HomePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const config = getSiteConfig();
  const { event, locale, checkout } = await searchParams;
  return (
    <FairTicketingConsole
      config={config}
      initialEvent={config.features.marketplace ? eventSlug(event) : null}
      checkoutReturn={config.features.wallet && (checkout === "return" || checkout === "cancel")}
      initialLocale={requestedLocale(locale, config.site.locale)}
    />
  );
}
