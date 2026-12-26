"use client";

import { ActionDialog } from "./ActionDialog";

import { useSite } from "./Site";
import { useEffect, useMemo, useState } from "react";
import { LivePass } from "./LivePass";
import { WalletClaims, type Claim } from "./WalletClaims";
import { calculateResaleBreakdown, isExchangeWindowOpen } from "@ihatestubhub/core";
import {
  formatCents,
  formatTransferDeadline,
  minorUnitsToMajorString,
  parseMajorInputToMinorUnits,
  type EventRecord,
  type ExchangeListingRecord,
  type IncomingTransfer,
  type TicketRecord,
  type Wallet
} from "@/lib/api";
import type { OperationsText } from "@/lib/operations-messages";
import { formatVenueTime } from "@/lib/venue-time";
import type { UiStrings } from "@/lib/i18n";
import {
  CheckCircleIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  SearchIcon,
  ShieldIcon,
  TicketIcon
} from "./Icons";

export type TicketsSubMode = "pass" | "manage";

interface TicketsViewProps {
  t: UiStrings;
  subMode: TicketsSubMode;
  exchangeText: OperationsText;
  locale: string;
  onCheckPayment:(id:string)=>void;
  onCancelPurchase: (id: string) => void;
  onCancelAuto:(id:string)=>void;
  onChangeSubMode: (mode: TicketsSubMode) => void;
  events: EventRecord[];
  myTickets: TicketRecord[];
  demo: boolean;
  wallet: Wallet | null;
  onClaim: Claim;
  allListings: ExchangeListingRecord[];
  incomingTransfers: IncomingTransfer[];
  busy: boolean;
  onBrowseMarketplace: () => void;
  onPassTokenIssued: (token: string, eventId: string) => void;
  onListTicket: (ticketId: string, requestedPriceCents?: number) => Promise<{ ok: boolean; error?: string }>;
  onWithdrawListing: (listingId: string) => void;
  onInitiateTransfer: (ticketId: string, toEmail: string) => Promise<boolean>;
  onAcceptTransfer: (transferId: string) => void;
}

export function TicketsView({
  t,
  subMode,
  exchangeText,
  locale,
  onCheckPayment,
  onCancelPurchase,
  onCancelAuto,
  onChangeSubMode,
  events,
  myTickets,
  demo,
  wallet,
  onClaim,
  allListings,
  incomingTransfers,
  busy,
  onBrowseMarketplace,
  onPassTokenIssued,
  onListTicket,
  onWithdrawListing,
  onInitiateTransfer,
  onAcceptTransfer
}: TicketsViewProps) {
  const { features, site } = useSite();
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
  const [nowMs, setNowMs] = useState(() => Date.now());
  // A previously fetched invitation can expire between wallet refreshes.
  const claimableTransfers = incomingTransfers.filter(
    (transfer) => transfer.id && eventMap.has(transfer.eventId) && Date.parse(transfer.expiresAt) > nowMs
  );

  // Manage Tickets selection & search state
  const [ticketSearch, setTicketSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [collapsedVenues, setCollapsedVenues] = useState<Record<string, boolean>>({});

  // Sell & Transfer Modals
  const [sellModalTicket, setSellModalTicket] = useState<TicketRecord | null>(null);
  const [sellPriceInput, setSellPriceInput] = useState("");
  const [sellBlockError, setSellBlockError] = useState<string | null>(null);

  const [transferModalTicket, setTransferModalTicket] = useState<TicketRecord | null>(null);
  const [transferEmail, setTransferEmail] = useState("");

  const safePassIndex = activeTickets.length > 0 ? Math.min(passIndex, activeTickets.length - 1) : 0;
  const currentPassTicket = activeTickets[safePassIndex] ?? null;
  const currentPassEvent = currentPassTicket ? eventMap.get(currentPassTicket.eventId) ?? null : null;

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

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

  function canList(ticket: TicketRecord, now = nowMs) {
    const event = eventMap.get(ticket.eventId);
    return features.marketplace && !!event && (ticket.faceValueCents > 0 || event.allocation !== "DIRECT") &&
      isExchangeWindowOpen(new Date(event.startsAt), event.policyConfig, new Date(now));
  }

  function openSellModal(ticket: TicketRecord) {
    const ev = eventMap.get(ticket.eventId);
    setSellModalTicket(ticket);
    setSellPriceInput(minorUnitsToMajorString(ticket.faceValueCents, ev?.currency ?? site.currency));
    setSellBlockError(null);
  }

  function openTransferModal(ticket: TicketRecord) {
    setTransferModalTicket(ticket);
    setTransferEmail("");
  }

  const statusLabels: Record<string, string> = {
    ACTIVE: t.active, LISTED_IN_POOL: t.listed, TRANSFERRED_OUT: t.transferred,
    TRANSFER_PENDING: t.transferPending, MATCHING_LOCKED: t.held,
    EXPIRED: t.expired, RESERVED: t.held, CHECKED_IN: t.checkedIn, REVOKED: t.revoked
  };
  const activeById = new Map(activeTickets.map((ticket) => [ticket.id, ticket]));
  const selected = selectedIds.filter((id) => activeById.has(id));
  const [reviewIds, setReviewIds] = useState<string[]>([]);

  // Each seat needs its own price or recipient confirmation. Keep the unprocessed
  // seats selected on cancellation or failure, even across events/currencies.
  function startReview(kind: "sell" | "transfer") {
    if (selected.length === 0) return;
    setReviewIds(selected);
    const ticket = activeById.get(selected[0])!;
    if (kind === "sell") openSellModal(ticket);
    else openTransferModal(ticket);
  }

  function advance(ticketId: string, kind: "sell" | "transfer") {
    const remaining = reviewIds.filter((id) => id !== ticketId && activeById.has(id));
    setSelectedIds((ids) => ids.filter((id) => id !== ticketId));
    setReviewIds(remaining);
    setSellModalTicket(null);
    setTransferModalTicket(null);
    if (remaining.length) {
      const next = activeById.get(remaining[0])!;
      if (kind === "sell") openSellModal(next);
      else openTransferModal(next);
    }
  }

  return (
    <div className="page-container">
      {/* Top Mode Switcher */}
      <div className="tickets-mode-bar">
        <div className="segmented-control" role="tablist" aria-label={t.navTickets}
          onKeyDown={event => {
            if (event.altKey || event.ctrlKey || event.metaKey) return;
            const mode = event.key === "Home" ? "pass" : event.key === "End" ? "manage"
              : event.key === "ArrowLeft" || event.key === "ArrowRight" ? subMode === "pass" ? "manage" : "pass"
              : null;
            if (!mode) return;
            event.preventDefault();
            onChangeSubMode(mode);
            document.getElementById("wallet-tab-" + mode)?.focus();
          }}>
          <button
            type="button"
            role="tab"
            id="wallet-tab-pass"
            aria-controls="wallet-pass"
            tabIndex={subMode === "pass" ? 0 : -1}
            aria-selected={subMode === "pass"}
            className={`seg-btn ${subMode === "pass" ? "active" : ""}`}
            onClick={() => onChangeSubMode("pass")}
          >
            {t.modeGamedayPass}
          </button>
          <button
            type="button"
            role="tab"
            id="wallet-tab-manage"
            aria-controls="wallet-manage"
            tabIndex={subMode === "manage" ? 0 : -1}
            aria-selected={subMode === "manage"}
            className={`seg-btn ${subMode === "manage" ? "active" : ""}`}
            onClick={() => onChangeSubMode("manage")}
          >
            {t.modeManageTickets} ({myTickets.length})
          </button>
        </div>

        {claimableTransfers.length > 0 && (
          <div className="tag-pill green" style={{ padding: "6px 12px" }}>
            <CheckCircleIcon size={14} />
            <span>
              {t.incomingTransferBanner} ({claimableTransfers.length})
            </span>
          </div>
        )}
      </div>

      {wallet && <WalletClaims wallet={wallet} events={eventMap} t={t} now={nowMs} busy={busy} onClaim={onClaim} />}

      {wallet?.direct?.map(item => {
        const event = eventMap.get(item.eventId);
        const tier = event?.tiers.find(tier => tier.id === item.tierId);
        if (!event || !tier) return null;
        const ticketIndex = activeTickets.findIndex(ticket => ticket.orderId === item.orderId);
        const retry = ["CANCELLED", "FAILED", "EXPIRED"].includes(item.status);
        const pending = item.status === "PENDING";
        const expires = Date.parse(item.expiresAt);
        if (item.status === "PAID" && ticketIndex < 0) return null;
        return (
          <section key={item.id} className="card card-padded stack-sm purchase-receipt">
            <strong>{event.name} · {tier.name} × {item.quantity} · {formatCents(item.amountCents, item.currency, t.intlLocale)}</strong>
            <p>
              {item.status === "PAID" ? t.claimSuccess : exchangeText[item.status]}
              {pending && expires > nowMs && <> · {exchangeText.heldUntil}{" "}
                <time dateTime={item.expiresAt}>{formatVenueTime(expires, t.intlLocale, event.timeZone, "deadline")}</time>
              </>}
              {!pending && item.status !== "PAID" && <> · {exchangeText.noTicket}</>}
            </p>
            <div className="row-wrap">
              {ticketIndex >= 0 && (
                <button className="pill-btn navy sm" onClick={() => {
                  setPassIndex(ticketIndex);
                  onChangeSubMode("pass");
                  requestAnimationFrame(() => document.querySelector(".gameday-pass-card")?.scrollIntoView({ block: "center" }));
                }}>{exchangeText.showTicket}</button>
              )}
              {pending && <>
                <button className="pill-btn navy sm" disabled={busy} onClick={() => onCheckPayment(item.id)}>
                  {exchangeText.resumePayment}
                </button>
                {expires > nowMs && <button className="pill-btn white sm" disabled={busy}
                  onClick={() => onCancelPurchase(item.id)}>{exchangeText.releaseHold}</button>}
              </>}
              {retry && Date.parse(event.startsAt) > nowMs && (
                <a className="pill-btn navy sm" href={"/events/" + encodeURIComponent(event.slug) + "?" +
                  new URLSearchParams({ tier: item.tierId, quantity: String(item.quantity), locale })}>
                  {t.retry}
                </a>
              )}
            </div>
          </section>
        );
      })}

      {wallet?.exchange?.map((item) => {
        const ev = eventMap.get(item.eventId);
        const tier = ev?.tiers.find((tier) => tier.id === item.tierId);
        const setup = item.kind === "SETUP";
        const ready = item.status === "READY";
        const failed = item.status === "FAILED" || item.status === "EXPIRED";
        return (
          <section key={item.id} className="card card-padded stack-sm" style={{ marginBottom: 16 }}>
            <strong>
              {ev?.name} · {tier?.name} · {formatCents(item.amount, item.currency, t.intlLocale)}
            </strong>
            <p>
              {failed
                ? exchangeText.autoFailed
                : ready
                  ? exchangeText.setupReady
                  : setup
                    ? exchangeText.setupPending
                    : exchangeText.paymentPending}
            </p>
            <div className="row-between" style={{ flexWrap: "wrap", gap: 8 }}>
              {!ready && !failed && (
                <button
                  className="pill-btn navy sm"
                  type="button"
                  disabled={busy}
                  onClick={() => onCheckPayment(item.id)}
                >
                  {setup ? exchangeText.setupPending : exchangeText.resumePayment}
                </button>
              )}
              {setup && (
                <button
                  className="pill-btn white sm"
                  type="button"
                  disabled={busy}
                  onClick={() => onCancelAuto(item.waitlistId)}
                >
                  {exchangeText.cancelAuto}
                </button>
              )}
            </div>
          </section>
        );
      })}
      {wallet?.refunds?.map((item) => (
        <section key={item.id} className="card card-padded stack-sm" style={{ marginBottom: 16 }}>
          <strong>
            {eventMap.get(item.eventId)?.name} · {formatCents(item.amount, item.currency, t.intlLocale)}
          </strong>
          <p>
            {item.status === "RELEASED"
              ? item.route === "NATIVE_REFUND"
                ? exchangeText.refundConfirmed
                : t.walletCreditLabel
              : item.status === "HELD"
                ? exchangeText.refundHeld
                : exchangeText.refundReview}
          </p>
        </section>
      ))}

      {/* Incoming Controlled Transfers Banner */}
      {claimableTransfers.length > 0 && (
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
            {claimableTransfers.map((xfr) => (
              <div key={xfr.id} className="row-between" style={{ flexWrap: "wrap" }}>
                <span style={{ fontSize: 14 }}>
                  {eventMap.get(xfr.eventId)?.name} · <strong>{xfr.seatLabel}</strong>
                  <small style={{ display: "block" }}>
                    {t.expires}{" "}
                    <time dateTime={xfr.expiresAt}>
                      {formatTransferDeadline(xfr.expiresAt, t.intlLocale, eventMap.get(xfr.eventId)?.timeZone)}
                    </time>
                  </small>
                </span>
                <button
                  type="button"
                  className="pill-btn green sm"
                  disabled={busy}
                  onClick={() => {
                    const now = Date.now();
                    if (Date.parse(xfr.expiresAt) <= now) setNowMs(now);
                    else onAcceptTransfer(xfr.id);
                  }}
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
      <div id="wallet-pass" role="tabpanel" aria-labelledby="wallet-tab-pass" hidden={subMode !== "pass"}>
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
              {features.marketplace && (
                <button
                  type="button"
                  className="pill-btn navy"
                  style={{ marginTop: 18 }}
                  onClick={onBrowseMarketplace}
                >
                  {t.ctaBrowseMarketplace}
                </button>
              )}
            </div>
          ) : (
            <div className="gameday-stage">
              <div className="pass-pager-header">
                <button
                  type="button"
                  className="pager-circle"
                  aria-label={t.previousTicket}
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
                  aria-label={t.nextTicket}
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

                <LivePass key={currentPassTicket.id + ":" + currentPassTicket.credentialVersion}
                  t={t} event={currentPassEvent} ticket={currentPassTicket} demo={demo}
                  onIssued={onPassTokenIssued} onSell={canList(currentPassTicket) ? () => openSellModal(currentPassTicket) : undefined} />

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
                    <time dateTime={currentPassEvent.startsAt}>
                      {formatVenueTime(currentPassEvent.startsAt, t.intlLocale, currentPassEvent.timeZone, "date")}
                    </time>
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
                      {formatVenueTime(currentPassEvent.startsAt, t.intlLocale, currentPassEvent.timeZone, "time")}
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

      </div>
      {/* ======================================================
          SUB-VIEW B: MANAGE YOUR TICKETS (Screenshot #5!)
          ====================================================== */}
      <div id="wallet-manage" role="tabpanel" aria-labelledby="wallet-tab-manage" hidden={subMode !== "manage"}>
      {subMode === "manage" && (
        <>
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
              aria-label={t.searchTicketsPlaceholder}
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
                    aria-expanded={!isCollapsed}
                    aria-label={[event.name, event.venueName, event.city, formatVenueTime(event.startsAt, t.intlLocale, event.timeZone)].join(" · ")}
                    onClick={() =>
                      setCollapsedVenues((prev) => ({ ...prev, [event.id]: !prev[event.id] }))
                    }
                  >
                    <div>
                      <div style={{ fontSize: 12, opacity: 0.8 }}>
                        <time dateTime={event.startsAt}>{formatVenueTime(event.startsAt, t.intlLocale, event.timeZone)}</time>{" "}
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
                      const isSelected = isActive && selectedIds.includes(tkt.id);
                      const openListing = allListings.find(
                        (l) => l.ticketId === tkt.id && l.status === "OPEN"
                      );
                      const tierName =
                        event.tiers.find((tier) => tier.id === tkt.tierId)?.name ?? t.navTickets;

                      return (
                        <div
                          key={tkt.id}
                          className={`ticket-select-row ${isSelected ? "selected" : ""}`}
                        >
                          <div style={{ display: "flex", alignItems: "flex-start", gap: 14 }}>
                            <input
                              type="checkbox"
                              className="ticket-checkbox"
                              aria-label={[t.ticketSelection, event.name, tierName, t.metaSeat, tkt.seatLabel].join(" · ")}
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
                                  {statusLabels[tkt.status] ?? tkt.status}
                                </span>
                              </div>
                              <div style={{ fontSize: 13, color: "var(--text-secondary)", marginTop: 3 }}>
                                {tierName} · {t.metaSeat} <strong>{tkt.seatLabel}</strong> ·{" "}
                                <span className="mono" style={{ fontSize: 12 }}>
                                  {t.metaOrderNo} {tkt.orderId}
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
                                {canList(tkt) && (
                                  <button
                                    type="button"
                                    className="pill-btn gold sm"
                                    disabled={busy}
                                    onClick={() => openSellModal(tkt)}
                                  >
                                    {t.sellMarketplaceBtn}
                                  </button>
                                )}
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
              {selected.length > 0
                ? `${selected.length} ${t.ticketsSelectedSuffix}`
                : t.selectTicketsPrompt}
            </div>
            <div className="row-wrap">
              {features.marketplace && (
                <button
                  type="button"
                  className="pill-btn gold sm"
                  disabled={!selected.length || busy || selected.some(id => !canList(activeById.get(id)!))}
                  onClick={() => startReview("sell")}
                >
                  {t.sellMarketplaceBtn}
                </button>
              )}
              <button
                type="button"
                className="pill-btn navy sm"
                disabled={!selected.length || busy}
                onClick={() => startReview("transfer")}
              >
                {t.transferFriendBtn}
              </button>
            </div>
          </div>
        </>
      )}
      </div>

      {/* ======================================================
          MODAL 1: SELL ON OFFICIAL MARKETPLACE (100% FACE VALUE)
          ====================================================== */}
      {features.marketplace && sellModalTicket && (() => {
        const ev = eventMap.get(sellModalTicket.eventId);
        if (!ev) return null;
        const scalperMinor = Math.round(sellModalTicket.faceValueCents * 2.5);
        const price = parseMajorInputToMinorUnits(sellPriceInput, ev.currency);
        const breakdown = price ? calculateResaleBreakdown(
          price,
          ev.policyConfig.feeAbsorptionPolicy,
          undefined,
          undefined,
          ev.currency
        ) : null;

        async function submitListing(overrideMinor?: number) {
          setSellBlockError(null);
          const minor = overrideMinor ?? price;
          if (!minor || !canList(sellModalTicket!, Date.now())) return;
          const res = await onListTicket(sellModalTicket!.id, minor);
          if (res.ok) {
            advance(sellModalTicket!.id, "sell");
          } else if (res.error) {
            setSellBlockError(res.error);
          }
        }

        return (
          <ActionDialog key={sellModalTicket.id} hasInlineError title={t.sellModalTitle} closeLabel={t.closeBtn}
            busy={busy} onDismiss={() => { setReviewIds([]); setSellModalTicket(null); }}>
            {!canList(sellModalTicket) && <p role="alert">{t.exchangeClosed}</p>}
            {reviewIds.length > 0 && <strong>{t.remaining} {reviewIds.length}</strong>}
            <div>
              <div style={{ fontWeight: 800, fontSize: 16, color: "var(--navy-900)" }}>
                {ev.name}
              </div>
              <div style={{ fontSize: 13, color: "var(--text-secondary)", marginTop: 2 }}>
                {t.metaSeat} <strong>{sellModalTicket.seatLabel}</strong> · {t.sellModalSubtitle}
              </div>
            </div>

            <div>
              <label
                htmlFor="ticket-price"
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
                id="ticket-price"
                className="field-input"
                aria-label={t.askingPriceLabel}
                inputMode="decimal"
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
                <strong>{formatCents(sellModalTicket.faceValueCents, ev.currency, t.intlLocale)}</strong>
              </div>
              <div className="price-box-row">
                <span>{t.sellerRefundLabel}</span>
                <strong>{breakdown ? formatCents(breakdown.sellerReceivesCents, ev.currency, t.intlLocale) : "—"}</strong>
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
                disabled={busy || !price || !canList(sellModalTicket)}
                onClick={() => void submitListing()}
              >
                {price ? t.listPrice + " · " + formatCents(price, ev.currency, t.intlLocale) : t.invalidPrice}
              </button>

              <button
                type="button"
                className="pill-btn danger-soft full sm"
                disabled={busy || !canList(sellModalTicket)}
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
          </ActionDialog>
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
          <ActionDialog key={transferModalTicket.id} title={t.transferModalTitle} closeLabel={t.closeBtn}
            busy={busy} onDismiss={() => { setReviewIds([]); setTransferModalTicket(null); }}>
            {reviewIds.length > 0 && <strong>{t.remaining} {reviewIds.length}</strong>}
            <div style={{ fontWeight: 700, color: "var(--navy-900)" }}>
              {ev.name} · {t.metaSeat} {transferModalTicket.seatLabel}
            </div>

            {allowed ? (
              <>
                <div>
                  <label
                    htmlFor="transfer-recipient"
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
                    id="transfer-recipient"
                    className="field-input"
                    aria-label={t.transferRecipientLabel}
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
                    if (ok) advance(transferModalTicket.id, "transfer");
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
                {canList(transferModalTicket) && (
                  <button
                    type="button"
                    className="pill-btn gold full"
                    onClick={() => {
                      const target = transferModalTicket;
                      setTransferModalTicket(null);
                      setReviewIds([]);
                      openSellModal(target);
                    }}
                  >
                    {t.sellMarketplaceBtn}
                  </button>
                )}
              </>
            )}
          </ActionDialog>
        );
      })()}
    </div>
  );
}
