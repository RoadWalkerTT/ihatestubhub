import type { Metadata } from "next";
import { formatMinorUnits } from "@ihatestubhub/core";
import { ChevronRightIcon, TicketIcon } from "@/components/Icons";
import { requestedLocale, type SearchParams } from "@/lib/catalog";
import { messagesFor } from "@/lib/operations-messages";
import { LOCALES } from "@/lib/i18n";
import { catalogQuery, publicEvents } from "@/lib/public-events";
import { getSiteConfig } from "@/lib/site";
import { Retry, WidgetFrame } from "./WidgetFrame";
import { venueFormatter } from "@/lib/venue-time";
import styles from "./widget.module.css";

export const metadata: Metadata = { robots: { index: false, follow: false } };

function EventDate({ startsAt, locale, zone }: { startsAt: string; locale: string; zone?: string | null }) {
  const formatter = venueFormatter(locale, zone, { month: "short", day: "numeric", year: "numeric" });
  const parts = formatter.formatToParts(new Date(startsAt));
  return (
    <time dateTime={startsAt}>
      <span>{parts.find(part => part.type === "month")?.value}</span>
      <strong>{parts.find(part => part.type === "day")?.value}</strong>
      <span>{parts.find(part => part.type === "year")?.value}</span>
    </time>
  );
}

export default async function EmbedPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const { site } = await getSiteConfig();
  const locale = requestedLocale(params.locale, site.locale);
  const t = LOCALES[locale];
  const query = catalogQuery(params);
  const button = params.layout === "button";
  const valid = query && (params.layout === undefined || (button && query.slug));
  const events = valid ? await publicEvents(query, true).catch(() => null) : [];
  const brand = site.title ?? "FairFirst Tickets";
  const link = (slug: string) => "/?" + new URLSearchParams({ event: slug, locale });
  const unavailable = !valid || query?.slug ? t.eventUnavailable : t.noEvents;

  return (
    <WidgetFrame className={styles.widget} locale={locale}>
      {!events || events.length === 0 ? (
        <div className={styles.notice} role="status">
          {events ? unavailable : (
            <>
              {t.loadEventsError}
              <Retry label={t.retry} />
            </>
          )}
        </div>
      ) : button ? (
        <a className={styles.button} href={link(events[0].slug)} target="_blank" rel="noopener noreferrer">
          <TicketIcon /> {t.viewDetailsBtn} · {events[0].name} <ChevronRightIcon />
        </a>
      ) : (
        <section className={styles.panel}>
          <header className={styles.header}>
            {site.logo
              ? <img alt="" src={site.logo} referrerPolicy="no-referrer" />
              : <TicketIcon size={23} />}
            <h1>{query?.slug ? brand : t.upcomingEvents}</h1>
            {!query?.slug && <span>{brand}</span>}
          </header>
          <ul className={styles.list}>
            {events.map(event => (
              <li key={event.slug}>
                <a className={styles.row} href={link(event.slug)} target="_blank" rel="noopener noreferrer">
                  <EventDate startsAt={event.startsAt} zone={event.timeZone} locale={t.intlLocale} />
                  {event.artwork && <img className={styles.art} alt="" src={event.artwork} referrerPolicy="no-referrer" />}
                  <div className={styles.details}>
                    <span className={styles.entry}>{event.entry === "direct" ? messagesFor(locale).directSale : t[event.entry]}</span>
                    <h2>{event.name}</h2>
                    <div className={styles.place}>{event.venueName} · {event.city}</div>
                  </div>
                  <div className={styles.price}>
                    <span>{t.faceValueFrom}</span>
                    <strong>{formatMinorUnits(event.priceFromMinor, event.currency, t.intlLocale)}</strong>
                  </div>
                  <span className={styles.action}>{t.viewDetailsBtn} <ChevronRightIcon size={16} /></span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </WidgetFrame>
  );
}
