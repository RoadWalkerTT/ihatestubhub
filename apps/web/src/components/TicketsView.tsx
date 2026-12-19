"use client";

import { useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";
import { calculateResaleBreakdown } from "@ihatestubhub/core";
import {
  api,
  formatCents,
  minorUnitsToMajorString,
  parseMajorInputToMinorUnits,
  type EventRecord,
  type ExchangeListingRecord,
  type IdentityRecord,
  type TicketRecord,
  type TransferRecord
} from "@/lib/api";
import type { UiStrings } from "@/lib/i18n";
import {
  CheckCircleIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  QrScanIcon,
  SearchIcon,
  ShieldIcon,
  TicketIcon,
  WalletIcon
} from "./Icons";

export type TicketsSubMode = "pass" | "manage";

interface TicketsViewProps {
  t: UiStrings;
  subMode: TicketsSubMode;
  onChangeSubMode: (mode: TicketsSubMode) => void;
  events: EventRecord[];
  myTickets: TicketRecord[];
  allListings: ExchangeListingRecord[];
  incomingTransfers: TransferRecord[];
  identityMap: Map<string, IdentityRecord>;
  busy: boolean;
  onBrowseMarketplace: () => void;
  onPassTokenIssued: (token: string, eventId: string) => void;
  onListTicket: (ticketId: string, requestedPriceCents?: number) => Promise<{ ok: boolean; error?: string }>;
  onWithdrawListing: (listingId: string) => void;
  onInitiateTransfer: (ticketId: string, toEmail: string) => Promise<boolean>;
  onAcceptTransfer: (transferId: string) => void;
}

function formatCountdown(targetIso: string, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((new Date(targetIso).getTime() - nowMs) / 1000));
  const d = Math.floor(diffSec / 86400);
  const h = Math.floor((diffSec % 86400) / 3600);
  const m = Math.floor((diffSec % 3600) / 60);
  const s = diffSec % 60;
  return `${d}d ${String(h).padStart(2, "0")}h ${String(m).padStart(2, "0")}m ${String(s).padStart(2, "0")}s`;
}

export function TicketsView({
  t,
  subMode,
  onChangeSubMode,
  events,
  myTickets,
  allListings,
  incomingTransfers,
  identityMap,
  busy,
  onBrowseMarketplace,
  onPassTokenIssued,
  onListTicket,
  onWithdrawListing,
  onInitiateTransfer,
  onAcceptTransfer
}: TicketsViewProps) {
  const eventMap = useMemo(() => {
    const map = new Map<string, EventRecord>();
    for (const ev of events) map.set(ev.id, ev);
    return map;
  }, [events]);

  const activeTickets = useMemo(
    () => myTickets.filter((ticket) => ticket.status === "ACTIVE"),
    [myTickets]
  );

  // Gameday Pass pager & dynamic QR state
  const [passIndex, setPassIndex] = useState(0);
  const [previewUnlocked, setPreviewUnlocked] = useState(true);
  const [qrUrl, setQrUrl] = useState<string>("");
  const [issuedTicketId, setIssuedTicketId] = useState<string>("");
  const [expiresAtSec, setExpiresAtSec] = useState<number>(0);
  const [ttlSec, setTtlSec] = useState<number>(300);
  const [walletSaved, setWalletSaved] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Manage Tickets selection & search state
  const [ticketSearch, setTicketSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [collapsedVenues, setCollapsedVenues] = useState<Record<string, boolean>>({});

  // Sell & Transfer Modals
  const [sellModalTicket, setSellModalTicket] = useState<TicketRecord | null>(null);
  const [sellPriceInput, setSellPriceInput] = useState("");
  const [sellBlockError, setSellBlockError] = useState<string | null>(null);

  const [transferModalTicket, setTransferModalTicket] = useState<TicketRecord | null>(null);
  const [transferEmail, setTransferEmail] = useState("bob.lin@fans.example");

  const safePassIndex = activeTickets.length > 0 ? Math.min(passIndex, activeTickets.length - 1) : 0;
  const currentPassTicket = activeTickets[safePassIndex] ?? null;
  const currentPassEvent = currentPassTicket ? eventMap.get(currentPassTicket.eventId) ?? null : null;

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Automatically fetch a real signed Ed25519 FairPass QR when viewing Gameday Pass
  useEffect(() => {
    if (subMode !== "pass" || !currentPassTicket || !currentPassEvent) return;
    if (!previewUnlocked) {
      setQrUrl("");
      setIssuedTicketId("");
      return;
    }

    let cancelled = false;
    setWalletSaved(false);
    void (async () => {
      try {
        const res = await api.issueFairPass(currentPassTicket.id, true);
        if (cancelled) return;
        const dataUrl = await QRCode.toDataURL(res.token, {
          width: 224,
          margin: 1,
          color: { dark: "#0f1d4a", light: "#ffffff" }
        });
        if (cancelled) return;
        const exp =
          typeof res.payload.exp === "number"
            ? res.payload.exp
            : Math.floor(Date.now() / 1000) + currentPassEvent.policyConfig.credentialTokenTtlSeconds;
        setQrUrl(dataUrl);
        setIssuedTicketId(currentPassTicket.id);
        setExpiresAtSec(exp);
        setTtlSec(currentPassEvent.policyConfig.credentialTokenTtlSeconds);
        onPassTokenIssued(res.token, currentPassEvent.id);
      } catch {
        if (!cancelled) setQrUrl("");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [subMode, currentPassTicket, currentPassEvent, previewUnlocked, onPassTokenIssued]);

  const remainingTtl = Math.max(0, expiresAtSec - Math.floor(nowMs / 1000));
  const ttlPct = Math.max(0, Math.min(100, Math.round((remainingTtl / Math.max(1, ttlSec)) * 100)));

  // Group all tickets by event for the Manage Your Tickets accordion
  const groupedTickets = useMemo(() => {
    const q = ticketSearch.trim().toLowerCase();
    const groups = new Map<string, { event: EventRecord; items: TicketRecord[] }>();
    for (const tkt of myTickets) {
      const ev = eventMap.get(tkt.eventId);
      if (!ev) continue;
      if (
        q &&
        !ev.name.toLowerCase().includes(q) &&
        !ev.venueName.toLowerCase().includes(q) &&
        !tkt.seatLabel.toLowerCase().includes(q)
      ) {
        continue;
      }
      const existing = groups.get(ev.id);
      if (existing) existing.items.push(tkt);
      else groups.set(ev.id, { event: ev, items: [tkt] });
    }
    return Array.from(groups.values());
  }, [myTickets, eventMap, ticketSearch]);

  function toggleSelectTicket(id: string) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function openSellModal(ticket: TicketRecord) {
    const ev = eventMap.get(ticket.eventId);
    setSellModalTicket(ticket);
    setSellPriceInput(minorUnitsToMajorString(ticket.faceValueCents, ev?.currency ?? "USD"));
    setSellBlockError(null);
  }

  function openTransferModal(ticket: TicketRecord) {
    setTransferModalTicket(ticket);
    setTransferEmail("bob.lin@fans.example");
  }

  const firstSelectedTicket =
    activeTickets.find((ticket) => selectedIds.includes(ticket.id)) ?? null;

  return (
    <div className="page-container">
      {/* Top Mode Switcher */}
      <div className="tickets-mode-bar">
        <div className="segmented-control" role="tablist" aria-label="Ticket views">
          <button
            type="button"
            role="tab"
            aria-selected={subMode === "pass"}
            className={`seg-btn ${subMode === "pass" ? "active" : ""}`}
            onClick={() => onChangeSubMode("pass")}
          >
            {t.modeGamedayPass}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subMode === "manage"}
            className={`seg-btn ${subMode === "manage" ? "active" : ""}`}
            onClick={() => onChangeSubMode("manage")}
          >
            {t.modeManageTickets} ({myTickets.length})
          </button>
        </div>

        {incomingTransfers.length > 0 && (
          <div className="tag-pill green" style={{ padding: "6px 12px" }}>
            <CheckCircleIcon size={14} />
            <span>
              {t.incomingTransferBanner} ({incomingTransfers.length})
            </span>
          </div>
        )}
      </div>

      {/* Incoming Controlled Transfers Banner */}
      {incomingTransfers.length > 0 && (
        <div
          className="card card-padded"
          style={{
            marginBottom: 18,
            background: "var(--green-100)",
            borderColor: "#86efac"
          }}
        >
          <div className="stack-sm">
            <strong style={{ color: "#065f2a", fontSize: 15 }}>{t.incomingTransferBanner}</strong>
            {incomingTransfers.map((xfr) => (
              <div key={xfr.id} className="row-between">
                <span style={{ fontSize: 14 }}>
                  <strong>{xfr.seatLabel}</strong> ·{" "}
                  {identityMap.get(xfr.fromIdentityId)?.displayName ?? xfr.fromIdentityId}
                </span>
                <button
                  type="button"
                  className="pill-btn green sm"
                  disabled={busy}
                  onClick={() => onAcceptTransfer(xfr.id)}
                >
                  {t.acceptTransferBtn}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ======================================================
          SUB-VIEW A: GAMEDAY DYNAMIC QR PASS (Screenshot #3!)
          ====================================================== */}
      {subMode === "pass" && (
        <>
          {!currentPassTicket || !currentPassEvent ? (
            <div className="card card-padded" style={{ textAlign: "center", padding: "48px 24px" }}>
              <div
                style={{
                  width: 56,
                  height: 56,
                  borderRadius: "50%",
                  background: "var(--navy-50)",
                  color: "var(--navy-900)",
                  display: "grid",
                  placeItems: "center",
                  margin: "0 auto 14px"
                }}
              >
                <TicketIcon size={26} />
              </div>
              <h2 className="display" style={{ fontSize: 22, color: "var(--navy-900)" }}>
                {t.noActivePassTitle}
              </h2>
              <p style={{ color: "var(--text-secondary)", marginTop: 6, maxWidth: 420, marginInline: "auto" }}>
                {t.noActivePassSub}
              </p>
              <button
                type="button"
                className="pill-btn navy"
                style={{ marginTop: 18 }}
                onClick={onBrowseMarketplace}
              >
                {t.ctaBrowseMarketplace}
              </button>
            </div>
          ) : (
            <div className="gameday-stage">
              <div className="pass-pager-header">
                <button
                  type="button"
                  className="pager-circle"
                  aria-label="Previous ticket"
                  disabled={safePassIndex <= 0}
                  onClick={() => setPassIndex((i) => Math.max(0, i - 1))}
                >
                  <ChevronLeftIcon size={18} />
                </button>
                <strong style={{ fontSize: 15, letterSpacing: "0.06em" }}>
                  {safePassIndex + 1} / {activeTickets.length}
                </strong>
                <button
                  type="button"
                  className="pager-circle"
                  aria-label="Next ticket"
                  disabled={safePassIndex >= activeTickets.length - 1}
                  onClick={() => setPassIndex((i) => Math.min(activeTickets.length - 1, i + 1))}
                >
                  <ChevronRightIcon size={18} />
                </button>
              </div>

              <div className="gameday-pass-card">
                <div className="gameday-pass-cap">
                  <div>
                    {currentPassEvent.tiers.find((tier) => tier.id === currentPassTicket.tierId)?.name ??
                      currentPassTicket.seatLabel}
                  </div>
                  <div style={{ fontSize: 12, fontWeight: 700, opacity: 0.85, marginTop: 2 }}>
                    {currentPassEvent.name}
                  </div>
                </div>

                <div className="gameday-qr-zone">
                  {previewUnlocked ? (
                    <>
                      <div className="tag-pill green">
                        <CheckCircleIcon size={13} />
                        <span>
                          {t.qrLiveReadyLabel} · {remainingTtl}s
                        </span>
                      </div>

                      <div className="qr-security-box">
                        {qrUrl && issuedTicketId === currentPassTicket.id ? (
                          <>
                            <img src={qrUrl} alt="Dynamic Entry QR Pass" width={206} height={206} />
                            <span className="qr-scan-beam" aria-hidden="true" />
                          </>
                        ) : (
                          <div
                            style={{
                              width: 206,
                              height: 206,
                              display: "grid",
                              placeItems: "center",
                              color: "var(--text-muted)",
                              fontSize: 13
                            }}
                          >
                            Generating signed pass...
                          </div>
                        )}
                      </div>

                      <div style={{ fontSize: 12.5, fontWeight: 700, color: "var(--navy-900)" }}>
                        {t.screenshotsNotValid}
                      </div>

                      <div className="ttl-progress-bar">
                        <div className="ttl-progress-fill" style={{ width: `${ttlPct}%` }} />
                      </div>
                    </>
                  ) : (
                    <div style={{ padding: "28px 12px" }}>
                      <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text-muted)" }}>
                        {t.qrUnlocksInPrefix}
                      </div>
                      <div
                        className="display"
                        style={{ fontSize: 24, fontWeight: 800, color: "var(--navy-900)", marginTop: 6 }}
                      >
                        {formatCountdown(currentPassEvent.startsAt, nowMs)}
                      </div>
                      <div style={{ fontSize: 12.5, color: "var(--text-secondary)", marginTop: 10 }}>
                        {t.screenshotsNotValid}
                      </div>
                    </div>
                  )}

                  <label
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 8,
                      fontSize: 12,
                      color: "var(--text-muted)",
                      marginTop: 12,
                      cursor: "pointer"
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={previewUnlocked}
                      onChange={(e) => setPreviewUnlocked(e.target.checked)}
                    />
                    <span>{t.previewUnlockedToggle}</span>
                  </label>

                  <div className="stack-sm" style={{ marginTop: 16 }}>
                    <button
                      type="button"
                      className="pill-btn black full sm"
                      onClick={() => setWalletSaved(true)}
                    >
                      <WalletIcon size={16} />
                      <span>{t.addToWalletBtn}</span>
                    </button>
                    {walletSaved && (
                      <div style={{ fontSize: 12, color: "var(--green-600)", fontWeight: 600 }}>
                        {t.walletAddedNote}
                      </div>
                    )}
                    <button
                      type="button"
                      className="pill-btn navy full sm"
                      onClick={() => openSellModal(currentPassTicket)}
                    >
                      <span>{t.transferOrSellBtn}</span>
                    </button>
                  </div>
                </div>

                <div className="pass-meta-grid">
                  <div
                    style={{
                      textAlign: "center",
                      fontWeight: 700,
                      fontSize: 14,
                      color: "var(--navy-900)",
                      marginBottom: 10
                    }}
                  >
                    {new Date(currentPassEvent.startsAt).toLocaleDateString(t.intlLocale, {
                      weekday: "short",
                      month: "long",
                      day: "numeric",
                      year: "numeric"
                    })}
                  </div>

                  <div className="pass-meta-row">
                    <span className="pass-meta-label">{t.metaSection}</span>
                    <strong>{currentPassEvent.venueName}</strong>
                  </div>
                  <div className="pass-meta-row">
                    <span className="pass-meta-label">{t.metaSeat}</span>
                    <strong>{currentPassTicket.seatLabel}</strong>
                  </div>
                  <div className="pass-meta-row">
                    <span className="pass-meta-label">{t.metaShowtime}</span>
                    <strong>
                      {new Date(currentPassEvent.startsAt).toLocaleTimeString(t.intlLocale, {
                        hour: "2-digit",
                        minute: "2-digit"
                      })}
                    </strong>
                  </div>
                  <div className="pass-meta-row">
                    <span className="pass-meta-label">{t.metaFaceValuePaid}</span>
                    <strong style={{ color: "var(--green-600)" }}>
                      {formatCents(
                        currentPassTicket.faceValueCents,
                        currentPassEvent.currency,
                        t.intlLocale
                      )}
                    </strong>
                  </div>
                  <div className="pass-meta-row">
                    <span className="pass-meta-label">{t.metaOrderNo}</span>
                    <span className="mono" style={{ fontSize: 12 }}>
                      {currentPassTicket.orderId}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* ======================================================
          SUB-VIEW B: MANAGE YOUR TICKETS (Screenshot #5!)
          ====================================================== */}
      {subMode === "manage" && (
        <div>
          <div
            style={{
              background: "var(--navy-900)",
              color: "#ffffff",
              borderRadius: 12,
              padding: "12px 18px",
              fontWeight: 800,
              fontSize: 15,
              textAlign: "center",
              marginBottom: 14
            }}
          >
            {t.yourTicketsHeader}
          </div>

          <div
            className="card"
            style={{
              padding: "8px 14px",
              marginBottom: 16,
              display: "flex",
              alignItems: "center",
              gap: 10
            }}
          >
            <SearchIcon size={18} />
            <input
              className="market-search-input"
              placeholder={t.searchTicketsPlaceholder}
              value={ticketSearch}
              onChange={(e) => setTicketSearch(e.target.value)}
            />
          </div>

          {groupedTickets.length === 0 ? (
            <div className="card card-padded" style={{ textAlign: "center", color: "var(--text-secondary)" }}>
              {t.noActivePassTitle}
            </div>
          ) : (
            groupedTickets.map(({ event, items }) => {
              const isCollapsed = Boolean(collapsedVenues[event.id]);
              return (
                <div key={event.id} className="venue-group-card">
                  <button
                    type="button"
                    className="venue-group-header"
                    onClick={() =>
                      setCollapsedVenues((prev) => ({ ...prev, [event.id]: !prev[event.id] }))
                    }
                  >
                    <div>
                      <div style={{ fontSize: 12, opacity: 0.8 }}>
                        {new Date(event.startsAt).toLocaleDateString(t.intlLocale, {
                          weekday: "short",
                          month: "short",
                          day: "numeric",
                          year: "numeric"
                        })}{" "}
                        · {event.policyConfig.jurisdictionCode}
                      </div>
                      <div className="display" style={{ fontSize: 16, fontWeight: 800 }}>
                        {event.venueName} — {event.city}
                      </div>
                    </div>
                    <span
                      style={{
                        width: 28,
                        height: 28,
                        borderRadius: "50%",
                        background: "rgba(255,255,255,0.16)",
                        display: "grid",
                        placeItems: "center",
                        fontWeight: 800
                      }}
                    >
                      {isCollapsed ? "+" : "-"}
                    </span>
                  </button>

                  {!isCollapsed &&
                    items.map((tkt) => {
                      const isActive = tkt.status === "ACTIVE";
                      const isSelected = selectedIds.includes(tkt.id);
                      const openListing = allListings.find(
                        (l) => l.ticketId === tkt.id && l.status === "OPEN"
                      );
                      const tierName =
                        event.tiers.find((tier) => tier.id === tkt.tierId)?.name ?? "General";

                      return (
                        <div
                          key={tkt.id}
                          className={`ticket-select-row ${isSelected ? "selected" : ""}`}
                        >
                          <div style={{ display: "flex", alignItems: "flex-start", gap: 14 }}>
                            <input
                              type="checkbox"
                              className="ticket-checkbox"
                              disabled={!isActive}
                              checked={isSelected}
                              onChange={() => toggleSelectTicket(tkt.id)}
                            />
                            <div>
                              <div className="row-wrap" style={{ gap: 6 }}>
                                <strong style={{ fontSize: 15, color: "var(--navy-900)" }}>
                                  {event.name}
                                </strong>
                                <span
                                  className={`tag-pill ${
                                    isActive
                                      ? "green"
                                      : tkt.status === "LISTED_IN_POOL"
                                        ? "gold"
                                        : "crimson"
                                  }`}
                                >
                                  {tkt.status}
                                </span>
                              </div>
                              <div style={{ fontSize: 13, color: "var(--text-secondary)", marginTop: 3 }}>
                                {tierName} · Seat <strong>{tkt.seatLabel}</strong> ·{" "}
                                <span className="mono" style={{ fontSize: 12 }}>
                                  Order #{tkt.orderId}
                                </span>
                              </div>
                              <div
                                style={{
                                  fontSize: 13.5,
                                  fontWeight: 700,
                                  color: "var(--navy-900)",
                                  marginTop: 4
                                }}
                              >
                                {t.faceValueLabel}:{" "}
                                {formatCents(tkt.faceValueCents, event.currency, t.intlLocale)}
                              </div>
                            </div>
                          </div>

                          <div className="row-wrap">
                            {isActive && (
                              <>
                                <button
                                  type="button"
                                  className="pill-btn gold sm"
                                  disabled={busy}
                                  onClick={() => openSellModal(tkt)}
                                >
                                  {t.sellMarketplaceBtn}
                                </button>
                                <button
                                  type="button"
                                  className="pill-btn white sm"
                                  disabled={busy}
                                  onClick={() => openTransferModal(tkt)}
                                >
                                  {t.transferFriendBtn}
                                </button>
                              </>
                            )}
                            {openListing && (
                              <button
                                type="button"
                                className="pill-btn white sm"
                                disabled={busy}
                                onClick={() => onWithdrawListing(openListing.id)}
                              >
                                {t.withdrawListingBtn}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                </div>
              );
            })
          )}

          {/* Fixed Bottom Action Prompt (Directly modeled on Screenshot #5!) */}
          <div className="manage-sticky-bar">
            <div style={{ fontSize: 14, fontWeight: 700, color: "var(--navy-900)" }}>
              {selectedIds.length > 0
                ? `${selectedIds.length} ${t.ticketsSelectedSuffix}`
                : t.selectTicketsPrompt}
            </div>
            <div className="row-wrap">
              <button
                type="button"
                className="pill-btn gold sm"
                disabled={!firstSelectedTicket || busy}
                onClick={() => firstSelectedTicket && openSellModal(firstSelectedTicket)}
              >
                {t.sellMarketplaceBtn}
              </button>
              <button
                type="button"
                className="pill-btn navy sm"
                disabled={!firstSelectedTicket || busy}
                onClick={() => firstSelectedTicket && openTransferModal(firstSelectedTicket)}
              >
                {t.transferFriendBtn}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ======================================================
          MODAL 1: SELL ON OFFICIAL MARKETPLACE (100% FACE VALUE)
          ====================================================== */}
      {sellModalTicket && (() => {
        const ev = eventMap.get(sellModalTicket.eventId);
        if (!ev) return null;
        const scalperMinor = Math.round(sellModalTicket.faceValueCents * 2.5);
        const breakdown = calculateResaleBreakdown(
          sellModalTicket.faceValueCents,
          ev.policyConfig.feeAbsorptionPolicy,
          undefined,
          undefined,
          ev.currency
        );

        async function submitListing(overrideMinor?: number) {
          setSellBlockError(null);
          const minor =
            overrideMinor ??
            parseMajorInputToMinorUnits(sellPriceInput, ev!.currency) ??
            sellModalTicket!.faceValueCents;
          const res = await onListTicket(sellModalTicket!.id, minor);
          if (res.ok) {
            setSellModalTicket(null);
            setSelectedIds((prev) => prev.filter((id) => id !== sellModalTicket!.id));
          } else if (res.error) {
            setSellBlockError(res.error);
          }
        }

        return (
          <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={t.sellModalTitle}>
            <div className="modal-sheet">
              <div className="modal-header">
                <strong className="display" style={{ fontSize: 17 }}>
                  {t.sellModalTitle}
                </strong>
                <button
                  type="button"
                  style={{ background: "transparent", border: "none", color: "#fff", cursor: "pointer" }}
                  onClick={() => setSellModalTicket(null)}
                >
                  <CloseIcon size={20} />
                </button>
              </div>

              <div className="modal-body">
                <div>
                  <div style={{ fontWeight: 800, fontSize: 16, color: "var(--navy-900)" }}>
                    {ev.name}
                  </div>
                  <div style={{ fontSize: 13, color: "var(--text-secondary)", marginTop: 2 }}>
                    Seat <strong>{sellModalTicket.seatLabel}</strong> · {t.sellModalSubtitle}
                  </div>
                </div>

                <div>
                  <label
                    style={{
                      display: "block",
                      fontSize: 12.5,
                      fontWeight: 700,
                      color: "var(--text-secondary)",
                      marginBottom: 6
                    }}
                  >
                    {t.askingPriceLabel} ({ev.currency})
                  </label>
                  <input
                    className="field-input"
                    value={sellPriceInput}
                    onChange={(e) => {
                      setSellPriceInput(e.target.value);
                      setSellBlockError(null);
                    }}
                  />
                </div>

                {sellBlockError && (
                  <div className="anti-scalp-alert" role="alert">
                    <div className="row-wrap" style={{ gap: 8 }}>
                      <ShieldIcon size={18} />
                      <span>{sellBlockError}</span>
                    </div>
                  </div>
                )}

                <div
                  style={{
                    background: "var(--surface-canvas)",
                    borderRadius: 12,
                    padding: 14,
                    border: "1px solid var(--border-light)"
                  }}
                >
                  <div className="price-box-row">
                    <span>{t.faceValueLabel}</span>
                    <strong>{formatCents(breakdown.faceValueCents, ev.currency, t.intlLocale)}</strong>
                  </div>
                  <div className="price-box-row">
                    <span>{t.sellerRefundLabel}</span>
                    <strong>{formatCents(breakdown.sellerReceivesCents, ev.currency, t.intlLocale)}</strong>
                  </div>
                  <div className="price-box-row" style={{ color: "var(--green-600)", fontWeight: 800 }}>
                    <span>{t.platformProfitLabel}</span>
                    <span>{formatCents(0, ev.currency, t.intlLocale)}</span>
                  </div>
                </div>

                <div className="stack-sm">
                  <button
                    type="button"
                    className="pill-btn green full"
                    disabled={busy}
                    onClick={() => void submitListing()}
                  >
                    {t.confirmFaceValueListBtn} (
                    {formatCents(sellModalTicket.faceValueCents, ev.currency, t.intlLocale)})
                  </button>

                  <button
                    type="button"
                    className="pill-btn danger-soft full sm"
                    disabled={busy}
                    onClick={() => {
                      setSellPriceInput(minorUnitsToMajorString(scalperMinor, ev.currency));
                      void submitListing(scalperMinor);
                    }}
                  >
                    <ShieldIcon size={15} />
                    <span>
                      {t.testScalperMarkupBtn} ({formatCents(scalperMinor, ev.currency, t.intlLocale)})
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ======================================================
          MODAL 2: TRANSFER TICKET TO FRIEND (US-NY COMPLIANT)
          ====================================================== */}
      {transferModalTicket && (() => {
        const ev = eventMap.get(transferModalTicket.eventId);
        if (!ev) return null;
        const allowed = ev.policyConfig.transferMode === "DIRECT_TRANSFER_ALLOWED";

        return (
          <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={t.transferModalTitle}>
            <div className="modal-sheet">
              <div className="modal-header">
                <strong className="display" style={{ fontSize: 17 }}>
                  {t.transferModalTitle}
                </strong>
                <button
                  type="button"
                  style={{ background: "transparent", border: "none", color: "#fff", cursor: "pointer" }}
                  onClick={() => setTransferModalTicket(null)}
                >
                  <CloseIcon size={20} />
                </button>
              </div>

              <div className="modal-body">
                <div style={{ fontWeight: 700, color: "var(--navy-900)" }}>
                  {ev.name} · Seat {transferModalTicket.seatLabel}
                </div>

                {allowed ? (
                  <>
                    <div>
                      <label
                        style={{
                          display: "block",
                          fontSize: 12.5,
                          fontWeight: 700,
                          color: "var(--text-secondary)",
                          marginBottom: 6
                        }}
                      >
                        {t.transferRecipientLabel}
                      </label>
                      <input
                        className="field-input"
                        value={transferEmail}
                        onChange={(e) => setTransferEmail(e.target.value)}
                      />
                    </div>
                    <button
                      type="button"
                      className="pill-btn navy full"
                      disabled={busy || !transferEmail.trim()}
                      onClick={async () => {
                        const ok = await onInitiateTransfer(transferModalTicket.id, transferEmail.trim());
                        if (ok) setTransferModalTicket(null);
                      }}
                    >
                      {t.sendTransferBtn}
                    </button>
                  </>
                ) : (
                  <>
                    <div className="anti-scalp-alert">
                      {t.transferBlockedExplain}
                    </div>
                    <button
                      type="button"
                      className="pill-btn gold full"
                      onClick={() => {
                        const target = transferModalTicket;
                        setTransferModalTicket(null);
                        openSellModal(target);
                      }}
                    >
                      {t.sellMarketplaceBtn}
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
