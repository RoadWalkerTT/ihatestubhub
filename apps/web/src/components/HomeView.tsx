"use client";

import { PosterArt, useSite } from "./Site";
import type { SiteExtension } from "@ihatestubhub/core";
import { formatCents, type EventRecord, type TicketRecord } from "@/lib/api";
import type { UiStrings } from "@/lib/i18n";
import {
  CheckCircleIcon,
  ChevronRightIcon,
  QrScanIcon,
  ShieldIcon,
  StarCrestIcon,
  TicketIcon,
  WalletIcon
} from "./Icons";

interface HomeViewProps {
  t: UiStrings;
  directSale: string;
  events: EventRecord[];
  activeTickets: TicketRecord[];
  ticketEvent?: EventRecord;
  onGoToGamedayPass: () => void;
  onGoToMarketplace: (slug?: string) => void;
  onGoToOps: () => void;
}

function posterThemeClass(code: string): string {
  const c = code.toLowerCase();
  if (c === "us-ga") return "poster-theme-us-ga";
  if (c === "us-ny") return "poster-theme-us-ny";
  if (c === "eu-fr") return "poster-theme-eu-fr";
  if (c === "uk") return "poster-theme-uk";
  if (c === "tw") return "poster-theme-tw";
  return "poster-theme-jp";
}

function HomeExtensions({ slot }: { slot: SiteExtension["slot"] }) {
  const items = useSite().extensions?.filter(item => item.slot === slot);
  if (!items?.length) return null;
  return (
    <div className="home-extensions" data-slot={slot}>
      {items.map(item => (
        <section key={item.id} className="home-extension" aria-label={item.title}>
          <h2>{item.title}</h2>
          {item.type === "notice" ? (
            <>
              <p>{item.body}</p>
              {item.link && <a href={item.link.href} rel="noreferrer">{item.link.label}</a>}
            </>
          ) : item.items.map(({ question, answer }, index) => (
            <details key={index}>
              <summary>{question}</summary>
              <p>{answer}</p>
            </details>
          ))}
        </section>
      ))}
    </div>
  );
}

export function HomeView({
  t,
  directSale,
  events,
  activeTickets,
  ticketEvent,
  onGoToGamedayPass,
  onGoToMarketplace,
  onGoToOps
}: HomeViewProps) {
  const { home, features } = useSite();
  const nextTicket = activeTickets[0] ?? null;
  const nextEvent = nextTicket ? ticketEvent : features.marketplace ? events[0] : undefined;

  const sections = {
    hero: (
      <section key="hero" className="home-hero">
        {home.banner && <img src={home.banner} alt="" className="site-banner" referrerPolicy="no-referrer" />}
        <div className="home-hero-inner">
          <div>
            <div className="hero-crest-badge">
              <StarCrestIcon size={15} />
              <span>{home.kicker ?? t.homeKicker}</span>
            </div>

            <h1 className="home-hero-title">
              {home.heading ?? t.homeTitleLine1} <span>{home.highlight ?? (home.heading ? "" : t.homeTitleHighlight)}</span>
            </h1>

            <p className="home-hero-sub">{home.subtitle ?? t.homeSubtitle}</p>

            <div className="hero-action-stack">
              {features.wallet && (
                <button
                  type="button"
                  className="hero-gameday-btn"
                  onClick={onGoToGamedayPass}
                >
                  <span
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: "50%",
                      background: "var(--gold-500)",
                      color: "var(--navy-950)",
                      display: "grid",
                      placeItems: "center",
                      flexShrink: 0
                    }}
                  >
                    <TicketIcon size={18} />
                  </span>
                  <span className="stub-dots" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </span>
                  <span style={{ flex: 1, textAlign: "left" }}>{t.ctaGameDayTickets}</span>
                  {activeTickets.length > 0 && (
                    <span
                      style={{
                        background: "rgba(255,255,255,0.2)",
                        padding: "2px 9px",
                        borderRadius: 999,
                        fontSize: 12
                      }}
                    >
                      {activeTickets.length}
                    </span>
                  )}
                </button>
              )}

              {features.marketplace && (
                <button
                  type="button"
                  className="pill-btn gold full"
                  onClick={() => onGoToMarketplace()}
                >
                  {t.ctaBrowseMarketplace}
                </button>
              )}

              {features.venueOps && (
                <button
                  type="button"
                  className="pill-btn white full"
                  onClick={onGoToOps}
                >
                  {t.ctaHowFairWorks}
                </button>
              )}
            </div>
          </div>

          {/* Floating Mobile Gameday Pass Preview Card */}
          {features.wallet && nextEvent && (
            <div className="hero-pass-preview">
              <div className="hero-pass-cap">
                <span>{t.homePassPreviewTag}</span>
                <span>{nextEvent.policyConfig.jurisdictionCode}</span>
              </div>
              <div className="hero-pass-body">
                <div style={{ fontSize: 12, fontWeight: 700, color: "var(--text-muted)" }}>
                  {nextEvent.venueName} · {nextEvent.city}
                </div>
                <div
                  className="display"
                  style={{ fontSize: 20, fontWeight: 800, color: "var(--navy-900)", marginTop: 4 }}
                >
                  {nextEvent.name}
                </div>

                <div
                  style={{
                    marginTop: 14,
                    padding: "12px 14px",
                    borderRadius: 12,
                    background: "var(--navy-50)",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center"
                  }}
                >
                  <div>
                    <div style={{ fontSize: 11, fontWeight: 700, color: "var(--text-muted)" }}>
                      {nextTicket ? t.metaSeat : t.faceValueLabel}
                    </div>
                    <div style={{ fontSize: 17, fontWeight: 800, color: "var(--navy-900)" }}>
                      {nextTicket
                        ? nextTicket.seatLabel
                        : formatCents(
                            nextEvent.tiers[0]?.faceValueCents ?? 0,
                            nextEvent.currency,
                            t.intlLocale
                          )}
                    </div>
                  </div>
                  <span className="tag-pill green">
                    <CheckCircleIcon size={13} />
                    <span>{t.trust1Title}</span>
                  </span>
                </div>

                <div
                  style={{
                    marginTop: 14,
                    fontSize: 12.5,
                    color: "var(--text-secondary)",
                    display: "flex",
                    alignItems: "center",
                    gap: 8
                  }}
                >
                  <QrScanIcon size={16} />
                  <span>{t.screenshotsNotValid}</span>
                </div>

                <button
                  type="button"
                  className="pill-btn navy full sm"
                  style={{ marginTop: 14 }}
                  onClick={onGoToGamedayPass}
                >
                  <span>{t.ctaGameDayTickets}</span>
                  <ChevronRightIcon size={16} />
                </button>
              </div>
            </div>
          )}
        </div>
      </section>
    ),
    trust: (
      <section key="trust" className="hero-trust-strip" style={home.sections && home.sections[home.sections.indexOf("trust")-1] !== "hero" ? { marginTop: 24 } : undefined} aria-label={t.homeTitleHighlight}>
        <div className="trust-grid">
          <div className="trust-card">
            <div className="trust-icon">
              <ShieldIcon size={20} />
            </div>
            <div>
              <div style={{ fontWeight: 800, fontSize: 15, color: "var(--navy-900)" }}>
                {t.trust1Title}
              </div>
              <p style={{ fontSize: 13, color: "var(--text-secondary)", marginTop: 4 }}>
                {t.trust1Desc}
              </p>
            </div>
          </div>

          <div className="trust-card">
            <div className="trust-icon">
              <WalletIcon size={20} />
            </div>
            <div>
              <div style={{ fontWeight: 800, fontSize: 15, color: "var(--navy-900)" }}>
                {t.trust2Title}
              </div>
              <p style={{ fontSize: 13, color: "var(--text-secondary)", marginTop: 4 }}>
                {t.trust2Desc}
              </p>
            </div>
          </div>

          <div className="trust-card">
            <div className="trust-icon">
              <QrScanIcon size={20} />
            </div>
            <div>
              <div style={{ fontWeight: 800, fontSize: 15, color: "var(--navy-900)" }}>
                {t.trust3Title}
              </div>
              <p style={{ fontSize: 13, color: "var(--text-secondary)", marginTop: 4 }}>
                {t.trust3Desc}
              </p>
            </div>
          </div>
        </div>
      </section>

    ),
    events: features.marketplace && events.length > 0 && (
        <section key="events" className="page-container" style={{ paddingTop: 10 }}>
          <div className="section-heading">
            <span>{t.homeUpcomingTitle}</span>
            <button
              type="button"
              className="pill-btn white sm"
              onClick={() => onGoToMarketplace()}
            >
              <span>{t.homeSeeAllEvents}</span>
              <ChevronRightIcon size={15} />
            </button>
          </div>

          <div className="featured-grid">
            {events.slice(0, 4).map((ev) => {
              const lowest = Math.min(...ev.tiers.map((tier) => tier.faceValueCents));
              const scalperEst = Math.round(
                (lowest * ev.policyConfig.estimatedSecondaryMarkupMultiplierBps) / 10000
              );
              return (
                <button
                  key={ev.id}
                  data-event-slug={ev.slug}
                  type="button"
                  className={`event-poster-card ${posterThemeClass(ev.policyConfig.jurisdictionCode)}`}
                  onClick={() => onGoToMarketplace(ev.slug)}
                >
                  <PosterArt slug={ev.slug}>
                    <span style={{ fontSize: 11, fontWeight: 800, opacity: 0.8 }}>
                      {ev.currency}
                    </span>
                    <div className="poster-country-emblem">
                      {ev.policyConfig.jurisdictionCode}
                    </div>
                    <span style={{ fontSize: 10.5, fontWeight: 700, opacity: 0.85 }}>
                      {ev.allocation === "DIRECT" ? directSale : ev.lotteryStatus === "DRAWN" ? t.waitlist : t.lottery}
                    </span>
                  </PosterArt>

                  <div className="poster-info-col">
                    <div>
                      <div className="poster-city">{ev.city}</div>
                      <div className="poster-title">{ev.name}</div>
                      <div className="poster-venue">
                        {ev.venueName} ·{" "}
                        {new Date(ev.startsAt).toLocaleDateString(t.intlLocale, {
                          month: "short",
                          day: "numeric",
                          weekday: "short"
                        })}
                      </div>
                    </div>

                    <div className="poster-footer">
                      <div>
                        <span className="poster-price-main">
                          {formatCents(lowest, ev.currency, t.intlLocale)}
                        </span>
                        <span className="poster-price-scalp">
                          {formatCents(scalperEst, ev.currency, t.intlLocale)}
                        </span>
                      </div>
                      <span className="poster-cta">{t.viewDetailsBtn}</span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )
  };
  const order = home.sections ?? (["hero", "trust", "events"] as const);
  return (
    <div>
      <HomeExtensions slot="home.top" />
      {order.map(name => sections[name])}
      <HomeExtensions slot="home.bottom" />
    </div>
  );
}
