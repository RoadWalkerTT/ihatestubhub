"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { Api, EventRecord, FreeEventInput } from "@/lib/api";
import { requestedLocale } from "@/lib/catalog";
import { freeEventLabels } from "@/lib/freeEventLabels";
import type { UiStrings } from "@/lib/i18n";
import { formatVenueTime, venueInstant } from "@/lib/venueTime";
import { TicketIcon } from "./Icons";
import { useSite } from "./Site";
import styles from "./FreeEvents.module.css";

interface Props {
  api: Api;
  t: UiStrings;
  busy: boolean;
  onChanged: () => Promise<void>;
}

interface DraftProps {
  labels: typeof freeEventLabels.en;
  disabled: boolean;
  onSave: (input: FreeEventInput) => void;
  onCancel: () => void;
}

function DraftForm({ labels, disabled, onSave, onCancel }: DraftProps) {
  const { features } = useSite();
  const zoneList = useId();
  const [requestId] = useState(() => crypto.randomUUID());
  const [zones] = useState(() => ["UTC", ...(Intl.supportedValuesOf?.("timeZone") ?? [])]);
  const [localZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const [error, setError] = useState<"badInput" | "badTime" | null>(null);

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (disabled) return;
    const fields = new FormData(e.currentTarget);
    const value = (key: string) => String(fields.get(key) ?? "").trim();
    const name = value("name");
    const venueName = value("venueName");
    const city = value("city");
    const venueTimeZone = value("venueTimeZone");
    if (!name || !venueName || !city) return setError("badInput");
    let startsAt: string;
    try {
      if (venueTimeZone !== "UTC" && !venueTimeZone.includes("/")) return setError("badTime");
      startsAt = venueInstant(value("localTime"), venueTimeZone);
      if (Date.parse(startsAt) <= Date.now()) return setError("badTime");
    } catch {
      return setError("badTime");
    }
    setError(null);
    onSave({
      requestId, name, venueName, city, startsAt, venueTimeZone, capacity: Number(value("capacity")),
      allocationMode: features.lottery && value("allocation") === "LOTTERY" ? "LOTTERY" : "DIRECT"
    });
  }

  return (
    <form className="access-form" onSubmit={submit}>
      <fieldset className={styles.form} disabled={disabled}>
        <label className={styles.wide}>{labels.name}
          <input autoFocus className="field-input" name="name" required maxLength={100} />
        </label>
        <label>{labels.venue}
          <input className="field-input" name="venueName" required maxLength={100} />
        </label>
        <label>{labels.city}
          <input className="field-input" name="city" required maxLength={100} />
        </label>
        <label>{labels.start}
          <input className="field-input" name="localTime" type="datetime-local" required />
        </label>
        <label>{labels.zone}
          <input className="field-input" name="venueTimeZone" list={zoneList} required autoComplete="off"
            maxLength={80} defaultValue={localZone} />
        </label>
        <datalist id={zoneList}>{zones.map(zone => <option key={zone} value={zone} />)}</datalist>
        <label>{labels.capacity}
          <input className="field-input" name="capacity" type="number" inputMode="numeric"
            min={1} max={10000} required />
        </label>
        <label>{labels.allocation}
          <select className="field-select" name="allocation">
            <option value="DIRECT">{labels.direct}</option>
            {features.lottery && <option value="LOTTERY">{labels.lottery}</option>}
          </select>
        </label>
        {error && <p className={styles.wide} role="alert">{labels[error]}</p>}
        <div className={`row-wrap ${styles.wide}`}>
          <button className="pill-btn navy" type="submit">{labels.save}</button>
          <button className="pill-btn white" type="button" onClick={onCancel}>{labels.cancel}</button>
        </div>
      </fieldset>
    </form>
  );
}

type Action = { kind: "refresh" } | { kind: "create"; input: FreeEventInput } | { kind: "publish" | "draw"; id: string };

export function FreeEvents({ api, t, busy, onChanged }: Props) {
  const { features } = useSite();
  const locale = requestedLocale(t.intlLocale === "zh-TW" ? "zh-TW" : t.intlLocale.split("-")[0], "en");
  const labels = freeEventLabels[locale];
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [creating, setCreating] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [working, setWorking] = useState(true);
  const [error, setError] = useState<"loadError" | "updateError" | "refreshFailed" | null>(null);
  const [now, setNow] = useState(Date.now);
  const version = useRef(0);
  const locked = busy || working;

  useEffect(() => {
    const request = ++version.current;
    setEvents([]);
    setWorking(true);
    setError(null);
    void api.organizerEvents().then(({ events }) => {
      if (request === version.current) setEvents(events);
    }).catch(() => {
      if (request === version.current) setError("loadError");
    }).finally(() => {
      if (request === version.current) setWorking(false);
    });
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => {
      version.current++;
      clearInterval(timer);
    };
  }, [api]);

  // Keep the original form on a failed request. Reload before retrying an
  // uncertain mutation, especially when a newly saved draft might already exist.
  async function update(action: Action) {
    if (locked) return;
    const request = ++version.current;
    setWorking(true);
    setError(null);
    setConfirming(null);
    let saved = false;
    try {
      if (action.kind === "create" || action.kind === "publish") {
        const { event } = action.kind === "create"
          ? await api.createFreeEvent(action.input)
          : await api.publishEvent(action.id);
        if (request !== version.current) return;
        saved = true;
        setEvents(current => [event, ...current.filter(row => row.id !== event.id)]);
        if (action.kind === "create") setCreating(false);
        else await onChanged();
      } else {
        if (action.kind === "draw") {
          await api.drawLottery(action.id, crypto.randomUUID());
          if (request !== version.current) return;
          saved = true;
        }
        const [list] = await Promise.all([api.organizerEvents(), onChanged()]);
        if (request === version.current) setEvents(list.events);
      }
    } catch {
      if (request === version.current) {
        setError(saved ? "refreshFailed" : action.kind === "refresh" ? "loadError" : "updateError");
      }
    } finally {
      if (request === version.current) {
        setNow(Date.now());
        setWorking(false);
      }
    }
  }

  const disabled = locked || !!error;
  return (
    <section className="navy-cap-card access-panel" aria-label={labels.title} aria-busy={working}>
      <h2 className="navy-cap-header">{labels.title}<TicketIcon size={20} /></h2>
      <div className={styles.toolbar}>
        <p className="access-note">{labels.intro}</p>
        <div className="row-wrap">
          {!creating && <button type="button" className="pill-btn navy sm" disabled={disabled}
            onClick={() => { setConfirming(null); setCreating(true); }}>
            {labels.create}
          </button>}
          <button type="button" className="pill-btn white sm" disabled={locked}
            onClick={() => void update({ kind: "refresh" })}>
            {labels.refresh}
          </button>
        </div>
      </div>
      {error && <p className={styles.error} role="alert">{error === "refreshFailed" ? t.refreshFailed : labels[error]}</p>}
      {creating && <DraftForm labels={labels} disabled={disabled} onCancel={() => setCreating(false)}
        onSave={input => void update({ kind: "create", input })} />}
      {events.map(event => {
        const { id, lotteryEntryCount, startsAt, venueTimeZone, tiers: [tier] } = event;
        const draft = event.publicationStatus === "DRAFT";
        const lottery = event.allocationMode === "LOTTERY";
        const drawn = lottery && event.lotteryStatus === "DRAWN";
        const closed = Date.parse(startsAt) <= now;
        const available = !closed && (!lottery || features.lottery);
        return (
          <article key={id} aria-label={event.name} className={styles.row}>
            <div className={styles.info}>
              <div className="row-wrap">
                <h3>{event.name}</h3>
                <span className={`tag-pill ${draft ? "gold" : "green"}`}>{draft ? labels.draft : labels.published}</span>
              </div>
              <p>{event.venueName} · {event.city}</p>
              <p><time dateTime={startsAt}>{formatVenueTime(startsAt, venueTimeZone, t.intlLocale)}</time> · {venueTimeZone}</p>
            </div>
            <div className={styles.counts}>
              <strong>{lottery ? labels.lottery : labels.direct}</strong>
              <p>{labels.capacity} · {tier.totalCapacity}</p>
              {lottery && !draft && <p>{labels.entries} · {lotteryEntryCount}</p>}
              {(!lottery || drawn) && !draft && <p>{labels.allocated} · {tier.allocatedCount}</p>}
            </div>
            <div className={styles.actions}>
              {closed && <strong>{labels.closed}</strong>}
              {!closed && lottery && !features.lottery && <strong>{labels.lottery} · {t.disabled}</strong>}
              {draft && available && <>
                <p>{labels.review}</p>
                <button type="button" className="pill-btn navy" disabled={disabled}
                  onClick={() => void update({ kind: "publish", id })}>
                  {labels.publish}
                </button>
              </>}
              {!draft && available && <>
                {drawn && <strong>{labels.drawn}</strong>}
                {lottery && !drawn && (
                  confirming === id ? <>
                    <p>{labels.drawWarning}</p>
                    <div className="row-wrap">
                      <button type="button" className="pill-btn navy sm" disabled={disabled}
                        onClick={() => void update({ kind: "draw", id })}>
                        {labels.confirm}
                      </button>
                      <button type="button" className="pill-btn white sm" disabled={locked}
                        onClick={() => setConfirming(null)}>{labels.cancel}</button>
                    </div>
                  </> : <button type="button" className="pill-btn navy sm" disabled={disabled || !lotteryEntryCount}
                    onClick={() => setConfirming(id)}>{labels.draw}</button>
                )}
                <a href={`/?event=${encodeURIComponent(event.slug)}&locale=${locale}`}>{labels.visit}</a>
              </>}
            </div>
          </article>
        );
      })}
      {features.venueOps && events.some(event => event.publicationStatus === "PUBLISHED") &&
        <p className={styles.note}>{labels.staff}</p>}
    </section>
  );
}
