"use client";

import { useSaleDeadline } from "@/lib/useSaleDeadline";

import { useSite } from "./Site";
import { useEffect, useState } from "react";
import { usePassCamera, type CameraError } from "@/lib/usePassCamera";
import type { FairPassVerificationResult } from "@ihatestubhub/core";
import {
  formatCents,
  type EventRecord,
  type IdentityRecord,
  type OfflineGateBundle,
  type TelemetryResponse
} from "@/lib/api";
import { verificationLabel, type UiStrings } from "@/lib/i18n";
import { CheckCircleIcon, QrScanIcon, ShieldIcon } from "./Icons";
import type { OperationsText } from "@/lib/operations-messages";
import type { QueuedOfflineScan } from "@/lib/useOfflineQueue";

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
  storageError: boolean;
  gateId: string;
  onGateChange: (value: string) => void;
  queueLoading: boolean;
  legacyQueue: boolean;
  onRecoverQueue: () => void;
  busy: boolean;
  demo: boolean;
  assignedGate?: string;
  laneMessages?: OperationsText;
  connected: boolean;
  entryReview?: "entryUncertain" | "entryMissing" | "blocked";
  gateUnavailable: boolean;
  onCheckEntry: () => void;
  onSwitchRoleEmail: (email: string) => void;
  onOfflineVerify: () => void;
  onQueueOfflineScan: (gateId: string) => void;
  onCommitGateCheckIn: (gateId: string) => void;
  onSyncOfflineQueue: () => void;
  onRunExpireOffers: () => void;
  onRunReleaseSettlements: () => void;
  onDrawLottery: (eventId: string, beacon: string) => void;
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
  storageError,
  gateId,
  onGateChange,
  queueLoading,
  legacyQueue,
  onRecoverQueue,
  busy,
  demo,
  assignedGate,
  laneMessages,
  connected,
  entryReview,
  gateUnavailable,
  onCheckEntry,
  onSwitchRoleEmail,
  onOfflineVerify,
  onQueueOfflineScan,
  onCommitGateCheckIn,
  onSyncOfflineQueue,
  onRunExpireOffers,
  onRunReleaseSettlements,
  onDrawLottery
}: VenueOpsViewProps) {
  const { features } = useSite();
  const [opsTab, setOpsTab] = useState<"scanner" | "analytics">(sessionIdentity?.role === "GATE_STAFF" ? "scanner" : "analytics");
  const [beacon, setBeacon] = useState("drand-public-beacon-20261220");
  const [camera, setCamera] = useState<"idle" | "active" | CameraError>("idle");
  const cameraActive = camera === "active";
  const staff = sessionIdentity?.role === "GATE_STAFF" || sessionIdentity?.role === "ORGANIZER_ADMIN";
  const waiting = entryReview === "entryUncertain";
  const queueBlocked = queueLoading || storageError || legacyQueue;
  const canRecord = staff && !busy && !waiting && !cameraActive && !queueBlocked && gateId.trim().length > 0;
  useEffect(() => {
    // Load the fallback decoder before a connection loss, even if the camera is still closed.
    if (assignedGate && connected) void import("jsqr").catch(() => {});
  }, [assignedGate, connected]);
  const selectedEvent = events.find((e) => e.id === selectedEventId) ?? events[0] ?? null;
  const drawDeadline = selectedEvent ? Date.parse(selectedEvent.startsAt) : NaN;
  const beforeStart = useSaleDeadline(drawDeadline);
  const videoRef = usePassCamera({
    active: (staff || demo) && cameraActive && opsTab === "scanner",
    scope: selectedEventId,
    mode: "pass",
    onRead: token => {
      onChangeScannerToken(token);
      setCamera("idle");
    },
    onError: setCamera
  });

  if (!staff && !demo) return <p role="status" className="page-container">{t.staffRequired}</p>;

  return (
    <div className="page-container">
      {!assignedGate && <><div className="row-between" style={{ flexWrap: "wrap", marginBottom: 18 }}>
        <div>
          <h1 className="display" style={{ fontSize: 25, color: "var(--navy-900)" }}>
            {t.opsTitle}
          </h1>
          <p style={{ fontSize: 13.5, color: "var(--text-secondary)", marginTop: 2 }}>{t.opsSub}</p>
        </div>

        {demo && <div className="row-wrap">
          <button
            type="button"
            className={`pill-btn sm ${sessionIdentity?.role === "GATE_STAFF" ? "green" : "white"}`}
            disabled={busy || cameraActive}
            aria-pressed={sessionIdentity?.role === "GATE_STAFF"}
            onClick={() => onSwitchRoleEmail("gate@grayson.example")}
          >
            {t.staff}
          </button>
          <button
            type="button"
            className={`pill-btn sm ${sessionIdentity?.role === "ORGANIZER_ADMIN" ? "gold" : "white"}`}
            disabled={busy || cameraActive}
            aria-pressed={sessionIdentity?.role === "ORGANIZER_ADMIN"}
            onClick={() => onSwitchRoleEmail("organizer@bananas.example")}
          >
            {t.admin}
          </button>
        </div>}
      </div>

      {/* Sub-navigation + Event selector */}
      <div className="row-between" style={{ flexWrap: "wrap", marginBottom: 20 }}>
        <div className="segmented-control">
          <button
            type="button"
            aria-pressed={opsTab === "analytics"}
            className={`seg-btn ${opsTab === "analytics" ? "active" : ""}`}
            onClick={() => { setCamera("idle"); setOpsTab("analytics"); }}
          >
            {t.opsTabAnalytics}
          </button>
          <button
            type="button"
            aria-pressed={opsTab === "scanner"}
            className={`seg-btn ${opsTab === "scanner" ? "active" : ""}`}
            onClick={() => setOpsTab("scanner")}
          >
            {t.opsTabScanner}
          </button>
        </div>

        <div className="row-wrap" style={{ maxWidth: "100%" }}>
          <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text-muted)" }}>
            {t.opsSelectEventLabel}:
          </span>
          <select
            className="field-select"
            style={{ width: "auto", minWidth: 0, maxWidth: "100%" }}
            aria-label={t.opsSelectEventLabel}
            value={selectedEvent?.id ?? ""}
            disabled={busy}
            onChange={(e) => { setCamera("idle"); onSelectEventId(e.target.value); }}
          >
            {events.map((ev) => (
              <option key={ev.id} value={ev.id}>
                [{ev.policyConfig.jurisdictionCode}] {ev.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      </>}
      {/* TAB A: OFFLINE VENUE GATE SCANNER */}
      {opsTab === "scanner" && selectedEvent && (
        <div className="ops-grid-2" style={assignedGate ? { gridTemplateColumns: "minmax(0,1fr)" } : undefined}>
          <div className="navy-cap-card">
            <div className="navy-cap-header">
              <span>{assignedGate ? t.opsTabScanner : t.scannerTitle}</span>
              <QrScanIcon size={20} />
            </div>
            <div className="card-padded stack-md">
              <p style={{ fontSize: 13.5, color: "var(--text-secondary)" }}>{t.scannerDesc}</p>

              {laneMessages && gateBundle && (
                <small>
                  {laneMessages.verifiedAt.replace("{time}", new Date(
                    gateBundle.revocationList.generatedAtUnixSec * 1000
                  ).toLocaleTimeString(t.intlLocale))}
                </small>
              )}
              {laneMessages && entryReview && (
                <p role="alert" className="work-error">{laneMessages[entryReview]}</p>
              )}
              {laneMessages && gateUnavailable && connected && (
                <p role="alert" className="work-connection">{laneMessages.gateUnavailable}</p>
              )}
              {laneMessages && (waiting || entryReview === "entryMissing" || gateUnavailable) && (
                <button
                  type="button"
                  className="pill-btn navy sm"
                  disabled={busy || !connected || cameraActive}
                  onClick={onCheckEntry}
                >
                  {entryReview && entryReview !== "blocked" ? laneMessages.checkEntry : laneMessages.refresh}
                </button>
              )}
              {laneMessages && !connected && !waiting && entryReview !== "entryMissing" && (
                <p role="alert" className="work-connection">{gateBundle ? laneMessages.offline : laneMessages.notReady}</p>
              )}
              {laneMessages && connected && !waiting && offlineQueue.some(scan => !scan.reason) && (
                <p aria-live="polite" className="work-connection">{laneMessages.syncReady}</p>
              )}
              {!staff && <strong style={{ fontSize: 13 }}>{t.staffRequired}</strong>}
              <label className="row-wrap">
                <strong>{t.gateLabel}</strong>
                <input
                  className="field-input" maxLength={64} style={{ flex: 1, minWidth: 100 }}
                  value={gateId} readOnly={!!assignedGate} disabled={!staff || busy || cameraActive}
                  onChange={e => {
                    onGateChange(e.target.value);
                    onChangeScannerToken("");
                  }}
                />
              </label>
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
                disabled={busy || cameraActive || waiting}
                aria-label={t.scannerInputPlaceholder}
                style={{ fontSize: 12 }}
                placeholder={t.scannerInputPlaceholder}
                value={scannerToken}
                onChange={(e) => {
                  setCamera("idle");
                  onChangeScannerToken(e.target.value);
                }}
              />

              {(camera === "denied" || camera === "unavailable") && (
                <p role="alert" className="work-error">
                  {camera === "denied" ? t.cameraUnavailable : t.cameraFallback}
                </p>
              )}

              <div className="row-wrap">
                <button
                  type="button"
                  className="pill-btn white sm"
                  disabled={busy || waiting}
                  onClick={() => {
                    if (!cameraActive) onChangeScannerToken("");
                    setCamera(cameraActive ? "idle" : "active");
                  }}
                >
                  {cameraActive ? t.stopCameraBtn : t.startCameraBtn}
                </button>
                <button
                  type="button"
                  className="pill-btn navy sm"
                  disabled={busy || waiting || cameraActive || queueBlocked || !gateBundle || !scannerToken.trim()}
                  onClick={onOfflineVerify}
                >
                  {t.offlineVerifyBtn}
                </button>
                <button
                  type="button"
                  className="pill-btn gold sm"
                  disabled={!canRecord || !offlineResult?.valid}
                  onClick={() => onQueueOfflineScan(gateId.trim())}
                >
                  {t.queueOfflineBtn}
                </button>
                <button
                  type="button"
                  className="pill-btn green sm"
                  disabled={!connected || !canRecord || !scannerToken.trim() || (!!assignedGate && (!gateBundle || gateUnavailable))}
                  onClick={() => onCommitGateCheckIn(gateId.trim())}
                >
                  {t.commitCheckInBtn}
                </button>
              </div>

              {storageError && <p role="alert">{t.queueStorageError}</p>}
              {legacyQueue && (assignedGate ? (
                <button type="button" className="pill-btn navy sm" disabled={busy} onClick={onRecoverQueue}>
                  {t.recoverLaneScans}
                </button>
              ) : <p role="alert">{t.legacyScanWarning}</p>)}
              {offlineQueue.filter((scan) => scan.reason).map((scan) => (
                <p key={scan.ticketId} role="alert">{t.scanRetained} · {scan.ticketId} · {scan.reason}</p>
              ))}
              {offlineQueue.length > 0 && (
                <button
                  type="button"
                  className="pill-btn green full sm"
                  disabled={!connected || !staff || busy || waiting || cameraActive || queueBlocked}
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
                    background: offlineResult.valid ? "var(--gold-100)" : "var(--crimson-100)",
                    color: offlineResult.valid ? "var(--navy-900)" : "#991b1b",
                    border: `1.5px solid ${offlineResult.valid ? "var(--gold-500)" : "#fca5a5"}`,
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
                      {t.gateDeniedStamp} [{offlineResult.reasonCode}] · {laneMessages
                        ? offlineResult.reasonCode === "DUPLICATE_SCAN" ? laneMessages.blocked : laneMessages.invalidPass
                        : offlineResult.reasonMessage}
                    </div>
                  )}
                </div>
              )}

              {onlineReceipt && (
                <div
                  role="status"
                  style={{
                    fontSize: 16,
                    fontWeight: 700,
                    color: "#065f2a",
                    background: "var(--green-100)",
                    padding: 12,
                    borderRadius: 10,
                    overflowWrap: "anywhere"
                  }}
                >
                  {onlineReceipt}
                </div>
              )}
            </div>
          </div>

          {!assignedGate && <div className="navy-cap-card">
            <div className="navy-cap-header">
              <span>{t.bundle}</span>
              <ShieldIcon size={20} />
            </div>
            <div className="card-padded stack-md">
              {gateBundle && (
                <>
                  <div>
                    <div style={{ fontSize: 11.5, fontWeight: 700, color: "var(--text-muted)" }}>
                      {t.publicKey}
                    </div>
                    <div
                      className="mono"
                      style={{
                        fontSize: 11.5,
                        overflowWrap: "anywhere",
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
                      {t.revoked}: {gateBundle.revocationList.revokedTicketIds.length}
                    </span>
                    <span className="tag-pill green">
                      {t.checkedIn}: {gateBundle.checkedInTicketIds.length}
                    </span>
                    <span className="tag-pill gold">{t.queued}: {offlineQueue.length}</span>
                  </div>
                </>
              )}
            </div>
          </div>}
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
                {features.lottery && selectedEvent.allocation !== "DIRECT" && selectedEvent.lotteryStatus === "OPEN" && (
                  <div className="row-wrap" style={{ marginTop: 10 }}>
                    <input
                      className="field-input"
                      style={{ width: 260 }}
                      aria-label={t.drawBeacon}
                      disabled={!beforeStart || busy}
                      value={beacon}
                      onChange={(e) => setBeacon(e.target.value)}
                    />
                    <button
                      type="button"
                      className="pill-btn green sm"
                      disabled={busy || !beforeStart}
                      onClick={() => { if (Date.now() < drawDeadline) onDrawLottery(selectedEvent.id, beacon); }}
                    >
                      {beforeStart ? t.opsDrawLotteryBtn : t.salesClosed}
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
                    <div className="kpi-label">{t.transferMode}</div>
                    <strong style={{ fontSize: 12.5 }}>{telemetry.policyConfig.transferMode === "DIRECT_TRANSFER_ALLOWED" ? t.direct : t.exchangeOnly}</strong>
                  </div>
                  <div className="policy-spec-item">
                    <div className="kpi-label">{t.priceCap}</div>
                    <strong style={{ fontSize: 13, color: "var(--green-600)" }}>
                      {Math.round(telemetry.policyConfig.resalePriceCapBps / 100)}% HARD CAP
                    </strong>
                  </div>
                  <div className="policy-spec-item">
                    <div className="kpi-label">{t.fees}</div>
                    <strong style={{ fontSize: 12.5 }}>
                      {telemetry.policyConfig.feeAbsorptionPolicy === "ORGANIZER_ABSORBS" ? t.organizerFees :
                        telemetry.policyConfig.feeAbsorptionPolicy === "AT_COST_PASSTHROUGH" ? t.buyerFees : t.sharedFees}
                    </strong>
                  </div>
                  <div className="policy-spec-item">
                    <div className="kpi-label">{t.kycTierLabel}</div>
                    <strong style={{ fontSize: 12.5 }}>
                      {verificationLabel(telemetry.policyConfig.identityVerificationLevel, t)}
                    </strong>
                  </div>
                  <div className="policy-spec-item">
                    <div className="kpi-label">{t.refundWindow}</div>
                    <strong style={{ fontSize: 13 }}>
                      {new Intl.NumberFormat(t.intlLocale, { style: "unit", unit: "day" }).format(telemetry.policyConfig.nativeRefundWindowDays)}
                    </strong>
                  </div>
                  <div className="policy-spec-item">
                    <div className="kpi-label">{t.unlock}</div>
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
                      {telemetry.policyConfig.gdprErasureEnabled ? t.enabled : t.disabled}
                    </span>
                  </div>
                  <div className="policy-spec-item">
                    <div className="kpi-label">PSD2 SCA</div>
                    <span
                      className={`tag-pill ${
                        telemetry.policyConfig.requireStrongCustomerAuth ? "green" : "navy"
                      }`}
                    >
                      {telemetry.policyConfig.requireStrongCustomerAuth ? t.enabled : t.disabled}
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
