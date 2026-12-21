"use client";

import { useState } from "react";

export interface TicketEvent {
  slug: string;
  name: string;
  venueName: string;
  city: string;
  startsAt: string;
  timeZone: string | null;
  currency: string;
  decimals: number;
  priceFromMinor: number;
  entry: "lottery" | "waitlist" | "direct";
  limit: number;
  tiers: { id: string; name: string; priceMinor: number; available: number | null }[];
}

const labels = {
  en: ["Ticket type", "Quantity", "Buy tickets", "Enter lottery", "Join waitlist", "Sold out"],
  "zh-TW": ["票種", "數量", "立即購票", "登記抽籤", "加入候補", "已售罄"],
  fr: ["Tarif", "Quantité", "Acheter", "Tirage au sort", "Liste d’attente", "Complet"],
  de: ["Kategorie", "Anzahl", "Tickets kaufen", "Verlosung", "Warteliste", "Ausverkauft"],
  ja: ["券種", "枚数", "チケット購入", "抽選申込", "キャンセル待ち", "完売"]
} as const;
export type Locale = keyof typeof labels;
interface Site { origin: string; locale?: Locale }
interface EventProps extends Site { event: TicketEvent }

function ticketOrigin(origin: string) {
  const url = new URL(origin);
  const local = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((!local && url.protocol !== "https:") || url.username || url.password || url.pathname !== "/" ||
    url.search || url.hash) throw new Error("Expected an HTTPS ticketing origin.");
  return url.origin;
}

export async function loadEvents(origin: string, options: {
  event?: string; limit?: number; offset?: number; signal?: AbortSignal
} = {}): Promise<TicketEvent[]> {
  const url = new URL("/embed/v1/events?tiers=1", ticketOrigin(origin));
  for (const key of ["event", "offset", "limit"] as const) {
    if (options[key] !== undefined) url.searchParams.set(key, String(options[key]));
  }
  const result = await fetch(url, {
    credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", signal: options.signal
  });
  if (!result.ok) throw new Error("Event catalog unavailable.");
  const { events } = await result.json();
  if (!Array.isArray(events) || !events.every(event => Array.isArray(event?.tiers) && event.tiers.length))
    throw new Error("This catalog does not support ticket selection.");
  return events;
}

function link({ origin, event, locale = "en" }: EventProps) {
  if (!event.slug || event.slug === "." || event.slug === "..") throw new Error("Invalid event.");
  const url = new URL("/events/" + encodeURIComponent(event.slug), ticketOrigin(origin));
  url.searchParams.set("locale", locale);
  return url;
}

function price(event: TicketEvent, amount: number, locale: Locale) {
  return new Intl.NumberFormat(locale, { style: "currency", currency: event.currency })
    .format(amount / 10 ** event.decimals);
}

function EventTime({ event, locale = "en" }: EventProps) {
  const time = new Date(event.startsAt).toLocaleString(locale, {
    timeZone: event.timeZone ?? "UTC", year: "numeric", month: "short", day: "numeric",
    hour: "numeric", minute: "2-digit", timeZoneName: "shortOffset"
  });
  return <time dateTime={event.startsAt}>{time}</time>;
}

export function EventList({ events, ...site }: Site & { events: TicketEvent[] }) {
  return <ul className="ticket-events">{events.map(event => (
    <li key={event.slug}>
      <a href={link({ ...site, event }).href} rel="noreferrer">{event.name}</a>
      {" · "}<EventTime event={event} {...site} /> · {event.city}
    </li>
  ))}</ul>;
}

export function EventDetails(props: EventProps) {
  const { event } = props;
  return <article className="ticket-event">
    <h2><a href={link(props).href} rel="noreferrer">{event.name}</a></h2>
    <p>{event.venueName} · {event.city}</p>
    <EventTime {...props} />
    <ul>{event.tiers.map(tier => <li key={tier.id}>
      {tier.name} · {price(event, tier.priceMinor, props.locale ?? "en")}
    </li>)}</ul>
  </article>;
}

export function TicketSelection(props: EventProps) {
  return <Selection key={JSON.stringify([props.origin, props.event.slug])} {...props} />;
}

function Selection({ event, locale = "en", origin }: EventProps) {
  const [id, setId] = useState("");
  const [requested, setRequested] = useState(1);
  const tier = event.tiers.find(item => item.id === id) ?? event.tiers[0];
  if (!tier) return null;
  const max = Math.max(0, Math.min(event.limit, tier.available ?? event.limit));
  const quantity = Math.min(requested, max);
  const [type, count, buy, lottery, waitlist, sold] = labels[locale];
  const url = link({ origin, event, locale });
  url.searchParams.set("tier", tier.id);
  url.searchParams.set("quantity", String(quantity));
  return <div className="ticket-selection">
    <label>{type} <select value={tier.id} onChange={e => { setId(e.target.value); setRequested(1); }}>
      {event.tiers.map(item => <option key={item.id} value={item.id}>
        {item.name} · {price(event, item.priceMinor, locale)}
      </option>)}
    </select></label>
    {max === 0 ? <span role="status">{sold}</span> : <>
      <label>{count} <select value={quantity} onChange={e => setRequested(Number(e.target.value))}>
        {Array.from({ length: max }, (_, i) => <option key={i}>{i + 1}</option>)}
      </select></label>
      <a href={url.href} rel="noreferrer">
        {event.entry === "direct" ? buy : event.entry === "lottery" ? lottery : waitlist}
        {" · "}{price(event, tier.priceMinor * quantity, locale)}
      </a>
    </>}
  </div>;
}
