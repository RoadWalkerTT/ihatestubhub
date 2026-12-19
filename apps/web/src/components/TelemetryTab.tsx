"use client";

import { formatCents, type TelemetryResponse } from "@/lib/api";
import type { UiStrings } from "@/lib/i18n";

interface TelemetryTabProps {
  t: UiStrings;
  telemetry: TelemetryResponse;
  busy: boolean;
  onRunExpireOffers: () => void;
  onRunReleaseSettlements: () => void;
}

function formatMetaValue(key: string, val: unknown, currency: string, intlLocale: string): string {
  if (typeof val === "number" && key.toLowerCase().endsWith("cents")) {
    return formatCents(val, currency, intlLocale);
  }
  if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
    return String(val);
  }
  return JSON.stringify(val);
}

export function TelemetryTab({
  t,
  telemetry,
  busy,
  onRunExpireOffers,
  onRunReleaseSettlements
}: TelemetryTabProps) {
  const cfg = telemetry.policyConfig;
  const capPct = Math.round(cfg.resalePriceCapBps / 100);

  return (
    <div>
      {/* 4 KPI STAT CARDS */}
      <div className="stat-grid">
        <div className="stat-card">
          <span className="label-xs">{t.statFanSavings}</span>
          <div className="stat-value emerald">
            {formatCents(
              telemetry.metrics.estimatedFanSavingsCents,
              telemetry.currency,
              t.intlLocale
            )}
          </div>
        </div>
        <div className="stat-card">
          <span className="label-xs">{t.statResales}</span>
          <div className="stat-value">{telemetry.metrics.faceValueResalesCompleted}</div>
        </div>
        <div className="stat-card">
          <span className="label-xs">{t.statSubsidy}</span>
          <div className="stat-value">
            {formatCents(
              telemetry.metrics.organizerNetSubsidyCents,
              telemetry.currency,
              t.intlLocale
            )}
          </div>
        </div>
        <div className="stat-card">
          <span className="label-xs">{t.statAttendanceProfit}</span>
          <div className="stat-value">
            {telemetry.metrics.attendanceRatePct}% /{" "}
            {formatCents(0, telemetry.currency, t.intlLocale)}
          </div>
        </div>
      </div>

      {/* ORGANIZER ADMIN WORKERS */}
      <div className="panel" style={{ marginBottom: 18 }}>
        <div className="row-gap" style={{ justifyContent: "space-between" }}>
          <div>
            <h2 className="panel-title">{t.opsWorkersTitle}</h2>
            <p className="panel-desc" style={{ marginBottom: 0 }}>
              {t.opsWorkersDesc}
            </p>
          </div>
          <div className="row-gap">
            <button
              type="button"
              className="btn secondary sm"
              disabled={busy}
              onClick={onRunExpireOffers}
            >
              {t.expireOffersBtn}
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={busy}
              onClick={onRunReleaseSettlements}
            >
              {t.releaseSettlementsBtn}
            </button>
          </div>
        </div>
      </div>

      {/* AUDIT TIMELINE + STRUCTURED COMPLIANCE MATRIX */}
      <div className="grid-2-even">
        <div className="panel">
          <h2 className="panel-title">{t.auditTrailTitle}</h2>
          <p className="panel-desc">{t.auditTrailDesc}</p>

          <div className="audit-timeline">
            {telemetry.recentAuditTrail.map((log) => (
              <div key={log.id} className="audit-row mono">
                <div className="row-gap" style={{ justifyContent: "space-between" }}>
                  <div>
                    <span className="badge marigold">{log.action}</span>{" "}
                    {log.ticketId ? <strong>{log.ticketId}</strong> : <span>EVENT-LEVEL</span>}
                  </div>
                  <span style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                    {new Date(log.createdAt).toLocaleTimeString(t.intlLocale)}
                  </span>
                </div>

                <div className="meta-chips">
                  {Object.entries(log.metadata).map(([k, v]) => (
                    <span key={k} className="meta-chip">
                      {k}: {formatMetaValue(k, v, telemetry.currency, t.intlLocale)}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="panel">
          <h2 className="panel-title">{t.policySnapshotTitle}</h2>
          <p className="panel-desc">
            {t.policySnapshotDescPrefix} <strong>{cfg.jurisdictionCode}</strong> ({telemetry.currency})
          </p>

          <div className="policy-grid">
            <div className="policy-cell">
              <span className="label-xs">{t.policyTransferMode}</span>
              <div className="policy-cell-val">{cfg.transferMode}</div>
            </div>
            <div className="policy-cell">
              <span className="label-xs">{t.policyPriceCap}</span>
              <div className="policy-cell-val" style={{ color: "var(--emerald)" }}>
                {capPct}% (HARD CAP)
              </div>
            </div>
            <div className="policy-cell">
              <span className="label-xs">{t.policyFeeModel}</span>
              <div className="policy-cell-val">{cfg.feeAbsorptionPolicy}</div>
            </div>
            <div className="policy-cell">
              <span className="label-xs">{t.policyKycLevel}</span>
              <div className="policy-cell-val">{cfg.identityVerificationLevel}</div>
            </div>
            <div className="policy-cell">
              <span className="label-xs">{t.policyRefundWindow}</span>
              <div className="policy-cell-val">{cfg.nativeRefundWindowDays} days</div>
            </div>
            <div className="policy-cell">
              <span className="label-xs">{t.policyDelayedReveal}</span>
              <div className="policy-cell-val">
                T-{cfg.credentialRevealHoursBeforeStart}h · TTL {cfg.credentialTokenTtlSeconds}s
              </div>
            </div>
            <div className="policy-cell">
              <span className="label-xs">{t.policyGdpr}</span>
              <div className="policy-cell-val">
                <span className={`badge ${cfg.gdprErasureEnabled ? "emerald" : ""}`}>
                  {cfg.gdprErasureEnabled ? t.enabledText : t.disabledText}
                </span>
              </div>
            </div>
            <div className="policy-cell">
              <span className="label-xs">{t.policyPsd2}</span>
              <div className="policy-cell-val">
                <span className={`badge ${cfg.requireStrongCustomerAuth ? "emerald" : ""}`}>
                  {cfg.requireStrongCustomerAuth ? t.enabledText : t.disabledText}
                </span>
              </div>
            </div>
          </div>

          <details className="raw-json-details">
            <summary>{t.viewRawJsonLabel}</summary>
            <pre
              className="receipt-box"
              style={{ overflowX: "auto", whiteSpace: "pre-wrap", fontSize: 11.5, marginTop: 6 }}
            >
              {JSON.stringify(cfg, null, 2)}
            </pre>
          </details>
        </div>
      </div>
    </div>
  );
}
