"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import {
  calculateResaleBreakdown,
  createLotteryCommitment,
  verifyFairPassOffline,
  type FairPassVerificationResult
} from "@ihatestubhub/core";
import {
  api,
  formatCents,
  setSessionToken,
  type EventRecord,
  type ExchangeListingRecord,
  type IdentityRecord,
  type LotteryEntryRecord,
  type OfflineGateBundle,
  type TelemetryResponse,
  type TicketRecord,
  type TransferRecord,
  type WaitlistEntryRecord
} from "@/lib/api";
import { LOCALES, type LocaleKey } from "@/lib/i18n";

type TabKey = "exchange" | "lottery" | "gate" | "telemetry";

interface QueuedOfflineScan {
  token: string;
  gateId: string;
  scannedAtUnixSec: number;
  ticketId: string;
}

export function FairTicketingConsole() {
  const [locale, setLocale] = useState<LocaleKey>("en");
  const t = LOCALES[locale];
  const [identities, setIdentities] = useState<IdentityRecord[]>([]);
  const [sessionIdentity, setSessionIdentity] = useState<IdentityRecord | null>(null);
  const [selectedEmailToAuth, setSelectedEmailToAuth] = useState<string>("");
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [selectedEventId, setSelectedEventId] = useState<string>("");
  const [activeTab, setActiveTab] = useState<TabKey>("exchange");

  const [lotteryEntries, setLotteryEntries] = useState<LotteryEntryRecord[]>([]);
  const [tickets, setTickets] = useState<TicketRecord[]>([]);
  const [listings, setListings] = useState<ExchangeListingRecord[]>([]);
  const [waitlist, setWaitlist] = useState<WaitlistEntryRecord[]>([]);
  const [transfers, setTransfers] = useState<TransferRecord[]>([]);
  const [telemetry, setTelemetry] = useState<TelemetryResponse | null>(null);
  const [gateBundle, setGateBundle] = useState<OfflineGateBundle | null>(null);

  const [notice, setNotice] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Registration form
  const [newFanName, setNewFanName] = useState("");
  const [newFanEmail, setNewFanEmail] = useState("");
  const [newFanPhone, setNewFanPhone] = useState("+14158829901");
  const [newFanGovId, setNewFanGovId] = useState("");
  const [showRegisterFan, setShowRegisterFan] = useState(false);

  // Lottery form
  const [lotteryTierId, setLotteryTierId] = useState("");
  const [lotteryQty, setLotteryQty] = useState(2);
  const [drawBeacon, setDrawBeacon] = useState("drand-public-beacon-20261220");
  const [lotteryAuditResult, setLotteryAuditResult] = useState<{
    verified: boolean;
    recomputedHash: string;
  } | null>(null);

  // Exchange & Transfer forms
  const [waitlistTierId, setWaitlistTierId] = useState("");
  const [waitlistAutoBuy, setWaitlistAutoBuy] = useState(true);
  const [customMarkupInput, setCustomMarkupInput] = useState<Record<string, string>>({});
  const [transferEmailInput, setTransferEmailInput] = useState<Record<string, string>>({});

  // FairPass Wallet & Offline Gate Scanner
  const [bypassDelayDemo, setBypassDelayDemo] = useState(true);
  const [issuedToken, setIssuedToken] = useState("");
  const [issuedQrUrl, setIssuedQrUrl] = useState("");
  const [scannerInputToken, setScannerInputToken] = useState("");
  const [offlineResult, setOfflineResult] = useState<FairPassVerificationResult | null>(null);
  const [onlineGateReceipt, setOnlineGateReceipt] = useState<string | null>(null);
  const [offlineQueue, setOfflineQueue] = useState<QueuedOfflineScan[]>([]);
  const [cameraActive, setCameraActive] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const selectedEvent = useMemo(
    () => events.find((e) => e.id === selectedEventId) ?? null,
    [events, selectedEventId]
  );

  const identityMap = useMemo(() => {
    const map = new Map<string, IdentityRecord>();
    for (const id of identities) map.set(id.id, id);
    return map;
  }, [identities]);

  const authenticateWithOtp = useCallback(async (email: string, silent = false) => {
    const challenge = await api.requestOtp(email);
    if (!challenge.devPreviewCode) {
      throw new Error("Production mode requires entering the OTP delivered to your inbox/SMS.");
    }
    const verified = await api.verifyOtp(challenge.challengeId, challenge.devPreviewCode);
    setSessionToken(verified.sessionToken);
    setSessionIdentity(verified.identity);
    setSelectedEmailToAuth(verified.identity.email);
    if (!silent) {
      setNotice({
        type: "ok",
        text: `已透過 OTP 簽發真實 Session：${verified.identity.displayName} [${verified.identity.role}]`
      });
    }
  }, []);

  const loadBootstrap = useCallback(async () => {
    try {
      const [idRes, evRes] = await Promise.all([api.listIdentities(), api.listEvents()]);
      setIdentities(idRes.identities);
      setEvents(evRes.events);
      setSelectedEventId((prev) => prev || evRes.events[0]?.id || "");
      return idRes.identities;
    } catch (err) {
      setNotice({
        type: "err",
        text: `無法連線至 API 伺服器 (${err instanceof Error ? err.message : "Unknown"})，請先啟動 npm run dev:api`
      });
      return [];
    }
  }, []);

  const loadEventDetails = useCallback(async (eventId: string) => {
    if (!eventId) return;
    try {
      const [lotRes, tktRes, exRes, xfrRes, telRes, bundleRes] = await Promise.all([
        api.listLotteryEntries(eventId),
        api.listTickets(eventId),
        api.getExchangeState(eventId),
        api.listTransfers(eventId),
        api.getTelemetry(eventId),
        api.getGateBundle(eventId)
      ]);
      setLotteryEntries(lotRes.entries);
      setTickets(tktRes.tickets);
      setListings(exRes.listings);
      setWaitlist(exRes.waitlist);
      setTransfers(xfrRes.transfers);
      setTelemetry(telRes);
      setGateBundle(bundleRes);
    } catch (err) {
      setNotice({
        type: "err",
        text: err instanceof Error ? err.message : "載入活動資料失敗"
      });
    }
  }, []);

  useEffect(() => {
    void (async () => {
      const idList = await loadBootstrap();
      const defaultFan =
        idList.find((i) => i.email === "alice.chen@fans.example") ?? idList[0];
      if (defaultFan) {
        try {
          await authenticateWithOtp(defaultFan.email, true);
        } catch {
          // Stay unauthenticated if production OTP delivery is enforced
        }
      }
    })();
  }, [loadBootstrap, authenticateWithOtp]);

  useEffect(() => {
    if (!selectedEventId) return;
    void loadEventDetails(selectedEventId);
    const ev = events.find((e) => e.id === selectedEventId);
    if (ev?.tiers[0]) {
      setLotteryTierId(ev.tiers[0].id);
      setWaitlistTierId(ev.tiers[0].id);
    }
  }, [selectedEventId, events, loadEventDetails]);

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) track.stop();
      }
    };
  }, []);

  async function runAction(fn: () => Promise<string>) {
    setBusy(true);
    setNotice(null);
    try {
      const msg = await fn();
      setNotice({ type: "ok", text: msg });
      await loadBootstrap();
      if (selectedEventId) await loadEventDetails(selectedEventId);
    } catch (err) {
      setNotice({
        type: "err",
        text: err instanceof Error ? err.message : "執行失敗"
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleSwitchIdentity(email: string) {
    setSelectedEmailToAuth(email);
    await runAction(async () => {
      await authenticateWithOtp(email, true);
      const target = identities.find((i) => i.email === email);
      return `已透過 OTP 驗證並切換真實 Session：${target?.displayName ?? email} [${target?.role ?? "FAN"}]`;
    });
  }

  async function handleRegisterFan() {
    await runAction(async () => {
      const res = await api.registerIdentity({
        displayName: newFanName,
        email: newFanEmail,
        phoneNumber: newFanPhone,
        govIdToken: newFanGovId || undefined,
        passkeyRegistered: true
      });
      await authenticateWithOtp(res.identity.email, true);
      setShowRegisterFan(false);
      setNewFanName("");
      setNewFanEmail("");
      return `已建立實名身分並自動登入：${res.identity.displayName} (${res.identity.verificationLevel})`;
    });
  }

  async function handleIssuePass(ticketId: string) {
    await runAction(async () => {
      const res = await api.issueFairPass(ticketId, bypassDelayDemo);
      setIssuedToken(res.token);
      setScannerInputToken(res.token);
      const dataUrl = await QRCode.toDataURL(res.token, {
        width: 220,
        margin: 1,
        color: { dark: "#141311", light: "#ffffff" }
      });
      setIssuedQrUrl(dataUrl);
      setOfflineResult(null);
      setOnlineGateReceipt(null);
      return `已簽發短效 Ed25519 FairPass 憑證 (ticket=${ticketId})`;
    });
  }

  function handleOfflineVerify() {
    if (!gateBundle || !scannerInputToken.trim()) return;
    const localScannedSet = new Set([
      ...gateBundle.checkedInTicketIds,
      ...offlineQueue.map((q) => q.ticketId)
    ]);
    const result = verifyFairPassOffline(scannerInputToken.trim(), {
      eventPublicKeyHex: gateBundle.eventPublicKeyHex,
      expectedEventId: gateBundle.eventId,
      revocationList: gateBundle.revocationList,
      scannedTicketIds: localScannedSet,
      nowUnixSec: Math.floor(Date.now() / 1000)
    });
    setOfflineResult(result);
  }

  function handleQueueOfflineScan() {
    if (!offlineResult?.valid || !offlineResult.payload) return;
    setOfflineQueue((prev) => [
      ...prev,
      {
        token: scannerInputToken.trim(),
        gateId: "GATE-OFFLINE-B2",
        scannedAtUnixSec: Math.floor(Date.now() / 1000),
        ticketId: offlineResult.payload!.tid
      }
    ]);
    setNotice({
      type: "ok",
      text: `已暫存離線驗票紀錄 (${offlineResult.payload.tid})，待網路恢復後批次上傳對帳`
    });
  }

  async function handleSyncOfflineQueue() {
    if (!selectedEventId || offlineQueue.length === 0) return;
    await runAction(async () => {
      const res = await api.syncOfflineGateBatch(
        selectedEventId,
        offlineQueue.map(({ token, gateId, scannedAtUnixSec }) => ({
          token,
          gateId,
          scannedAtUnixSec
        }))
      );
      setOfflineQueue([]);
      return `離線批次同步完成：成功 ${res.syncedCount} 筆、跨閘口重複衝突 ${res.conflictCount} 筆、拒絕 ${res.rejectedCount} 筆`;
    });
  }

  async function handleToggleCameraScanner() {
    if (cameraActive) {
      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) track.stop();
        streamRef.current = null;
      }
      setCameraActive(false);
      return;
    }

    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setNotice({ type: "err", text: "此瀏覽器環境不支援相機擷取 API，請改用貼上憑證驗證。" });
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
        setNotice({
          type: "ok",
          text: "相機預覽已啟動；此瀏覽器尚未內建 BarcodeDetector，請手動貼上 FP1 Token 進行離線驗證。"
        });
        return;
      }

      const detector = new BarcodeDetectorCtor({ formats: ["qr_code"] });
      const scanLoop = async () => {
        if (!streamRef.current || !videoRef.current) return;
        try {
          const codes = await detector.detect(videoRef.current);
          if (codes[0]?.rawValue) {
            setScannerInputToken(codes[0].rawValue);
            setNotice({ type: "ok", text: "鏡頭已掃描到 FairPass QR 憑證，請執行離線驗票或正式核銷。" });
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
      setNotice({
        type: "err",
        text: `無法啟動相機 (${err instanceof Error ? err.message : "Permission denied"})`
      });
    }
  }

  async function handleCommitGateCheckIn() {
    if (!selectedEventId || !scannerInputToken.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await api.gateCheckIn(selectedEventId, scannerInputToken.trim(), "GATE-MAIN-A1");
      if (res.admitted) {
        setOnlineGateReceipt(
          `ADMITTED // seat=${res.seatLabel} // receipt_sig=${res.receipt?.signatureHex.slice(0, 28)}...`
        );
        setNotice({ type: "ok", text: `驗票通過：${res.ticketId} (${res.seatLabel}) 已核銷入場` });
      }
      await loadEventDetails(selectedEventId);
    } catch (err) {
      setNotice({
        type: "err",
        text: err instanceof Error ? err.message : "驗票遭到拒絕"
      });
    } finally {
      setBusy(false);
    }
  }

  const activeIdentityId = sessionIdentity?.id ?? "";
  const myTickets = tickets.filter((t) => t.ownerIdentityId === activeIdentityId);
  const incomingTransfers = transfers.filter(
    (x) => x.status === "PENDING" && x.toEmail.toLowerCase() === sessionIdentity?.email.toLowerCase()
  );
  const sampleTier = selectedEvent?.tiers[0];
  const sampleBreakdown =
    selectedEvent && sampleTier
      ? calculateResaleBreakdown(
          sampleTier.faceValueCents,
          selectedEvent.policyConfig.feeAbsorptionPolicy,
          undefined,
          undefined,
          selectedEvent.currency
        )
      : null;

  return (
    <main className="shell">
      {/* Masthead */}
      <header className="masthead">
        <div>
          <div className="row-gap" style={{ marginBottom: 10 }}>
            <span className="brand-kicker" style={{ marginBottom: 0 }}>
              APACHE-2.0 // GLOBAL MULTI-COUNTRY v0.4 (US · EU · UK · TW · JP)
            </span>
            <div className="row-gap" role="group" aria-label="Language switcher">
              {(Object.keys(LOCALES) as LocaleKey[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  className={`badge ${locale === key ? "marigold" : ""}`}
                  style={{ cursor: "pointer" }}
                  onClick={() => setLocale(key)}
                >
                  {LOCALES[key].label}
                </button>
              ))}
            </div>
          </div>
          <h1 className="display brand-title">IHATESTUBHUB</h1>
          <p className="brand-sub">{t.subtitle}</p>
        </div>

        <div className="identity-box">
          <div className="row-gap" style={{ justifyContent: "space-between", marginBottom: 6 }}>
            <span className="label-xs" style={{ marginBottom: 0 }}>
              {t.actingIdentity}
            </span>
            {sessionIdentity && (
              <span
                className={`badge ${
                  sessionIdentity.role === "ORGANIZER_ADMIN"
                    ? "marigold"
                    : sessionIdentity.role === "GATE_STAFF"
                      ? "emerald"
                      : ""
                }`}
              >
                ROLE: {sessionIdentity.role}
              </span>
            )}
          </div>
          <div className="row-gap">
            <select
              className="select"
              style={{ flex: 1 }}
              value={selectedEmailToAuth}
              disabled={busy}
              onChange={(e) => void handleSwitchIdentity(e.target.value)}
            >
              {identities.map((id) => (
                <option key={id.id} value={id.email}>
                  [{id.role}] {id.displayName}
                </option>
              ))}
            </select>
            <button
              className="btn secondary"
              type="button"
              onClick={() => setShowRegisterFan((v) => !v)}
            >
              {showRegisterFan ? t.closeBtn : t.registerBtn}
            </button>
          </div>
          {sessionIdentity && (
            <div
              className="mono row-gap"
              style={{
                fontSize: 11,
                marginTop: 8,
                color: "var(--ink-muted)",
                justifyContent: "space-between"
              }}
            >
              <span>
                EMAIL: {sessionIdentity.email} | KYC: {sessionIdentity.verificationLevel} | CREDIT:{" "}
                {formatCents(
                  sessionIdentity.storeCreditCents,
                  selectedEvent?.currency ?? "USD",
                  t.intlLocale
                )}
              </span>
              {selectedEvent?.policyConfig.gdprErasureEnabled && sessionIdentity.role === "FAN" && (
                <button
                  type="button"
                  className="badge crimson"
                  style={{ cursor: "pointer" }}
                  disabled={busy}
                  onClick={() =>
                    runAction(async () => {
                      const res = await api.gdprEraseMe();
                      setSessionToken(null);
                      setSessionIdentity(null);
                      return `${res.legalBasis}`;
                    })
                  }
                >
                  {t.gdprEraseBtn}
                </button>
              )}
            </div>
          )}

          {showRegisterFan && (
            <div
              className="stack-sm"
              style={{ marginTop: 12, paddingTop: 12, borderTop: "1.5px dashed var(--ink)" }}
            >
              <input
                className="input"
                placeholder="顯示名稱 (e.g. Eddy Lam)"
                value={newFanName}
                onChange={(e) => setNewFanName(e.target.value)}
              />
              <input
                className="input"
                placeholder="Email"
                value={newFanEmail}
                onChange={(e) => setNewFanEmail(e.target.value)}
              />
              <input
                className="input"
                placeholder="手機 E.164 (輸入 +1555... 測試 VoIP 攔截)"
                value={newFanPhone}
                onChange={(e) => setNewFanPhone(e.target.value)}
              />
              <input
                className="input"
                placeholder="選填 Gov ID Token (留空為 SMS_CARRIER_VERIFIED)"
                value={newFanGovId}
                onChange={(e) => setNewFanGovId(e.target.value)}
              />
              <button className="btn" type="button" disabled={busy} onClick={handleRegisterFan}>
                驗證門號並建立 OTP Session
              </button>
            </div>
          )}
        </div>
      </header>

      {notice && (
        <div className={`banner ${notice.type}`}>
          <span>{notice.text}</span>
          <button
            type="button"
            className="btn secondary"
            style={{ padding: "3px 8px" }}
            onClick={() => setNotice(null)}
          >
            關閉
          </button>
        </div>
      )}

      {/* Event Selector Strip */}
      <section className="event-strip" aria-label="Events">
        {events.map((ev) => {
          const isSelected = ev.id === selectedEventId;
          const lowestPrice = Math.min(...ev.tiers.map((t) => t.faceValueCents));
          const scalperEst = Math.round(
            (lowestPrice * ev.policyConfig.estimatedSecondaryMarkupMultiplierBps) / 10000
          );
          return (
            <button
              key={ev.id}
              type="button"
              className={`event-card ${isSelected ? "active" : ""}`}
              onClick={() => setSelectedEventId(ev.id)}
            >
              <div className="badge-row">
                <span className="badge marigold">{ev.policyConfig.jurisdictionCode}</span>
                <span className="badge">{ev.currency}</span>
                {ev.policyConfig.gdprErasureEnabled && <span className="badge emerald">GDPR + SCA</span>}
                <span className={`badge ${ev.lotteryStatus === "DRAWN" ? "emerald" : ""}`}>
                  {ev.lotteryStatus}
                </span>
              </div>
              <div className="display" style={{ fontSize: 16, fontWeight: 700 }}>
                {ev.name}
              </div>
              <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 4 }}>
                {ev.venueName} ({ev.city})
              </div>
              <div className="mono" style={{ fontSize: 12, marginTop: 10 }}>
                {t.faceValueFrom} {formatCents(lowestPrice, ev.currency, t.intlLocale)}{" "}
                <span style={{ textDecoration: "line-through", color: "var(--crimson)" }}>
                  {t.scalperEst} {formatCents(scalperEst, ev.currency, t.intlLocale)}
                </span>
              </div>
            </button>
          );
        })}
      </section>

      {selectedEvent?.policyConfig.mandatoryAntiScalpNotice && (
        <div className="receipt-box" style={{ marginBottom: 18 }}>
          <strong>[{selectedEvent.policyConfig.jurisdictionCode} STATUTORY NOTICE]</strong>{" "}
          {selectedEvent.policyConfig.mandatoryAntiScalpNotice}
        </div>
      )}

      {/* Navigation Tabs */}
      <nav className="tabs">
        <button
          type="button"
          className={`tab-btn ${activeTab === "exchange" ? "active" : ""}`}
          onClick={() => setActiveTab("exchange")}
        >
          {t.tabExchange}
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === "lottery" ? "active" : ""}`}
          onClick={() => setActiveTab("lottery")}
        >
          {t.tabLottery}
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === "gate" ? "active" : ""}`}
          onClick={() => setActiveTab("gate")}
        >
          {t.tabGate}
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === "telemetry" ? "active" : ""}`}
          onClick={() => setActiveTab("telemetry")}
        >
          {t.tabTelemetry}
        </button>
      </nav>

      {/* TAB 1: FACE-VALUE EXCHANGE, WAITLIST & US-NY CONTROLLED TRANSFERS */}
      {activeTab === "exchange" && selectedEvent && (
        <div className="grid-2">
          <div className="panel">
            <h2 className="panel-title">{t.myTicketsTitle}</h2>
            <p className="panel-desc">{t.myTicketsDesc}</p>

            {/* Incoming Pending Controlled Transfers */}
            {incomingTransfers.length > 0 && (
              <div className="receipt-box" style={{ marginBottom: 16, borderColor: "var(--emerald)" }}>
                <strong>待領取之受控轉贈票券 (精準 Email 驗證)</strong>
                {incomingTransfers.map((xfr) => (
                  <div
                    key={xfr.id}
                    className="row-gap"
                    style={{ justifyContent: "space-between", marginTop: 8 }}
                  >
                    <span>
                      {xfr.seatLabel} // 來自{" "}
                      {identityMap.get(xfr.fromIdentityId)?.displayName ?? xfr.fromIdentityId}
                    </span>
                    <button
                      type="button"
                      className="btn emerald"
                      disabled={busy}
                      onClick={() =>
                        runAction(async () => {
                          const res = await api.acceptTransfer(xfr.id);
                          return `已接受受控轉贈！舊票 ${res.revokedTicketId} 作廢，新票 ${res.newTicket.id} 已簽發至您名下`;
                        })
                      }
                    >
                      驗證並領取轉贈
                    </button>
                  </div>
                ))}
              </div>
            )}

            {myTickets.length === 0 ? (
              <div className="receipt-box">
                目前登入身分 ({sessionIdentity?.displayName ?? "未登入"}) 在此活動尚無票券。請切換上方身分、前往抽籤頁領票，或於右側加入原價候補名單。
              </div>
            ) : (
              myTickets.map((tkt) => {
                const openListing = listings.find(
                  (l) => l.ticketId === tkt.id && l.status === "OPEN"
                );
                const directTransferAllowed =
                  selectedEvent.policyConfig.transferMode === "DIRECT_TRANSFER_ALLOWED";
                return (
                  <div
                    key={tkt.id}
                    className={`ticket-stub ${tkt.status === "TRANSFERRED_OUT" || tkt.status === "REVOKED" ? "revoked" : ""}`}
                  >
                    <div>
                      <div className="badge-row">
                        <span
                          className={`badge ${
                            tkt.status === "ACTIVE"
                              ? "emerald"
                              : tkt.status === "TRANSFERRED_OUT" || tkt.status === "REVOKED"
                                ? "crimson"
                                : "marigold"
                          }`}
                        >
                          {tkt.status}
                        </span>
                        <span className="badge">v{tkt.credentialVersion}</span>
                        {tkt.parentTicketId && <span className="badge">REISSUED</span>}
                      </div>
                      <div className="mono" style={{ fontWeight: 600, fontSize: 15 }}>
                        {tkt.seatLabel} // {tkt.id}
                      </div>
                      <div className="mono" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                        原價鎖定：{formatCents(tkt.faceValueCents, selectedEvent.currency)} | 已轉手{" "}
                        {tkt.transferCount} 次
                      </div>
                    </div>

                    <div className="stub-divider">
                      {tkt.status === "ACTIVE" && (
                        <>
                          <div className="row-gap">
                            <input
                              className="input"
                              style={{ width: 110 }}
                              placeholder={`${tkt.faceValueCents}¢`}
                              value={customMarkupInput[tkt.id] ?? ""}
                              onChange={(e) =>
                                setCustomMarkupInput((prev) => ({
                                  ...prev,
                                  [tkt.id]: e.target.value
                                }))
                              }
                            />
                            <button
                              type="button"
                              className="btn"
                              disabled={busy}
                              onClick={() =>
                                runAction(async () => {
                                  const raw = customMarkupInput[tkt.id]?.trim();
                                  const requestedPriceCents = raw ? Number(raw) : undefined;
                                  const res = await api.listTicketInPool({
                                    ticketId: tkt.id,
                                    requestedPriceCents
                                  });
                                  const m = res.matchOutcome;
                                  return m.matched
                                    ? `已成交原子退款重發！模式=${String(m.mode)}，結算路徑=${String(m.settlementRoute)}`
                                    : `票券已原價上架交換池 (${res.listing.id})，舊憑證已即時作廢`;
                                })
                              }
                            >
                              交回原價池
                            </button>
                          </div>

                          {directTransferAllowed && (
                            <div className="row-gap" style={{ marginTop: 4 }}>
                              <input
                                className="input"
                                style={{ width: 170 }}
                                placeholder="受讓人 Email (48h 領取)"
                                value={transferEmailInput[tkt.id] ?? "bob.lin@fans.example"}
                                onChange={(e) =>
                                  setTransferEmailInput((prev) => ({
                                    ...prev,
                                    [tkt.id]: e.target.value
                                  }))
                                }
                              />
                              <button
                                type="button"
                                className="btn secondary"
                                disabled={busy}
                                onClick={() =>
                                  runAction(async () => {
                                    const toEmail =
                                      transferEmailInput[tkt.id] ?? "bob.lin@fans.example";
                                    const res = await api.initiateTransfer(tkt.id, toEmail);
                                    return `已發起 US-NY 合規受控轉贈 (${res.transfer.id})，請切換至 ${toEmail} 領取`;
                                  })
                                }
                              >
                                受控轉贈
                              </button>
                            </div>
                          )}
                        </>
                      )}
                      {openListing && (
                        <button
                          type="button"
                          className="btn secondary"
                          disabled={busy}
                          onClick={() =>
                            runAction(async () => {
                              await api.withdrawListing(openListing.id);
                              return "已撤回上架並遞增憑證版本";
                            })
                          }
                        >
                          撤回自用
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}

            {selectedEvent.policyConfig.transferMode !== "DIRECT_TRANSFER_ALLOWED" && (
              <div className="mono" style={{ fontSize: 11, color: "var(--ink-muted)", marginTop: 8 }}>
                法規策略提示：本場次 ({selectedEvent.policyConfig.jurisdictionCode}) 為{" "}
                {selectedEvent.policyConfig.transferMode}，已關閉場外點對點轉贈以阻斷黃牛私下收款。切換至
                Brooklyn (US-NY) 場次可實測州法合規受控轉贈。
              </div>
            )}

            <h3 className="panel-title" style={{ marginTop: 22, fontSize: 16 }}>
              本場次交換池流水紀錄 ({listings.length})
            </h3>
            {listings.map((l) => (
              <div key={l.id} className="audit-row mono">
                <span className={`badge ${l.status === "SOLD" ? "emerald" : "marigold"}`}>
                  {l.status}
                </span>{" "}
                {l.ticketId} | {formatCents(l.listedPriceCents, selectedEvent.currency)} | Seller:{" "}
                {identityMap.get(l.sellerIdentityId)?.displayName ?? l.sellerIdentityId}
                {l.settlementRoute ? ` | Settlement: ${l.settlementRoute}` : ""}
              </div>
            ))}
          </div>

          <div className="stack-sm">
            <div className="panel">
              <h2 className="panel-title">{t.waitlistTitle}</h2>
              <p className="panel-desc">{t.waitlistDesc}</p>

              <div className="stack-sm">
                <select
                  className="select"
                  value={waitlistTierId}
                  onChange={(e) => setWaitlistTierId(e.target.value)}
                >
                  {selectedEvent.tiers.map((tier) => (
                    <option key={tier.id} value={tier.id}>
                      {tier.name} ({formatCents(tier.faceValueCents, selectedEvent.currency)})
                    </option>
                  ))}
                </select>

                <label className="row-gap mono" style={{ fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={waitlistAutoBuy}
                    onChange={(e) => setWaitlistAutoBuy(e.target.checked)}
                  />
                  啟用 SetupIntent 預授權自動原價扣款（零託管資金風險）
                </label>

                <button
                  type="button"
                  className="btn emerald"
                  disabled={busy || !sessionIdentity}
                  onClick={() =>
                    runAction(async () => {
                      const res = await api.joinWaitlist(selectedEvent.id, {
                        tierId: waitlistTierId,
                        requestedQuantity: 1,
                        autoBuy: waitlistAutoBuy
                      });
                      return res.matchOutcome.matched
                        ? `候補即刻媒合成功！模式=${String(res.matchOutcome.mode)}`
                        : `已排入 FIFO 候補第 #${res.waitlistEntry.fifoPosition} 位`;
                    })
                  }
                >
                  加入 / 升級官方原價候補
                </button>
              </div>

              {sampleBreakdown && (
                <div className="receipt-box" style={{ marginTop: 16 }}>
                  <div style={{ fontWeight: 600, marginBottom: 6 }}>
                    {t.breakdownTitle} ({selectedEvent.policyConfig.feeAbsorptionPolicy})
                  </div>
                  <div className="receipt-line">
                    <span>{t.faceValueLine}</span>
                    <span>
                      {formatCents(
                        sampleBreakdown.faceValueCents,
                        selectedEvent.currency,
                        t.intlLocale
                      )}
                    </span>
                  </div>
                  <div className="receipt-line">
                    <span>{t.buyerPaysLine}</span>
                    <span>
                      {formatCents(
                        sampleBreakdown.buyerPaysCents,
                        selectedEvent.currency,
                        t.intlLocale
                      )}
                    </span>
                  </div>
                  <div className="receipt-line">
                    <span>{t.sellerReceivesLine}</span>
                    <span>
                      {formatCents(
                        sampleBreakdown.sellerReceivesCents,
                        selectedEvent.currency,
                        t.intlLocale
                      )}
                    </span>
                  </div>
                  <div className="receipt-line">
                    <span>{t.organizerSubsidyLine}</span>
                    <span>
                      {formatCents(
                        sampleBreakdown.organizerNetSubsidyCents,
                        selectedEvent.currency,
                        t.intlLocale
                      )}
                    </span>
                  </div>
                  <div className="receipt-line" style={{ fontWeight: 700, color: "var(--emerald)" }}>
                    <span>{t.platformProfitLine}</span>
                    <span>{formatCents(0, selectedEvent.currency, t.intlLocale)}</span>
                  </div>
                </div>
              )}
            </div>

            <div className="panel">
              <h3 className="panel-title" style={{ fontSize: 16 }}>
                目前 FIFO 候補佇列 ({waitlist.length})
              </h3>
              {waitlist.length === 0 ? (
                <div className="mono" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                  佇列為空
                </div>
              ) : (
                waitlist.map((w) => (
                  <div
                    key={w.id}
                    className="audit-row mono row-gap"
                    style={{ justifyContent: "space-between" }}
                  >
                    <div>
                      <strong>#{w.fifoPosition}</strong>{" "}
                      {identityMap.get(w.identityId)?.displayName ?? w.identityId}{" "}
                      <span className={`badge ${w.status === "FULFILLED" ? "emerald" : ""}`}>
                        {w.status}
                      </span>{" "}
                      {w.autoBuySetupIntentId ? (
                        <span className="badge marigold">AUTO-BUY</span>
                      ) : (
                        <span className="badge">MANUAL</span>
                      )}
                    </div>
                    {w.status === "OFFERED" && w.identityId === activeIdentityId && (
                      <button
                        type="button"
                        className="btn"
                        disabled={busy}
                        onClick={() =>
                          runAction(async () => {
                            await api.claimWaitlistOffer(w.id);
                            return "已完成手動候補結帳與票券重發";
                          })
                        }
                      >
                        確認原價結帳
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: VERIFIED LOTTERY */}
      {activeTab === "lottery" && selectedEvent && (
        <div className="grid-2">
          <div className="panel">
            <h2 className="panel-title">一級實名抽籤 (Commit-Reveal Verifiable Draw)</h2>
            <p className="panel-desc">
              開獎動作受 RBAC 保護，僅 <code>ORGANIZER_ADMIN</code> 角色可執行（以 <code>FAN</code> 角色點選將被後端以 403 拒絕）。
            </p>

            <div className="receipt-box" style={{ marginBottom: 16 }}>
              <div>
                <strong>LOTTERY STATUS:</strong> {selectedEvent.lotteryStatus}
              </div>
              <div style={{ wordBreak: "break-all", marginTop: 4 }}>
                <strong>COMMITMENT SHA-256:</strong> {selectedEvent.lotteryCommitmentHash}
              </div>
              {selectedEvent.revealedSeedHex && (
                <div style={{ wordBreak: "break-all", marginTop: 4, color: "var(--emerald)" }}>
                  <strong>REVEALED SEED:</strong> {selectedEvent.revealedSeedHex}
                </div>
              )}
            </div>

            {selectedEvent.lotteryStatus === "OPEN" ? (
              <div className="stack-sm">
                <select
                  className="select"
                  value={lotteryTierId}
                  onChange={(e) => setLotteryTierId(e.target.value)}
                >
                  {selectedEvent.tiers.map((tier) => (
                    <option key={tier.id} value={tier.id}>
                      {tier.name} ({formatCents(tier.faceValueCents, selectedEvent.currency)} | 容量{" "}
                      {tier.totalCapacity})
                    </option>
                  ))}
                </select>
                <div className="row-gap">
                  <label className="mono" style={{ fontSize: 12 }}>
                    登記張數 (上限 {selectedEvent.policyConfig.maxTicketsPerIdentity}):
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={selectedEvent.policyConfig.maxTicketsPerIdentity}
                    className="input"
                    style={{ width: 90 }}
                    value={lotteryQty}
                    onChange={(e) => setLotteryQty(Number(e.target.value))}
                  />
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() =>
                      runAction(async () => {
                        await api.enterLottery(selectedEvent.id, {
                          tierId: lotteryTierId,
                          requestedQuantity: lotteryQty
                        });
                        return `已為 ${sessionIdentity?.displayName} 完成實名抽籤登記`;
                      })
                    }
                  >
                    提交實名登記
                  </button>
                </div>

                <div
                  className="row-gap"
                  style={{ marginTop: 14, paddingTop: 14, borderTop: "1.5px dashed var(--ink)" }}
                >
                  <input
                    className="input"
                    style={{ flex: 1 }}
                    value={drawBeacon}
                    onChange={(e) => setDrawBeacon(e.target.value)}
                    placeholder="公開隨機信標 (Public Beacon)"
                  />
                  <button
                    type="button"
                    className="btn emerald"
                    disabled={busy}
                    onClick={() =>
                      runAction(async () => {
                        const res = await api.drawLottery(selectedEvent.id, drawBeacon);
                        return `可驗證抽籤已完成！已公開 Seed: ${res.revealedSeedHex.slice(0, 16)}...`;
                      })
                    }
                  >
                    執行 Commit-Reveal 開獎 (Admin)
                  </button>
                </div>
              </div>
            ) : (
              <div className="stack-sm">
                <div className="mono" style={{ fontSize: 12, color: "var(--emerald)" }}>
                  本場次已完成可驗證開獎，未中籤者已自動依確定性順序進入原價候補名單。
                </div>
                {selectedEvent.revealedSeedHex && (
                  <button
                    type="button"
                    className="btn secondary"
                    onClick={() => {
                      const recomputed = createLotteryCommitment(selectedEvent.revealedSeedHex!);
                      setLotteryAuditResult({
                        verified: recomputed === selectedEvent.lotteryCommitmentHash,
                        recomputedHash: recomputed
                      });
                    }}
                  >
                    瀏覽器端獨立驗證 Commit-Reveal 公平性 (SHA-256)
                  </button>
                )}
                {lotteryAuditResult && (
                  <div className={`banner ${lotteryAuditResult.verified ? "ok" : "err"}`}>
                    <span>
                      {lotteryAuditResult.verified
                        ? `AUDIT PASSED // SHA-256(seed) 與事前承諾雜湊完全一致 (${lotteryAuditResult.recomputedHash.slice(0, 18)}...)`
                        : "AUDIT FAILED // 承諾雜湊不符，疑似開獎種子遭竄改"}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="panel">
            <h3 className="panel-title">登記與中籤名單 ({lotteryEntries.length})</h3>
            {lotteryEntries.length === 0 ? (
              <div className="mono" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                尚無登記紀錄，請切換不同實名身分提交登記後以 ORGANIZER_ADMIN 執行開獎。
              </div>
            ) : (
              lotteryEntries.map((ent) => (
                <div
                  key={ent.id}
                  className="audit-row mono row-gap"
                  style={{ justifyContent: "space-between" }}
                >
                  <div>
                    <strong>{identityMap.get(ent.identityId)?.displayName ?? ent.identityId}</strong>{" "}
                    <span
                      className={`badge ${
                        ent.status === "WON" || ent.status === "CLAIMED" ? "emerald" : ""
                      }`}
                    >
                      {ent.status}
                    </span>{" "}
                    (申請 {ent.requestedQuantity} / 獲配 {ent.allocatedQuantity})
                  </div>
                  {ent.status === "WON" && ent.identityId === activeIdentityId && (
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() =>
                        runAction(async () => {
                          const claim = await api.claimLotteryWin(ent.id);
                          return `中籤領票成功！簽發 ${claim.tickets.length} 張原價門票`;
                        })
                      }
                    >
                      付款領票
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* TAB 3: FAIRPASS & OFFLINE GATE SCANNER */}
      {activeTab === "gate" && selectedEvent && (
        <div className="grid-2">
          <div className="panel">
            <h2 className="panel-title">Open FairPass 動態憑證錢包</h2>
            <p className="panel-desc">
              開演前 {selectedEvent.policyConfig.credentialRevealHoursBeforeStart} 小時解鎖，每次簽發短效{" "}
              {selectedEvent.policyConfig.credentialTokenTtlSeconds} 秒 Ed25519 簽章 Token。
            </p>

            <label className="row-gap mono" style={{ fontSize: 12, marginBottom: 14 }}>
              <input
                type="checkbox"
                checked={bypassDelayDemo}
                onChange={(e) => setBypassDelayDemo(e.target.checked)}
              />
              Demo 測試模式：暫時略過延遲解鎖倒數（取消勾選可實測延遲鎖定拒絕）
            </label>

            <div className="stack-sm">
              {myTickets
                .filter((t) => t.status === "ACTIVE")
                .map((tkt) => (
                  <div key={tkt.id} className="ticket-stub">
                    <div className="mono">
                      <strong>{tkt.seatLabel}</strong> ({tkt.id}) // v{tkt.credentialVersion}
                    </div>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() => handleIssuePass(tkt.id)}
                    >
                      簽發 Live FairPass QR
                    </button>
                  </div>
                ))}
            </div>

            {issuedToken && (
              <div style={{ marginTop: 18 }} className="row-gap">
                {issuedQrUrl && (
                  <div className="qr-frame">
                    <img src={issuedQrUrl} alt="FairPass Ed25519 QR" width={200} height={200} />
                    <span className="mono" style={{ fontSize: 10 }}>
                      FP1 // ED25519 SHORT-TTL
                    </span>
                  </div>
                )}
                <div style={{ flex: 1, minWidth: 220 }}>
                  <span className="label-xs">簽章憑證載荷 (Compact FP1 Token)</span>
                  <textarea className="textarea" rows={6} readOnly value={issuedToken} />
                </div>
              </div>
            )}
          </div>

          <div className="panel">
            <h2 className="panel-title">場館離線驗票閘口 (Ed25519 + 相機掃碼 + 批次對帳)</h2>
            <p className="panel-desc">
              正式核銷與批次對帳需切換至 <code>GATE_STAFF</code> 或 <code>ORGANIZER_ADMIN</code> 角色；瀏覽器純離線驗票則可零網路執行。
            </p>

            {gateBundle && (
              <div className="receipt-box" style={{ marginBottom: 14 }}>
                <div style={{ wordBreak: "break-all" }}>
                  <strong>EVENT ED25519 PUBKEY:</strong> {gateBundle.eventPublicKeyHex}
                </div>
                <div style={{ marginTop: 4 }}>
                  <strong>CRL REVOKED:</strong> {gateBundle.revocationList.revokedTicketIds.length}{" "}
                  | <strong>CHECKED-IN:</strong> {gateBundle.checkedInTicketIds.length} |{" "}
                  <strong>LOCAL OFFLINE QUEUE:</strong> {offlineQueue.length}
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
                placeholder="貼上 FP1.<payload>.<signature> 憑證，或點選下方啟動相機掃碼"
                value={scannerInputToken}
                onChange={(e) => setScannerInputToken(e.target.value)}
              />
              <div className="row-gap">
                <button type="button" className="btn secondary" onClick={handleToggleCameraScanner}>
                  {cameraActive ? "關閉相機" : "啟動鏡頭掃碼"}
                </button>
                <button type="button" className="btn secondary" onClick={handleOfflineVerify}>
                  1. 瀏覽器離線驗票
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={!offlineResult?.valid}
                  onClick={handleQueueOfflineScan}
                >
                  暫存離線佇列
                </button>
                <button
                  type="button"
                  className="btn emerald"
                  disabled={busy}
                  onClick={handleCommitGateCheckIn}
                >
                  2. 線上正式核銷 (Gate Staff)
                </button>
              </div>

              {offlineQueue.length > 0 && (
                <button
                  type="button"
                  className="btn emerald"
                  disabled={busy}
                  onClick={handleSyncOfflineQueue}
                >
                  上傳離線驗票佇列 ({offlineQueue.length} 筆) 進行跨閘口對帳
                </button>
              )}
            </div>

            {offlineResult && (
              <div
                className={`banner ${offlineResult.valid ? "ok" : "err"}`}
                style={{ marginTop: 14 }}
              >
                {offlineResult.valid ? (
                  <span>
                    OFFLINE VERIFIED // ticket={offlineResult.payload?.tid} v
                    {offlineResult.payload?.cv} // 簽章、效期、CRL 全部通過
                  </span>
                ) : (
                  <span>
                    REJECTED [{offlineResult.reasonCode}] // {offlineResult.reasonMessage}
                  </span>
                )}
              </div>
            )}

            {onlineGateReceipt && (
              <div className="receipt-box" style={{ marginTop: 12, color: "var(--emerald)" }}>
                <strong>不可否認入場存證 (Chargeback Defense Receipt):</strong>
                <div style={{ wordBreak: "break-all", marginTop: 4 }}>{onlineGateReceipt}</div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: ORGANIZER TELEMETRY, ADMIN WORKERS & IMMUTABLE AUDIT LEDGER */}
      {activeTab === "telemetry" && telemetry && (
        <div>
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

          <div className="panel" style={{ marginBottom: 20 }}>
            <div className="row-gap" style={{ justifyContent: "space-between" }}>
              <div>
                <h2 className="panel-title">背景運維排程手動觸發 (Organizer Admin RBAC)</h2>
                <p className="panel-desc" style={{ marginBottom: 0 }}>
                  API 內建 30 秒自動背景排程，亦可由 <code>ORGANIZER_ADMIN</code> 手動觸發回收 15 分鐘逾期保留票券與釋放賽後延遲退款。
                </p>
              </div>
              <div className="row-gap">
                <button
                  type="button"
                  className="btn secondary"
                  disabled={busy}
                  onClick={() =>
                    runAction(async () => {
                      const r = await api.runExpireOffersJob();
                      return `已回收 ${r.expiredCount} 筆逾期保留票券，重新媒合 ${r.rematchedCount} 筆`;
                    })
                  }
                >
                  回收逾期候補保留
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() =>
                    runAction(async () => {
                      const r = await api.runReleaseSettlementsJob();
                      return `已釋放 ${r.releasedCount} 筆到期之賽後延遲退款`;
                    })
                  }
                >
                  釋放到期延遲退款
                </button>
              </div>
            </div>
          </div>

          <div className="grid-2">
            <div className="panel">
              <h2 className="panel-title">不可變稽核事件帳本 (Append-Only Audit Trail)</h2>
              <p className="panel-desc">
                每一次發票、原價上架、憑證作廢、退款重發、拒付凍結與閘口入場皆留存不可篡改紀錄。
              </p>
              {telemetry.recentAuditTrail.map((log) => (
                <div key={log.id} className="audit-row mono">
                  <div>
                    <span className="badge marigold">{log.action}</span>{" "}
                    {log.ticketId ? <strong>{log.ticketId}</strong> : "EVENT-LEVEL"}
                  </div>
                  <div
                    style={{
                      fontSize: 11,
                      color: "var(--ink-muted)",
                      marginTop: 4,
                      wordBreak: "break-all"
                    }}
                  >
                    {JSON.stringify(log.metadata)}
                  </div>
                </div>
              ))}
            </div>

            <div className="panel">
              <h2 className="panel-title">法規與反黃牛策略設定快照</h2>
              <p className="panel-desc">
                本場次運行於 <strong>{telemetry.policyConfig.jurisdictionCode}</strong> 合規設定檔。
              </p>
              <pre
                className="receipt-box"
                style={{ overflowX: "auto", whiteSpace: "pre-wrap", fontSize: 12 }}
              >
                {JSON.stringify(telemetry.policyConfig, null, 2)}
              </pre>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
