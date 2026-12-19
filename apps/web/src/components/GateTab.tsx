"use client";

import { useEffect, useRef, useState } from "react";
import type { FairPassVerificationResult } from "@ihatestubhub/core";
import type { EventRecord, OfflineGateBundle, TicketRecord } from "@/lib/api";
import type { UiStrings } from "@/lib/i18n";

export interface QueuedOfflineScan {
  token: string;
  gateId: string;
  scannedAtUnixSec: number;
  ticketId: string;
}

export interface IssuedPassState {
  ticketId: string;
  seatLabel: string;
  credentialVersion: number;
  token: string;
  qrUrl: string;
  expiresAtUnixSec: number;
  ttlSeconds: number;
}

interface GateTabProps {
  t: UiStrings;
  selectedEvent: EventRecord;
  myTickets: TicketRecord[];
  gateBundle: OfflineGateBundle | null;
  busy: boolean;
  bypassDelayDemo: boolean;
  onToggleBypassDelay: (val: boolean) => void;
  issuedPass: IssuedPassState | null;
  scannerInputToken: string;
  onChangeScannerInputToken: (token: string) => void;
  offlineResult: FairPassVerificationResult | null;
  onlineGateReceipt: string | null;
  offlineQueue: QueuedOfflineScan[];
  onIssuePass: (ticket: TicketRecord) => void;
  onOfflineVerify: () => void;
  onQueueOfflineScan: () => void;
  onCommitGateCheckIn: () => void;
  onSyncOfflineQueue: () => void;
  onNotify: (type: "ok" | "err", text: string) => void;
}

export function GateTab({
  t,
  selectedEvent,
  myTickets,
  gateBundle,
  busy,
  bypassDelayDemo,
  onToggleBypassDelay,
  issuedPass,
  scannerInputToken,
  onChangeScannerInputToken,
  offlineResult,
  onlineGateReceipt,
  offlineQueue,
  onIssuePass,
  onOfflineVerify,
  onQueueOfflineScan,
  onCommitGateCheckIn,
  onSyncOfflineQueue,
  onNotify
}: GateTabProps) {
  const [nowUnixSec, setNowUnixSec] = useState(() => Math.floor(Date.now() / 1000));
  const [cameraActive, setCameraActive] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    if (!issuedPass) return;
    setNowUnixSec(Math.floor(Date.now() / 1000));
    const timer = setInterval(() => {
      setNowUnixSec(Math.floor(Date.now() / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [issuedPass]);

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
      onNotify("err", t.msgCameraUnsupported);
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

      const BarcodeDetectorCtor = (
        window as unknown as {
          BarcodeDetector?: new (opts: { formats: string[] }) => {
            detect: (el: HTMLVideoElement) => Promise<Array<{ rawValue: string }>>;
          };
        }
      ).BarcodeDetector;

      if (!BarcodeDetectorCtor) {
        onNotify("ok", t.msgCameraNoDetector);
        return;
      }

      const detector = new BarcodeDetectorCtor({ formats: ["qr_code"] });
      const scanLoop = async () => {
        if (!streamRef.current || !videoRef.current) return;
        try {
          const codes = await detector.detect(videoRef.current);
          if (codes[0]?.rawValue) {
            onChangeScannerInputToken(codes[0].rawValue);
            onNotify("ok", t.msgCameraScanned);
            for (const track of streamRef.current.getTracks()) track.stop();
            streamRef.current = null;
            setCameraActive(false);
            return;
          }
        } catch {
          // Ignore single-frame decode errors
        }
        requestAnimationFrame(() => void scanLoop());
      };
      requestAnimationFrame(() => void scanLoop());
    } catch (err) {
      onNotify(
        "err",
        `${t.msgCameraUnsupported} (${err instanceof Error ? err.message : "Permission denied"})`
      );
    }
  }

  const activeTickets = myTickets.filter((ticket) => ticket.status === "ACTIVE");
  const remainingSec = issuedPass ? Math.max(0, issuedPass.expiresAtUnixSec - nowUnixSec) : 0;
  const ttlPct = issuedPass
    ? Math.max(0, Math.min(100, Math.round((remainingSec / Math.max(1, issuedPass.ttlSeconds)) * 100)))
    : 0;

  return (
    <div className="grid-2-even">
      {/* LEFT: HANDHELD STADIUM FAIRPASS WALLET */}
      <div className="panel">
        <h2 className="panel-title">{t.gateWalletTitle}</h2>
        <p className="panel-desc">
          {t.gateWalletDescPrefix} {selectedEvent.policyConfig.credentialRevealHoursBeforeStart}{" "}
          {t.gateWalletDescMid} {selectedEvent.policyConfig.credentialTokenTtlSeconds}{" "}
          {t.gateWalletDescSuffix}
        </p>

        <label className="checkbox-row" style={{ marginBottom: 14 }}>
          <input
            type="checkbox"
            checked={bypassDelayDemo}
            onChange={(e) => onToggleBypassDelay(e.target.checked)}
          />
          <span>{t.bypassDelayLabel}</span>
        </label>

        {activeTickets.length === 0 ? (
          <div className="receipt-box">{t.noActiveTicketsForGate}</div>
        ) : (
          <div className="stack-sm">
            {activeTickets.map((tkt) => (
              <div key={tkt.id} className="ticket-stub" style={{ marginBottom: 0 }}>
                <div className="stub-spine active-emerald">
                  <span className="stub-spine-text">FP1</span>
                </div>
                <div className="stub-body" style={{ padding: "10px 14px" }}>
                  <div className="stub-seat" style={{ fontSize: 16 }}>
                    {tkt.seatLabel}
                  </div>
                  <div className="mono" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                    {tkt.id} · v{tkt.credentialVersion}
                  </div>
                </div>
                <div className="stub-actions" style={{ minWidth: 180, padding: "10px 12px" }}>
                  <button
                    type="button"
                    className="btn sm"
                    disabled={busy}
                    onClick={() => onIssuePass(tkt)}
                  >
                    {t.issueQrBtn}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {issuedPass && (
          <div className="fairpass-card">
            <div className="fairpass-header">
              <span>{t.passCardHeader}</span>
              <span className="badge marigold">v{issuedPass.credentialVersion}</span>
            </div>
            <div className="holo-bar" aria-hidden="true" />

            <div className="fairpass-body">
              <div className="qr-frame">
                <img src={issuedPass.qrUrl} alt="FairPass Ed25519 QR" width={186} height={186} />
                <span className="mono" style={{ fontSize: 10, fontWeight: 600 }}>
                  {issuedPass.seatLabel} · ED25519
                </span>
              </div>

              <div className="stack-sm">
                <div>
                  <div className="row-gap" style={{ justifyContent: "space-between" }}>
                    <span className="label-xs" style={{ marginBottom: 0 }}>
                      {t.passTtlRemaining}
                    </span>
                    <span
                      className={`badge ${
                        remainingSec === 0 ? "crimson" : remainingSec < 60 ? "marigold" : "emerald"
                      }`}
                    >
                      {remainingSec > 0 ? `${remainingSec}s` : t.passExpired}
                    </span>
                  </div>
                  <div className="ttl-track">
                    <div
                      className={`ttl-fill ${
                        remainingSec === 0 ? "expired" : remainingSec < 60 ? "warn" : ""
                      }`}
                      style={{ width: `${ttlPct}%` }}
                    />
                  </div>
                </div>

                <div>
                  <span className="label-xs">{t.compactTokenLabel}</span>
                  <textarea className="textarea" rows={5} readOnly value={issuedPass.token} />
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* RIGHT: OFFLINE TURNSTILE GATE SCANNER */}
      <div className="panel">
        <h2 className="panel-title">{t.gateScannerTitle}</h2>
        <p className="panel-desc">{t.gateScannerDesc}</p>

        {gateBundle && (
          <div className="receipt-box" style={{ marginBottom: 14 }}>
            <div style={{ wordBreak: "break-all" }}>
              <strong>{t.pubkeyLabel}:</strong>{" "}
              <span style={{ fontSize: 11 }}>{gateBundle.eventPublicKeyHex}</span>
            </div>
            <div className="row-gap" style={{ marginTop: 8 }}>
              <span className="badge crimson">
                {t.crlRevokedLabel}: {gateBundle.revocationList.revokedTicketIds.length}
              </span>
              <span className="badge emerald">
                {t.checkedInLabel}: {gateBundle.checkedInTicketIds.length}
              </span>
              <span className="badge marigold">
                {t.localQueueLabel}: {offlineQueue.length}
              </span>
            </div>
          </div>
        )}

        <div className="stack-sm">
          {cameraActive && (
            <video
              ref={videoRef}
              playsInline
              muted
              style={{ width: "100%", maxHeight: 220, border: "2px solid var(--ink)" }}
            />
          )}

          <textarea
            className="textarea"
            rows={4}
            placeholder={t.scannerPlaceholder}
            value={scannerInputToken}
            onChange={(e) => onChangeScannerInputToken(e.target.value)}
          />

          <div className="row-gap">
            <button type="button" className="btn secondary sm" onClick={() => void handleToggleCamera()}>
              {cameraActive ? t.stopCameraBtn : t.startCameraBtn}
            </button>
            <button type="button" className="btn secondary sm" onClick={onOfflineVerify}>
              {t.offlineVerifyBtn}
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={!offlineResult?.valid}
              onClick={onQueueOfflineScan}
            >
              {t.queueOfflineBtn}
            </button>
            <button
              type="button"
              className="btn emerald sm"
              disabled={busy || !scannerInputToken.trim()}
              onClick={onCommitGateCheckIn}
            >
              {t.onlineCheckInBtn}
            </button>
          </div>

          {offlineQueue.length > 0 && (
            <button
              type="button"
              className="btn emerald"
              disabled={busy}
              onClick={onSyncOfflineQueue}
            >
              {t.syncQueueBtnPrefix} {offlineQueue.length} {t.syncQueueBtnSuffix}
            </button>
          )}
        </div>

        {offlineResult && (
          <div className={`gate-stamp ${offlineResult.valid ? "admitted" : "denied"}`}>
            {offlineResult.valid ? (
              <div>
                <div>{t.offlineVerifiedStamp}</div>
                <div style={{ fontSize: 11, marginTop: 4, fontWeight: 500 }}>
                  ticket={offlineResult.payload?.tid} · v{offlineResult.payload?.cv}
                </div>
              </div>
            ) : (
              <div>
                <div>
                  {t.offlineRejectedStamp} [{offlineResult.reasonCode}]
                </div>
                <div style={{ fontSize: 11, marginTop: 4, fontWeight: 500 }}>
                  {offlineResult.reasonMessage}
                </div>
              </div>
            )}
          </div>
        )}

        {onlineGateReceipt && (
          <div className="receipt-box" style={{ marginTop: 12, color: "var(--emerald)" }}>
            <strong>{t.gateReceiptTitle}:</strong>
            <div style={{ wordBreak: "break-all", marginTop: 4 }}>{onlineGateReceipt}</div>
          </div>
        )}
      </div>
    </div>
  );
}
