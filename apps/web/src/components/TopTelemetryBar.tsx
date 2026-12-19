"use client";

import { API_BASE, type HealthStatus } from "@/lib/api";
import { LOCALES, type LocaleKey, type UiStrings } from "@/lib/i18n";

interface TopTelemetryBarProps {
  health: HealthStatus | null;
  locale: LocaleKey;
  t: UiStrings;
  busy: boolean;
  resetting: boolean;
  onChangeLocale: (next: LocaleKey) => void;
  onResetSandbox: () => void;
}

export function TopTelemetryBar({
  health,
  locale,
  t,
  busy,
  resetting,
  onChangeLocale,
  onResetSandbox
}: TopTelemetryBarProps) {
  const isOnline = health?.status === "ok";
  const dbLabel = (health?.dbDriver ?? "pglite").toUpperCase();
  const pspLabel = (health?.paymentProvider ?? "mock").toUpperCase();

  return (
    <div className="topbar" role="region" aria-label="Live Backend Telemetry">
      <div className="topbar-inner">
        <div className="topbar-group">
          <span className={`status-pill ${isOnline ? "live" : "offline"}`}>
            <span className={`pulse-dot ${isOnline ? "" : "offline"}`} aria-hidden="true" />
            {isOnline ? t.liveApiConnected : t.liveApiOffline}
          </span>
          {isOnline && (
            <>
              <span className="status-pill">DB: {dbLabel}</span>
              <span className="status-pill">PSP: {pspLabel}</span>
              {health.demoSandboxMode && (
                <span className="status-pill sandbox">{t.sandboxModeBadge}</span>
              )}
            </>
          )}
        </div>

        <div className="topbar-group">
          {health?.demoSandboxMode && (
            <button
              type="button"
              className="topbar-reset-btn"
              disabled={busy || resetting}
              onClick={onResetSandbox}
            >
              {resetting ? t.resettingSandbox : t.resetSandboxBtn}
            </button>
          )}
          <a
            className="topbar-link"
            href={`${API_BASE}/openapi.json`}
            target="_blank"
            rel="noreferrer"
          >
            {t.openApiLink}
          </a>
          <a
            className="topbar-link"
            href="https://github.com/ihatestubhub/ihatestubhub"
            target="_blank"
            rel="noreferrer"
          >
            {t.githubLink}
          </a>
          <div className="lang-group" role="group" aria-label="Language switcher">
            {(Object.keys(LOCALES) as LocaleKey[]).map((key) => (
              <button
                key={key}
                type="button"
                className={`lang-btn ${locale === key ? "active" : ""}`}
                onClick={() => onChangeLocale(key)}
              >
                {LOCALES[key].label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
