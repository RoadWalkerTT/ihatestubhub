import { useCallback, useEffect, useState } from "react";
import type { EventFinance, SiteConfig } from "@ihatestubhub/core";
import { api, request, formatCents } from "@/lib/api";
import { formatVenueTime } from "@/lib/venue-time";
import { PaymentActivity } from "./PaymentActivity";
import { CreateEvent } from "./CreateEvent";
import { displayError, useOperations } from "./language";

function useEvents<T>(fetchEvents: () => Promise<{ events: T[] }>) {
  const [events, setEvents] = useState<T[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<unknown>();
  const refresh = useCallback(async () => {
    setBusy(true);
    setError(undefined);
    try {
      setEvents((await fetchEvents()).events);
    } catch (e) {
      setEvents([]);
      setError(e);
    } finally {
      setBusy(false);
    }
  }, [fetchEvents]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return { busy, error, events, refresh };
}

const getFinance = () => request<{ events: EventFinance[] }>("/api/organizer/finance");

export function Finance({ canRecheck }: { canRecheck: boolean }) {
  const [revision, setRevision] = useState(0);
  const { locale, t } = useOperations();
  const { events, busy, error, refresh } = useEvents(getFinance);
  return (
    <main className="work-team">
      <div className="work-row">
        <h1>{t.FINANCE}</h1>
        <button
          disabled={busy}
          onClick={() => {
            setRevision((value) => value + 1);
            void refresh();
          }}
        >
          {t.refresh}
        </button>
      </div>
      <PaymentActivity revision={revision} canRecheck={canRecheck} refreshTotals={refresh} />
      <h2>{t.eventTotals}</h2>
      <p>{t.financeHelp}</p>
      {!!error && (
        <div role="alert" className="work-error">
          {displayError(t, error)}
        </div>
      )}
      {!error && events.length === 0 && <p>{busy ? t.loading : t.noEvents}</p>}
      {events.map((event) => (
        <section className="work-card" key={event.id}>
          <div className="work-row">
            <h2>{event.name}</h2>
            <span className="work-state">{event.currency}</span>
          </div>
          <dl className="work-totals">
            <div>
              <dt>{t.paidOrders}</dt>
              <dd>{event.paidOrders.toLocaleString(locale)}</dd>
            </div>
            {(["charged", "held", "disputed"] as const).map((field) => (
              <div key={field}>
                <dt>{t[field]}</dt>
                <dd>{formatCents(event[field], event.currency, locale)}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </main>
  );
}

export function EventWorkspace({ config }: { config: SiteConfig }) {
  const { locale, t } = useOperations();
  const { events, busy, error, refresh } = useEvents(api.listEvents);
  return (
    <main className="work-team">
      <div className="work-row">
        <h1>{t.eventList}</h1>
        <button disabled={busy} onClick={refresh}>
          {t.refresh}
        </button>
      </div>
      <p>{t.eventHelp}</p>
      <CreateEvent expanded initialCurrency={config.site.currency}
        directAvailable={config.features.marketplace && config.features.wallet} onCreated={refresh} />
      {!!error && (
        <div role="alert" className="work-error">
          {displayError(t, error)}
        </div>
      )}
      {!error && events.length === 0 && <p>{busy ? t.loading : t.noEvents}</p>}
      {events.map((event) => (
        <section className="work-card" key={event.id}>
          <div className="work-row">
            <h2>{event.name}</h2>
            <span className="work-state">{event.currency}</span>
          </div>
          <p>
            {event.venueName} · {event.city} ·{" "}
            <time dateTime={event.startsAt}>{formatVenueTime(event.startsAt, locale, event.timeZone)}</time>
          </p>
          <div className="work-row">
            <span>{event.allocation === "DIRECT" ? t.directSale : t.lottery}</span>
            <a href={"/events/" + encodeURIComponent(event.slug)} target="_blank" rel="noreferrer">{t.viewLive}</a>
          </div>
        </section>
      ))}
    </main>
  );
}
