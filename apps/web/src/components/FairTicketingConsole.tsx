"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";
import {
  calculateResaleBreakdown,
  verifyFairPassOffline,
  type FairPassVerificationResult
} from "@ihatestubhub/core";
import {
  api,
  formatCents,
  type EventRecord,
  type ExchangeListingRecord,
  type IdentityRecord,
  type LotteryEntryRecord,
  type OfflineGateBundle,
  type TelemetryResponse,
  type TicketRecord,
  type WaitlistEntryRecord
} from "@/lib/api";

type TabKey = "lottery" | "exchange" | "gate" | "telemetry";

export function FairTicketingConsole() {
  const [identities, setIdentities] = useState<IdentityRecord[]>([]);
  const [activeIdentityId, setActiveIdentityId] = useState<string>("");
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [selectedEventId, setSelectedEventId] = useState<string>("");
  const [activeTab, setActiveTab] = useState<TabKey>("exchange");

  const [lotteryEntries, setLotteryEntries] = useState<LotteryEntryRecord[]>([]);
  const [tickets, setTickets] = useState<TicketRecord[]>([]);
  const [listings, setListings] = useState<ExchangeListingRecord[]>([]);
  const [waitlist, setWaitlist] = useState<WaitlistEntryRecord[]>([]);
  const [telemetry, setTelemetry] = useState<TelemetryResponse | null>(null);
  const [gateBundle, setGateBundle] = useState<OfflineGateBundle | null>(null);

  const [notice, setNotice] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Forms state
  const [newFanName, setNewFanName] = useState("");
  const [newFanEmail, setNewFanEmail] = useState("");
  const [newFanPhone, setNewFanPhone] = useState("+14158829901");
  const [newFanGovId, setNewFanGovId] = useState("");
  const [showRegisterFan, setShowRegisterFan] = useState(false);

  const [lotteryTierId, setLotteryTierId] = useState("");
  const [lotteryQty, setLotteryQty] = useState(2);
  const [drawBeacon, setDrawBeacon] = useState("drand-public-beacon-20261220");

  const [waitlistTierId, setWaitlistTierId] = useState("");
  const [waitlistAutoBuy, setWaitlistAutoBuy] = useState(true);
  const [customMarkupInput, setCustomMarkupInput] = useState<Record<string, string>>({});

  // FairPass Wallet & Offline Scanner
  const [bypassDelayDemo, setBypassDelayDemo] = useState(true);
  const [issuedToken, setIssuedToken] = useState("");
  const [issuedQrUrl, setIssuedQrUrl] = useState("");
  const [scannerInputToken, setScannerInputToken] = useState("");
  const [offlineResult, setOfflineResult] = useState<FairPassVerificationResult | null>(null);
  const [onlineGateReceipt, setOnlineGateReceipt] = useState<string | null>(null);

  const selectedEvent = useMemo(
    () => events.find((e) => e.id === selectedEventId) ?? null,
    [events, selectedEventId]
  );

  const activeIdentity = useMemo(
    () => identities.find((i) => i.id === activeIdentityId) ?? null,
    [identities, activeIdentityId]
  );

  const identityMap = useMemo(() => {
    const map = new Map<string, IdentityRecord>();
    for (const id of identities) map.set(id.id, id);
    return map;
  }, [identities]);

  const loadBootstrap = useCallback(async () => {
    try {
      const [idRes, evRes] = await Promise.all([api.listIdentities(), api.listEvents()]);
      setIdentities(idRes.identities);
      setEvents(evRes.events);
      setActiveIdentityId((prev) => prev || idRes.identities[0]?.id || "");
      setSelectedEventId((prev) => prev || evRes.events[0]?.id || "");
    } catch (err) {
      setNotice({
        type: "err",
        text: `無法連線至 API 伺服器 (${err instanceof Error ? err.message : "Unknown"})，請先啟動 npm run dev:api`
      });
    }
  }, []);

  const loadEventDetails = useCallback(async (eventId: string) => {
    if (!eventId) return;
    try {
      const [lotRes, tktRes, exRes, telRes, bundleRes] = await Promise.all([
        api.listLotteryEntries(eventId),
        api.listTickets(eventId),
        api.getExchangeState(eventId),
        api.getTelemetry(eventId),
        api.getGateBundle(eventId)
      ]);
      setLotteryEntries(lotRes.entries);
      setTickets(tktRes.tickets);
      setListings(exRes.listings);
      setWaitlist(exRes.waitlist);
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
    void loadBootstrap();
  }, [loadBootstrap]);

  useEffect(() => {
    if (!selectedEventId) return;
    void loadEventDetails(selectedEventId);
    const ev = events.find((e) => e.id === selectedEventId);
    if (ev?.tiers[0]) {
      setLotteryTierId(ev.tiers[0].id);
      setWaitlistTierId(ev.tiers[0].id);
    }
  }, [selectedEventId, events, loadEventDetails]);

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

  async function handleRegisterFan() {
    await runAction(async () => {
      const res = await api.registerIdentity({
        displayName: newFanName,
        email: newFanEmail,
        phoneNumber: newFanPhone,
        govIdToken: newFanGovId || undefined,
        passkeyRegistered: true
      });
      setActiveIdentityId(res.identity.id);
      setShowRegisterFan(false);
      setNewFanName("");
      setNewFanEmail("");
      return `已建立實名身分 ${res.identity.displayName} (${res.identity.verificationLevel})`;
    });
  }

  async function handleIssuePass(ticketId: string) {
    if (!activeIdentityId) return;
    await runAction(async () => {
      const res = await api.issueFairPass(ticketId, activeIdentityId, bypassDelayDemo);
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
    const result = verifyFairPassOffline(scannerInputToken.trim(), {
      eventPublicKeyHex: gateBundle.eventPublicKeyHex,
      expectedEventId: gateBundle.eventId,
      revocationList: gateBundle.revocationList,
      scannedTicketIds: new Set(gateBundle.checkedInTicketIds),
      nowUnixSec: Math.floor(Date.now() / 1000)
    });
    setOfflineResult(result);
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

  const myTickets = tickets.filter((t) => t.ownerIdentityId === activeIdentityId);
  const sampleTier = selectedEvent?.tiers[0];
  const sampleBreakdown =
    selectedEvent && sampleTier
      ? calculateResaleBreakdown(
          sampleTier.faceValueCents,
          selectedEvent.policyConfig.feeAbsorptionPolicy
        )
      : null;

  return (
    <main className="shell">
      {/* Masthead */}
      <header className="masthead">
        <div>
          <span className="brand-kicker">APACHE-2.0 OPEN SOURCE // ZERO SCALPER MARKUP</span>
          <h1 className="display brand-title">IHATESTUBHUB</h1>
          <p className="brand-sub">
            閉環式開源反黃牛原價票務引擎：實名抽籤、零託管 Refund-and-Reissue 原價交換池、跨區法規策略引擎與
            Open FairPass Ed25519 離線驗票。
          </p>
        </div>

        <div className="identity-box">
          <span className="label-xs">作用中實名身分 (Acting Verified Identity)</span>
          <div className="row-gap">
            <select
              className="select"
              style={{ flex: 1 }}
              value={activeIdentityId}
              onChange={(e) => setActiveIdentityId(e.target.value)}
            >
              {identities.map((id) => (
                <option key={id.id} value={id.id}>
                  {id.displayName} [{id.verificationLevel}]
                </option>
              ))}
            </select>
            <button
              className="btn secondary"
              type="button"
              onClick={() => setShowRegisterFan((v) => !v)}
            >
              {showRegisterFan ? "關閉" : "+ 註冊實名"}
            </button>
          </div>
          {activeIdentity && (
            <div className="mono" style={{ fontSize: 11, marginTop: 8, color: "var(--ink-muted)" }}>
              EMAIL: {activeIdentity.email} | STORE CREDIT:{" "}
              {formatCents(activeIdentity.storeCreditCents)}
            </div>
          )}

          {showRegisterFan && (
            <div className="stack-sm" style={{ marginTop: 12, paddingTop: 12, borderTop: "1.5px dashed var(--ink)" }}>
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
              <button
                className="btn"
                type="button"
                disabled={busy}
                onClick={handleRegisterFan}
              >
                驗證門號並寫入雜湊帳本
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
                <span className="badge">{ev.policyConfig.transferMode}</span>
                <span className={`badge ${ev.lotteryStatus === "DRAWN" ? "emerald" : ""}`}>
                  LOTTERY: {ev.lotteryStatus}
                </span>
              </div>
              <div className="display" style={{ fontSize: 17, fontWeight: 700 }}>
                {ev.name}
              </div>
              <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 4 }}>
                {ev.venueName} ({ev.city})
              </div>
              <div className="mono" style={{ fontSize: 12, marginTop: 10 }}>
                原價 {formatCents(lowestPrice, ev.currency)} 起{" "}
                <span style={{ textDecoration: "line-through", color: "var(--crimson)" }}>
                  黃牛估價 {formatCents(scalperEst, ev.currency)}
                </span>
              </div>
            </button>
          );
        })}
      </section>

      {/* Navigation Tabs */}
      <nav className="tabs">
        <button
          type="button"
          className={`tab-btn ${activeTab === "exchange" ? "active" : ""}`}
          onClick={() => setActiveTab("exchange")}
        >
          01 / 原價交換池與候補 (Exchange)
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === "lottery" ? "active" : ""}`}
          onClick={() => setActiveTab("lottery")}
        >
          02 / 實名驗證抽籤 (Lottery)
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === "gate" ? "active" : ""}`}
          onClick={() => setActiveTab("gate")}
        >
          03 / FairPass 與離線驗票 (Gate)
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === "telemetry" ? "active" : ""}`}
          onClick={() => setActiveTab("telemetry")}
        >
          04 / 反黃牛數據與稽核帳本 (Telemetry)
        </button>
      </nav>

      {/* TAB 1: FACE-VALUE EXCHANGE & WAITLIST */}
      {activeTab === "exchange" && selectedEvent && (
        <div className="grid-2">
          <div className="panel">
            <h2 className="panel-title">我的票券與原價退回交換池</h2>
            <p className="panel-desc">
              系統強制鎖定轉售上限為原始實付票面價。嘗試輸入高於原價的金額將會立即被反黃牛策略引擎阻擋。
            </p>

            {myTickets.length === 0 ? (
              <div className="receipt-box">
                目前身分 ({activeIdentity?.displayName}) 在此活動尚無票券。請切換上方身分、前往抽籤頁領票，或於右側加入自動候補名單。
              </div>
            ) : (
              myTickets.map((tkt) => {
                const openListing = listings.find(
                  (l) => l.ticketId === tkt.id && l.status === "OPEN"
                );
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
                        原價鎖定：{formatCents(tkt.faceValueCents, selectedEvent.currency)}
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
                                    sellerIdentityId: activeIdentityId,
                                    requestedPriceCents
                                  });
                                  const m = res.matchOutcome;
                                  return m.matched
                                    ? `已成交原子退款重發！模式=${String(m.mode)}，退款路徑=${String(m.settlementRoute)}`
                                    : `票券已原價上架交換池 (${res.listing.id})，舊入場憑證已即時作廢`;
                                })
                              }
                            >
                              交回原價池
                            </button>
                          </div>
                          <span className="mono" style={{ fontSize: 10, color: "var(--ink-muted)" }}>
                            留空=原價；輸入 50000 測試攔截黃牛加價
                          </span>
                        </>
                      )}
                      {openListing && (
                        <button
                          type="button"
                          className="btn secondary"
                          disabled={busy}
                          onClick={() =>
                            runAction(async () => {
                              await api.withdrawListing(openListing.id, activeIdentityId);
                              return `已撤回上架並重發新憑證版本`;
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

            <h3 className="panel-title" style={{ marginTop: 22, fontSize: 16 }}>
              本場次交換池流水紀錄 ({listings.length})
            </h3>
            {listings.map((l) => (
              <div key={l.id} className="audit-row mono">
                <span className={`badge ${l.status === "SOLD" ? "emerald" : "marigold"}`}>
                  {l.status}
                </span>{" "}
                {l.ticketId} | {formatCents(l.listedPriceCents, selectedEvent.currency)} |
                Seller: {identityMap.get(l.sellerIdentityId)?.displayName ?? l.sellerIdentityId}
                {l.settlementRoute ? ` | Settlement: ${l.settlementRoute}` : ""}
              </div>
            ))}
          </div>

          <div className="stack-sm">
            <div className="panel">
              <h2 className="panel-title">匿名 FIFO 候補與自動扣款 (Zero-Escrow)</h2>
              <p className="panel-desc">
                退回的票券不進入公開搶購頁，杜絕機器人秒搶。啟用 Auto-Buy 預授權 (`SetupIntent`)
                不託管任何預付款項，有票釋出即毫秒級原價成交。
              </p>

              <div className="stack-sm">
                <select
                  className="select"
                  value={waitlistTierId}
                  onChange={(e) => setWaitlistTierId(e.target.value)}
                >
                  {selectedEvent.tiers.map((tier) => (
                    <option key={tier.id} value={tier.id}>
                      {tier.name} — {formatCents(tier.faceValueCents, selectedEvent.currency)}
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
                  disabled={busy || !activeIdentityId}
                  onClick={() =>
                    runAction(async () => {
                      const res = await api.joinWaitlist(selectedEvent.id, {
                        tierId: waitlistTierId,
                        identityId: activeIdentityId,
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
                    原價交易明細試算 ({selectedEvent.policyConfig.feeAbsorptionPolicy})
                  </div>
                  <div className="receipt-line">
                    <span>原始票面價 (Face Value)</span>
                    <span>{formatCents(sampleBreakdown.faceValueCents, selectedEvent.currency)}</span>
                  </div>
                  <div className="receipt-line">
                    <span>買家實付總額</span>
                    <span>{formatCents(sampleBreakdown.buyerPaysCents, selectedEvent.currency)}</span>
                  </div>
                  <div className="receipt-line">
                    <span>賣家原卡退款實收</span>
                    <span>
                      {formatCents(sampleBreakdown.sellerReceivesCents, selectedEvent.currency)}
                    </span>
                  </div>
                  <div className="receipt-line">
                    <span>主辦方吸收金流成本 (雙邊)</span>
                    <span>
                      {formatCents(sampleBreakdown.organizerNetSubsidyCents, selectedEvent.currency)}
                    </span>
                  </div>
                  <div className="receipt-line" style={{ fontWeight: 700, color: "var(--emerald)" }}>
                    <span>平台抽成利潤 (Platform Profit)</span>
                    <span>USD 0.00</span>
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
                  <div key={w.id} className="audit-row mono row-gap" style={{ justifyContent: "space-between" }}>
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
                            await api.claimWaitlistOffer(w.id, activeIdentityId);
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
              以實名登記窗口取代毫秒搶票，徹底消除搶票機器人速度優勢；開獎前公布 SHA-256
              承諾雜湊，開獎後公開隨機種子供所有粉絲獨立驗證公平性。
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
                          identityId: activeIdentityId,
                          requestedQuantity: lotteryQty
                        });
                        return `已為 ${activeIdentity?.displayName} 完成實名抽籤登記`;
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
                    執行 Commit-Reveal 開獎
                  </button>
                </div>
              </div>
            ) : (
              <div className="mono" style={{ fontSize: 12, color: "var(--emerald)" }}>
                本場次已完成可驗證開獎，未中籤者已自動依確定性順序進入原價候補名單。
              </div>
            )}
          </div>

          <div className="panel">
            <h3 className="panel-title">登記與中籤名單 ({lotteryEntries.length})</h3>
            {lotteryEntries.length === 0 ? (
              <div className="mono" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                尚無登記紀錄，請切換不同實名身分提交登記後執行開獎。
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
                  {ent.status === "WON" && (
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
              前端絕不持有永久 TOTP 靜態密鑰（防範 SecureMyPass 擷取）；開演前{" "}
              {selectedEvent.policyConfig.credentialRevealHoursBeforeStart} 小時解鎖，每次簽發短效{" "}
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
                  <textarea
                    className="textarea"
                    rows={6}
                    readOnly
                    value={issuedToken}
                  />
                </div>
              </div>
            )}
          </div>

          <div className="panel">
            <h2 className="panel-title">場館離線驗票閘口 (Browser Ed25519 Verifier)</h2>
            <p className="panel-desc">
              先下載活動公鑰與撤銷清單 (CRL)，即可在<strong>零網路連線</strong>狀態下於瀏覽器端完成
              Ed25519 簽章校驗、過期攔截、已轉售撤銷攔截與重複入場攔截。
            </p>

            {gateBundle && (
              <div className="receipt-box" style={{ marginBottom: 14 }}>
                <div style={{ wordBreak: "break-all" }}>
                  <strong>EVENT ED25519 PUBKEY:</strong> {gateBundle.eventPublicKeyHex}
                </div>
                <div style={{ marginTop: 4 }}>
                  <strong>CRL REVOKED TICKETS:</strong>{" "}
                  {gateBundle.revocationList.revokedTicketIds.length} |{" "}
                  <strong>CHECKED-IN:</strong> {gateBundle.checkedInTicketIds.length}
                </div>
              </div>
            )}

            <div className="stack-sm">
              <textarea
                className="textarea"
                rows={4}
                placeholder="貼上 FP1.<payload>.<signature> 憑證（可嘗試修改任意字元測試防篡改）"
                value={scannerInputToken}
                onChange={(e) => setScannerInputToken(e.target.value)}
              />
              <div className="row-gap">
                <button type="button" className="btn secondary" onClick={handleOfflineVerify}>
                  1. 瀏覽器純離線 Ed25519 驗票
                </button>
                <button
                  type="button"
                  className="btn emerald"
                  disabled={busy}
                  onClick={handleCommitGateCheckIn}
                >
                  2. 正式核銷入場並產出存證
                </button>
              </div>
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

      {/* TAB 4: ORGANIZER TELEMETRY & IMMUTABLE AUDIT LEDGER */}
      {activeTab === "telemetry" && telemetry && (
        <div>
          <div className="stat-grid">
            <div className="stat-card">
              <span className="label-xs">為粉絲節省預估黃牛溢價</span>
              <div className="stat-value emerald">
                {formatCents(telemetry.metrics.estimatedFanSavingsCents, telemetry.currency)}
              </div>
            </div>
            <div className="stat-card">
              <span className="label-xs">原價二手交換成交張數</span>
              <div className="stat-value">{telemetry.metrics.faceValueResalesCompleted}</div>
            </div>
            <div className="stat-card">
              <span className="label-xs">主辦方吸收金流補貼成本</span>
              <div className="stat-value">
                {formatCents(telemetry.metrics.organizerNetSubsidyCents, telemetry.currency)}
              </div>
            </div>
            <div className="stat-card">
              <span className="label-xs">實際驗票進場率 / 平台抽成</span>
              <div className="stat-value">
                {telemetry.metrics.attendanceRatePct}% / $0
              </div>
            </div>
          </div>

          <div className="grid-2">
            <div className="panel">
              <h2 className="panel-title">不可變稽核事件帳本 (Append-Only Audit Trail)</h2>
              <p className="panel-desc">
                每一次一級發票、原價上架、憑證作廢、退款重發與閘口入場皆留存不可篡改紀錄。
              </p>
              {telemetry.recentAuditTrail.map((log) => (
                <div key={log.id} className="audit-row mono">
                  <div>
                    <span className="badge marigold">{log.action}</span>{" "}
                    {log.ticketId ? <strong>{log.ticketId}</strong> : "EVENT-LEVEL"}
                  </div>
                  <div style={{ fontSize: 11, color: "var(--ink-muted)", marginTop: 4, wordBreak: "break-all" }}>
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
