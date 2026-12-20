"use client";

import { getInitials, useSite } from "./Site";
import type { SiteView } from "@ihatestubhub/core";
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

export type AppView = SiteView;

interface AppShellNavProps {
  t: UiStrings;
  locale: LocaleKey;
  activeView: AppView;
  // Static previews omit health. The live site passes null when unavailable.
  health?: HealthStatus | null;
  sessionIdentity: IdentityRecord | null;
  activeTicketsCount: number;
  onSelectView: (view: AppView) => void;
  onChangeLocale: (locale: LocaleKey) => void;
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
  const { site, navigation, features } = useSite();
  const views = {
    home: { label: t.navHome, Icon: HomeIcon, enabled: true },
    tickets: { label: t.navTickets, Icon: TicketIcon, enabled: features.wallet },
    marketplace: { label: t.navMarketplace, Icon: MarketplaceIcon, enabled: features.marketplace },
    account: { label: t.navAccount, Icon: AccountIcon, enabled: true },
    ops: { label: t.navVenueOps, Icon: QrScanIcon, enabled: features.venueOps }
  };
  function menu(mobile: boolean) {
    const items = navigation ?? (Object.keys(views) as AppView[]);
    const base = mobile ? "mobile-tab-btn" : "nav-item";
    return items.map(item => {
      if (typeof item !== "string") {
        return <a key={item.href} className={base} href={item.href} rel="noreferrer">{item.label}</a>;
      }
      const { label, Icon, enabled } = views[item];
      if (!enabled || (mobile && !navigation && item === "ops")) return null;
      const active = activeView === item;
      return (
        <button key={item} type="button" aria-current={active ? "page" : undefined}
          className={`${base}${item === "ops" && !mobile ? " ops-pill" : ""}${active ? " active" : ""}`}
          onClick={() => onSelectView(item)}>
          <Icon size={mobile ? 20 : 16} />
          <span>{label}{!mobile && item === "tickets" && activeTicketsCount > 0 ? ` (${activeTicketsCount})` : ""}</span>
        </button>
      );
    });
  }

  return (
    <>
      <header className="app-navbar">
        <div className="app-navbar-inner">
          <button
            type="button"
            className="brand-lockup"
            onClick={() => onSelectView("home")}
          >
            {site.logo ? (
              <img className="site-logo" src={site.logo} alt={site.title ? "" : t.navHome} referrerPolicy="no-referrer" />
            ) : (
              <span className="brand-crest"><StarCrestIcon size={20} /></span>
            )}
            {site.title ? (
              <span className="brand-name-top site-title">{site.title}</span>
            ) : !site.logo && (
              <span className="brand-wordmark">
                <span className="brand-name-top">FAIRFIRST</span>
                <span className="brand-name-ribbon">TICKETS</span>
              </span>
            )}
          </button>

          <nav className="nav-links" aria-label={t.navigation}>{menu(false)}</nav>

          <div className="nav-right">
            {health !== undefined && (
              <span className={`live-dot-badge ${isOnline ? "" : "offline"}`}>
                <span className={`live-dot ${isOnline ? "" : "offline"}`} />
                {isOnline ? t.liveConnected : t.liveOffline}
              </span>
            )}

            <select
              className="lang-select"
              aria-label={t.language}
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
              aria-label={t.navAccount}
              onClick={() => onSelectView("account")}
            >
              <span className="nav-avatar-circle">
                {getInitials(sessionIdentity?.displayName ?? site.title)}
              </span>
              <span>{sessionIdentity?.displayName.split(" ")[0] ?? t.navAccount}</span>
            </button>
          </div>
        </div>
      </header>

      <nav className="mobile-bottom-nav" aria-label={t.navigation}>
        {menu(true)}
      </nav>
    </>
  );
}
