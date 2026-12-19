"use client";

import type { HealthStatus, IdentityRecord } from "@/lib/api";
import { LOCALES, type LocaleKey, type UiStrings } from "@/lib/i18n";
import {
  AccountIcon,
  HomeIcon,
  MarketplaceIcon,
  QrScanIcon,
  StarCrestIcon,
  TicketIcon
} from "./Icons";

export type AppView = "home" | "tickets" | "marketplace" | "account" | "ops";

interface AppShellNavProps {
  t: UiStrings;
  locale: LocaleKey;
  activeView: AppView;
  health: HealthStatus | null;
  sessionIdentity: IdentityRecord | null;
  activeTicketsCount: number;
  onSelectView: (view: AppView) => void;
  onChangeLocale: (locale: LocaleKey) => void;
}

function getInitials(name?: string): string {
  if (!name) return "FF";
  const clean = name.split("(")[0]?.trim() ?? name;
  const parts = clean.split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "FF";
}

export function AppShellNav({
  t,
  locale,
  activeView,
  health,
  sessionIdentity,
  activeTicketsCount,
  onSelectView,
  onChangeLocale
}: AppShellNavProps) {
  const isOnline = health?.status === "ok";

  return (
    <>
      <header className="app-navbar">
        <div className="app-navbar-inner">
          <button
            type="button"
            className="brand-lockup"
            onClick={() => onSelectView("home")}
          >
            <span className="brand-crest">
              <StarCrestIcon size={20} />
            </span>
            <span className="brand-wordmark">
              <span className="brand-name-top">FAIRFIRST</span>
              <span className="brand-name-ribbon">TICKETS</span>
            </span>
          </button>

          <nav className="nav-links" aria-label="Main navigation">
            <button
              type="button"
              className={`nav-item ${activeView === "home" ? "active" : ""}`}
              onClick={() => onSelectView("home")}
            >
              <HomeIcon size={16} />
              <span>{t.navHome}</span>
            </button>
            <button
              type="button"
              className={`nav-item ${activeView === "tickets" ? "active" : ""}`}
              onClick={() => onSelectView("tickets")}
            >
              <TicketIcon size={16} />
              <span>
                {t.navTickets}
                {activeTicketsCount > 0 ? ` (${activeTicketsCount})` : ""}
              </span>
            </button>
            <button
              type="button"
              className={`nav-item ${activeView === "marketplace" ? "active" : ""}`}
              onClick={() => onSelectView("marketplace")}
            >
              <MarketplaceIcon size={16} />
              <span>{t.navMarketplace}</span>
            </button>
            <button
              type="button"
              className={`nav-item ${activeView === "account" ? "active" : ""}`}
              onClick={() => onSelectView("account")}
            >
              <AccountIcon size={16} />
              <span>{t.navAccount}</span>
            </button>
            <button
              type="button"
              className={`nav-item ops-pill ${activeView === "ops" ? "active" : ""}`}
              onClick={() => onSelectView("ops")}
            >
              <QrScanIcon size={15} />
              <span>{t.navVenueOps}</span>
            </button>
          </nav>

          <div className="nav-right">
            <span className={`live-dot-badge ${isOnline ? "" : "offline"}`}>
              <span className={`live-dot ${isOnline ? "" : "offline"}`} />
              {isOnline ? t.liveConnected : t.liveOffline}
            </span>

            <select
              className="lang-select"
              aria-label="Language"
              value={locale}
              onChange={(e) => onChangeLocale(e.target.value as LocaleKey)}
            >
              {(Object.keys(LOCALES) as LocaleKey[]).map((key) => (
                <option key={key} value={key}>
                  {LOCALES[key].label}
                </option>
              ))}
            </select>

            <button
              type="button"
              className="nav-avatar-btn"
              onClick={() => onSelectView("account")}
            >
              <span className="nav-avatar-circle">
                {getInitials(sessionIdentity?.displayName)}
              </span>
              <span>{sessionIdentity?.displayName.split(" ")[0] ?? t.navAccount}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Mobile 4-Tab Sticky Bottom Bar */}
      <nav className="mobile-bottom-nav" aria-label="Mobile navigation">
        <button
          type="button"
          className={`mobile-tab-btn ${activeView === "home" ? "active" : ""}`}
          onClick={() => onSelectView("home")}
        >
          <HomeIcon size={20} />
          <span>{t.navHome}</span>
        </button>
        <button
          type="button"
          className={`mobile-tab-btn ${activeView === "tickets" ? "active" : ""}`}
          onClick={() => onSelectView("tickets")}
        >
          <TicketIcon size={20} />
          <span>{t.navTickets}</span>
        </button>
        <button
          type="button"
          className={`mobile-tab-btn ${activeView === "marketplace" ? "active" : ""}`}
          onClick={() => onSelectView("marketplace")}
        >
          <MarketplaceIcon size={20} />
          <span>{t.navMarketplace}</span>
        </button>
        <button
          type="button"
          className={`mobile-tab-btn ${activeView === "account" ? "active" : ""}`}
          onClick={() => onSelectView("account")}
        >
          <AccountIcon size={20} />
          <span>{t.navAccount}</span>
        </button>
      </nav>
    </>
  );
}
