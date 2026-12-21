import { FairTicketingConsole } from "@/components/FairTicketingConsole";
import { eventSlug, requestedLocale, type SearchParams } from "@/lib/catalog";
import { LOCALES } from "@/lib/i18n";
import { publicEvents } from "@/lib/public-events";
import { getSiteConfig } from "@/lib/site";

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<SearchParams> };

export async function generateMetadata({ params }: Props) {
  const { site } = await getSiteConfig();
  const slug = eventSlug((await params).slug);
  const [event] = slug ? await publicEvents({ slug, limit: 1, offset: 0 }).catch(() => []) : [];
  if (!event) return { robots: { index: false } };
  const title = [event.name, site.title].filter(Boolean).join(" · ");
  const description = event.venueName + " · " + event.city;
  const url = site.url && new URL("/events/" + encodeURIComponent(event.slug), site.url).href;
  return { title, description, alternates: { canonical: url }, openGraph: { title, description, url } };
}

export default async function EventPage({ params, searchParams }: Props) {
  const [config, { slug }, query] = await Promise.all([getSiteConfig(), params, searchParams]);
  const locale = requestedLocale(query.locale, config.site.locale);
  if (!config.features.marketplace || !eventSlug(slug))
    return <main className="page-container" role="status">{LOCALES[locale].eventUnavailable}</main>;
  // Treat all selections as suggestions. The active site's catalog is authoritative.
  const tierId = typeof query.tier === "string" && /^[\w-]{1,100}$/.test(query.tier) ? query.tier : "";
  const quantity = typeof query.quantity === "string" && /^[1-9]\d{0,2}$/.test(query.quantity)
    ? Number(query.quantity) : 1;
  return <FairTicketingConsole key={slug} config={config} initialLocale={locale} initialEvent={slug}
    initialSelection={{ tierId, quantity }} />;
}
