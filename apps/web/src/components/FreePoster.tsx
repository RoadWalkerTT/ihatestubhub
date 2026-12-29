import { formatCents, type EventRecord } from "@/lib/api";
import { freeCopy } from "@/lib/freeCopy";
import type { UiStrings } from "@/lib/i18n";
import { PosterArt } from "./Site";
import styles from "./FreeAdmission.module.css";

export function FreePoster({ event, t, open }: { event: EventRecord; t: UiStrings; open: () => void }) {
  const when = new Date(event.startsAt);
  const timeZone = event.venueTimeZone ?? "UTC";
  const c = freeCopy(t);
  const direct = event.allocationMode === "DIRECT";
  const tier = event.tiers[0]!;
  const label = direct
    ? tier.allocatedCount >= tier.totalCapacity ? c.full : c.direct
    : event.lotteryStatus === "DRAWN" ? c.results : t.lottery;
  return (
    <button type="button" className={`event-poster-card ${styles.poster} ${direct ? styles.direct : styles.lottery}`} onClick={open}>
      <PosterArt slug={event.slug}>
        <time dateTime={event.startsAt} className={styles.calendar}>
          {when.toLocaleDateString(t.intlLocale, { timeZone, month: "short" })}
          <strong>{when.toLocaleDateString(t.intlLocale, { timeZone, day: "numeric" })}</strong>
          {when.toLocaleDateString(t.intlLocale, { timeZone, weekday: "short" })}
        </time>
      </PosterArt>
      <div className="poster-info-col">
        <div className="poster-city">{label}</div>
        <div>
          <div className="poster-title">{event.name}</div>
          <div className="poster-venue">{event.venueName} · {event.city}</div>
          <div className="poster-venue">
            {when.toLocaleString(t.intlLocale, { timeZone, year: "numeric" })} · {" "}
            {when.toLocaleTimeString(t.intlLocale, { timeZone, hour: "2-digit", minute: "2-digit", timeZoneName: "shortOffset" })}
          </div>
        </div>
        <div className="poster-footer">
          <span className="poster-price-main">{event.paidAdmission ? formatCents(tier.faceValueCents, event.currency, t.intlLocale) : c.free}</span>
          <span className="poster-cta">{t.viewDetailsBtn}</span>
        </div>
      </div>
    </button>
  );
}
