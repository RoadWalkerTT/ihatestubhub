"use client";

import { formatCents, type EventRecord } from "@/lib/api";
import type { UiStrings } from "@/lib/i18n";

interface EventTourStripProps {
  t: UiStrings;
  events: EventRecord[];
  selectedEventId: string;
  selectedEvent: EventRecord | null;
  onSelectEvent: (eventId: string) => void;
}

export function EventTourStrip({
  t,
  events,
  selectedEventId,
  selectedEvent,
  onSelectEvent
}: EventTourStripProps) {
  return (
    <section className="tour-section" aria-label={t.globalTourLabel}>
      <span className="label-xs">{t.globalTourLabel}</span>

      <div className="tour-rail">
        {events.map((ev) => {
          const isSelected = ev.id === selectedEventId;
          const lowestPrice = Math.min(...ev.tiers.map((tier) => tier.faceValueCents));
          const scalperEst = Math.round(
            (lowestPrice * ev.policyConfig.estimatedSecondaryMarkupMultiplierBps) / 10000
          );
          return (
            <button
              key={ev.id}
              type="button"
              className={`tour-card ${isSelected ? "active" : ""}`}
              onClick={() => onSelectEvent(ev.id)}
            >
              <div>
                <div className="badge-row">
                  <span className="badge marigold">{ev.policyConfig.jurisdictionCode}</span>
                  <span className="badge">{ev.currency}</span>
                  {ev.policyConfig.gdprErasureEnabled && (
                    <span className="badge emerald">GDPR</span>
                  )}
                </div>
                <div className="tour-event-name">{ev.name}</div>
                <div className="tour-venue">
                  {ev.venueName} · {ev.city}
                </div>
              </div>

              <div className="tour-price-row">
                <span className="tour-price-fair">
                  {formatCents(lowestPrice, ev.currency, t.intlLocale)}
                </span>
                <span className="tour-price-scalp">
                  {formatCents(scalperEst, ev.currency, t.intlLocale)}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {selectedEvent && (
        <div className="stage-bar">
          <div>
            <strong className="display" style={{ fontSize: 15 }}>
              {selectedEvent.name}
            </strong>{" "}
            <span className="mono" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
              · {selectedEvent.venueName} ({selectedEvent.city})
            </span>
          </div>
          {selectedEvent.policyConfig.mandatoryAntiScalpNotice && (
            <div className="mono" style={{ fontSize: 11.5 }}>
              <strong>
                [{selectedEvent.policyConfig.jurisdictionCode} {t.statutoryNoticePrefix}]
              </strong>{" "}
              {selectedEvent.policyConfig.mandatoryAntiScalpNotice}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
