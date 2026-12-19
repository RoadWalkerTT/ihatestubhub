"use client";

import { useEffect, useRef, useState } from "react";
import type { FairPassVerificationResult } from "@ihatestubhub/core";
import {
  formatCents,
  type EventRecord,
  type IdentityRecord,
  type OfflineGateBundle,
  type TelemetryResponse
} from "@/lib/api";
import type { UiStrings } from "@/lib/i18n";
import { CheckCircleIcon, QrScanIcon, ShieldIcon } from "./Icons";

export interface QueuedOfflineScan {
  token: string;
  gateId: string;
  scannedAtUnixSec: number;
  ticketId: string;
}

interface VenueOpsViewProps {
  t: UiStrings;
  events: EventRecord[];
  selectedEventId: string;
  onSelectEventId: (eventId: string) => void;
  sessionIdentity: IdentityRecord | null;
  gateBundle: OfflineGateBundle | null;
  telemetry: TelemetryResponse | null;
  scannerToken: string;
  onChangeScannerToken: (token: string) => void;
  offlineResult: FairPassVerificationResult | null;
  onlineReceipt: string | null;
  offlineQueue: QueuedOfflineScan[];
  busy: boolean;
  onSwitchRoleEmail: (email: string) => void;
  onOfflineVerify: () => void;
  onQueueOfflineScan: () => void;
  onCommitGateCheckIn: () => void;
  onSyncOfflineQueue: () => void;
  onRunExpireOffers: () => void;
  onRunReleaseSettlements: () => void;
  onDrawLottery: (eventId: string, beacon: string) => void;
  onNotify: (type: "ok" | "err", text: string) => void;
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

export function VenueOpsView({
  t,
  events,
  selectedEventId,
  onSelectEventId,
  sessionIdentity,
  gateBundle,
  telemetry,
  scannerToken,
  onChangeScannerToken,
  offlineResult,
  onlineReceipt,
  offlineQueue,
  busy,
  onSwitchRoleEmail,
  onOfflineVerify,
  onQueueOfflineScan,
  onCommitGateCheckIn,
  onSyncOfflineQueue,
  onRunExpireOffers,
  onRunReleaseSettlements,
  onDrawLottery,
  onNotify
}: VenueOpsViewProps) {
  const [opsTab, setOpsTab] = useState<"scanner" | "analytics">("analytics");
  const [beacon, setBeacon] = useState("drand-public-beacon-20261220");
  const [cameraActive, setCameraActive] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const selectedEvent = events.find((e) => e.id === selectedEventId) ?? events[0] ?? null;

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) track.stop();
      }
    };
  }, []);

  async function handleToggleCamera() {
    if (cameraActive) {
      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) track.stop();
        streamRef.current = null;
      }
      setCameraActive(false);
      return;
    }

    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      onNotify("err", "Camera API unavailable in this browser.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" }
      });
      streamRef.current = stream;
      setCameraActive(true);
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
    } catch (err) {
      onNotify("err", err instanceof Error ? err.message : "Camera permission denied");
    }
  }

  return (
    <div className="page-container">
      <div className="row-between" style={{ flexWrap: "wrap", marginBottom: 18 }}>
        <div>
          <h1 className="display" style={{ fontSize: 25, color: "var(--navy-900)" }}>
            {t.opsTitle}
          </h1>
          <p style={{ fontSize: 13.5, color: "var(--text-secondary)", marginTop: 2 }}>{t.opsSub}</p>
        </div>

        <div className="row-wrap">
          <button
            type="button"
            className={`pill-btn sm ${sessionIdentity?.role === "GATE_STAFF" ? "green" : "white"}`}
            disabled={busy}
            onClick={() => onSwitchRoleEmail("gate@grayson.example")}
          >
            Staff Role
          </button>
          <button
            type="button"
            className={`pill-btn sm ${sessionIdentity?.role === "ORGANIZER_ADMIN" ? "gold" : "white"}`}
            disabled={busy}
            onClick={() => onSwitchRoleEmail("organizer@bananas.example")}
          >
            Organizer Admin
          </button>
        </div>
      </div>

      {/* Sub-navigation + Event selector */}
      <div className="row-between" style={{ flexWrap: "wrap", marginBottom: 20 }}>
        <div className="segmented-control">
          <button
            type="button"
            className={`seg-btn ${opsTab === "analytics" ? "active" : ""}`}
            onClick={() => setOpsTab("analytics")}
          >
            {t.opsTabAnalytics}
          </button>
          <button
            type="button"
            className={`seg-btn ${opsTab === "scanner" ? "active" : ""}`}
            onClick={() => setOpsTab("scanner")}
          >
            {t.opsTabScanner}
          </button>
        </div>

        <div className="row-wrap" style={{ minWidth: 280 }}>
          <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text-muted)" }}>
            {t.opsSelectEventLabel}:
          </span>
          <select
            className="field-select"
            style={{ width: "auto", minWidth: 240 }}
            value={selectedEvent?.id ?? ""}
            onChange={(e) => onSelectEventId(e.target.value)}
          >
            {events.map((ev) => (
              <option key={ev.id} value={ev.id}>
                [{ev.policyConfig.jurisdictionCode}] {ev.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* TAB A: OFFLINE VENUE GATE SCANNER */}
      {opsTab === "scanner" && selectedEvent && (
        <div className="ops-grid-2">
          <div className="navy-cap-card">
            <div className="navy-cap-header">
              <span>{t.scannerTitle}</span>
              <QrScanIcon size={20} />
            </div>
            <div className="card-padded stack-md">
              <p style={{ fontSize: 13.5, color: "var(--text-secondary)" }}>{t.scannerDesc}</p>

              {cameraActive && (
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  style={{ width: "100%", maxHeight: 220, borderRadius: 12 }}
                />
              )}

              <textarea
                className="field-textarea mono"
                rows={4}
                style={{ fontSize: 12 }}
                placeholder={t.scannerInputPlaceholder}
                value={scannerToken}
                onChange={(e) => onChangeScannerToken(e.target.value)}
              />

              <div className="row-wrap">
                <button
                  type="button"
                  className="pill-btn white sm"
                  onClick={() => void handleToggleCamera()}
                >
                  {cameraActive ? t.stopCameraBtn : t.startCameraBtn}
                </button>
                <button
                  type="button"
                  className="pill-btn navy sm"
                  onClick={onOfflineVerify}
                >
                  {t.offlineVerifyBtn}
                </button>
                <button
                  type="button"
                  className="pill-btn gold sm"
                  disabled={!offlineResult?.valid}
                  onClick={onQueueOfflineScan}
                >
                  {t.queueOfflineBtn}
                </button>
                <button
                  type="button"
                  className="pill-btn green sm"
                  disabled={busy || !scannerToken.trim()}
                  onClick={onCommitGateCheckIn}
                >
                  {t.commitCheckInBtn}
                </button>
              </div>

              {offlineQueue.length > 0 && (
                <button
                  type="button"
                  className="pill-btn green full sm"
                  disabled={busy}
                  onClick={onSyncOfflineQueue}
                >
                  {t.syncQueuePrefix} {offlineQueue.length} {t.syncQueueSuffix}
                </button>
              )}

              {offlineResult && (
                <div
                  style={{
                    borderRadius: 12,
                    padding: 14,
                    background: offlineResult.valid ? "var(--green-100)" : "var(--crimson-100)",
                    color: offlineResult.valid ? "#065f2a" : "#991b1b",
                    border: `1.5px solid ${offlineResult.valid ? "#86efac" : "#fca5a5"}`,
                    fontWeight: 700,
                    fontSize: 13
                  }}
                >
                  {offlineResult.valid ? (
                    <div className="row-wrap" style={{ gap: 8 }}>
                      <CheckCircleIcon size={18} />
                      <span>
                        {t.admitEligibleStamp} ({offlineResult.payload?.tid})
                      </span>
                    </div>
                  ) : (
                    <div>
                      {t.gateDeniedStamp} [{offlineResult.reasonCode}]: {offlineResult.reasonMessage}
                    </div>
                  )}
                </div>
              )}

              {onlineReceipt && (
                <div
                  className="mono"
                  style={{
                    fontSize: 11.5,
                    background: "var(--navy-50)",
                    padding: 12,
                    borderRadius: 10,
                    wordBreak: "break-all"
                  }}
                >
                  {onlineReceipt}
                </div>
              )}
            </div>
          </div>

          <div className="navy-cap-card">
            <div className="navy-cap-header">
              <span>Event Verification Bundle</span>
              <ShieldIcon size={20} />
            </div>
            <div className="card-padded stack-md">
              {gateBundle && (
                <>
                  <div>
                    <div style={{ fontSize: 11.5, fontWeight: 700, color: "var(--text-muted)" }}>
                      ED25519 PUBLIC KEY
                    </div>
                    <div
                      className="mono"
                      style={{
                        fontSize: 11.5,
                        wordBreak: "break-all",
                        marginTop: 4,
                        background: "var(--surface-canvas)",
                        padding: 10,
                        borderRadius: 8
                      }}
                    >
                      {gateBundle.eventPublicKeyHex}
                    </div>
                  </div>

                  <div className="row-wrap">
                    <span className="tag-pill crimson">
                      Revoked CRL: {gateBundle.revocationList.revokedTicketIds.length}
                    </span>
                    <span className="tag-pill green">
                      Checked In: {gateBundle.checkedInTicketIds.length}
                    </span>
                    <span className="tag-pill gold">Offline Queue: {offlineQueue.length}</span>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB B: ANTI-SCALPING TELEMETRY, LOTTERY ADMIN & COMPLIANCE */}
      {opsTab === "analytics" && telemetry && selectedEvent && (
        <div>
          <div className="kpi-grid">
            <div className="kpi-card">
              <div className="kpi-label">{t.statFanSavings}</div>
              <div className="kpi-val green">
                {formatCents(
                  telemetry.metrics.estimatedFanSavingsCents,
                  telemetry.currency,
                  t.intlLocale
                )}
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">{t.statResales}</div>
              <div className="kpi-val">{telemetry.metrics.faceValueResalesCompleted}</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">{t.statSubsidy}</div>
              <div className="kpi-val">
                {formatCents(
                  telemetry.metrics.organizerNetSubsidyCents,
                  telemetry.currency,
                  t.intlLocale
                )}
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">{t.statAttendance}</div>
              <div className="kpi-val">
                {telemetry.metrics.attendanceRatePct}% /{" "}
                {formatCents(0, telemetry.currency, t.intlLocale)}
              </div>
            </div>
          </div>

          <div className="card card-padded" style={{ marginBottom: 18 }}>
            <div className="row-between" style={{ flexWrap: "wrap" }}>
              <div>
                <strong style={{ fontSize: 15, color: "var(--navy-900)" }}>{t.opsWorkersTitle}</strong>
                {selectedEvent.lotteryStatus === "OPEN" && (
                  <div className="row-wrap" style={{ marginTop: 10 }}>
                    <input
                      className="field-input"
                      style={{ width: 260 }}
                      value={beacon}
                      onChange={(e) => setBeacon(e.target.value)}
                    />
                    <button
                      type="button"
                      className="pill-btn green sm"
                      disabled={busy}
                      onClick={() => onDrawLottery(selectedEvent.id, beacon)}
                    >
                      {t.opsDrawLotteryBtn}
                    </button>
                  </div>
                )}
              </div>
              <div className="row-wrap">
                <button
                  type="button"
                  className="pill-btn white sm"
                  disabled={busy}
                  onClick={onRunExpireOffers}
                >
                  {t.expireOffersBtn}
                </button>
                <button
                  type="button"
                  className="pill-btn gold sm"
                  disabled={busy}
                  onClick={onRunReleaseSettlements}
                >
                  {t.releaseSettlementsBtn}
                </button>
              </div>
            </div>
          </div>

          <div className="ops-grid-2">
            <div className="navy-cap-card">
              <div className="navy-cap-header">
                <span>{t.opsAuditLedgerTitle}</span>
                <span className="tag-pill gold">{telemetry.recentAuditTrail.length}</span>
              </div>
              <div className="card-padded stack-sm">
                {telemetry.recentAuditTrail.map((log) => (
                  <div
                    key={log.id}
                    style={{
                      paddingBottom: 10,
                      borderBottom: "1px solid var(--border-light)",
                      fontSize: 12.5
                    }}
                  >
                    <div className="row-between">
                      <span className="tag-pill navy">{log.action}</span>
                      <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                        {new Date(log.createdAt).toLocaleTimeString(t.intlLocale)}
                      </span>
                    </div>
                    <div className="audit-chip-list">
                      {Object.entries(log.metadata).map(([k, v]) => (
                        <span key={k} className="audit-chip">
                          {k}: {formatMetaValue(k, v, telemetry.currency, t.intlLocale)}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="navy-cap-card">
              <div className="navy-cap-header">
                <span>{t.opsComplianceTitle}</span>
                <span className="tag-pill gold">
                  {telemetry.policyConfig.jurisdictionCode} · {telemetry.currency}
                </span>
              </div>
              <div className="card-padded">
                <div className="policy-spec-grid">
                  <div className="policy-spec-item">
                    <div className="kpi-label">Transfer Mode</div>
                    <strong style={{ fontSize: 12.5 }}>{telemetry.policyConfig.transferMode}</strong>
                  </div>
                  <div className="policy-spec-item">
                    <div className="kpi-label">Resale Price Cap</div>
                    <strong style={{ fontSize: 13, color: "var(--green-600)" }}>
                      {Math.round(telemetry.policyConfig.resalePriceCapBps / 100)}% HARD CAP
                    </strong>
                  </div>
                  <div className="policy-spec-item">
                    <div className="kpi-label">Fee Absorption</div>
                    <strong style={{ fontSize: 12.5 }}>
                      {telemetry.policyConfig.feeAbsorptionPolicy}
                    </strong>
                  </div>
                  <div className="policy-spec-item">
                    <div className="kpi-label">KYC Level</div>
                    <strong style={{ fontSize: 12.5 }}>
                      {telemetry.policyConfig.identityVerificationLevel}
                    </strong>
                  </div>
                  <div className="policy-spec-item">
                    <div className="kpi-label">Refund Window</div>
                    <strong style={{ fontSize: 13 }}>
                      {telemetry.policyConfig.nativeRefundWindowDays} days
                    </strong>
                  </div>
                  <div className="policy-spec-item">
                    <div className="kpi-label">QR Unlock / TTL</div>
                    <strong style={{ fontSize: 13 }}>
                      T-{telemetry.policyConfig.credentialRevealHoursBeforeStart}h ·{" "}
                      {telemetry.policyConfig.credentialTokenTtlSeconds}s
                    </strong>
                  </div>
                  <div className="policy-spec-item">
                    <div className="kpi-label">GDPR Art. 17</div>
                    <span
                      className={`tag-pill ${
                        telemetry.policyConfig.gdprErasureEnabled ? "green" : "navy"
                      }`}
                    >
                      {telemetry.policyConfig.gdprErasureEnabled ? "ENABLED" : "OFF"}
                    </span>
                  </div>
                  <div className="policy-spec-item">
                    <div className="kpi-label">PSD2 SCA</div>
                    <span
                      className={`tag-pill ${
                        telemetry.policyConfig.requireStrongCustomerAuth ? "green" : "navy"
                      }`}
                    >
                      {telemetry.policyConfig.requireStrongCustomerAuth ? "ENABLED" : "OFF"}
                    </span>
                  </div>
                </div>

                <details style={{ marginTop: 14, fontSize: 12 }}>
                  <summary style={{ cursor: "pointer", fontWeight: 700, color: "var(--text-muted)" }}>
                    {t.viewRawJson}
                  </summary>
                  <pre
                    className="mono"
                    style={{
                      marginTop: 8,
                      padding: 12,
                      borderRadius: 10,
                      background: "var(--surface-canvas)",
                      overflowX: "auto",
                      fontSize: 11
                    }}
                  >
                    {JSON.stringify(telemetry.policyConfig, null, 2)}
                  </pre>
                </details>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
