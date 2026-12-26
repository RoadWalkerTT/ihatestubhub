"use client";

import { useSaleDeadline } from "@/lib/useSaleDeadline";
import { resaleTier } from "@/lib/catalog";
import { PosterArt, useSite } from "./Site";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IdentityVerification } from "./IdentityVerification";
import { calculateResaleBreakdown, createLotteryCommitment, exchangeCloseTimeMs, meetsVerificationLevel } from "@ihatestubhub/core";
import {
  formatCents,
  type EventRecord,
  type IdentityRecord
} from "@/lib/api";
import type { OperationsText } from "@/lib/operations-messages";
import { formatVenueTime } from "@/lib/venue-time";
import { verificationLabel, type UiStrings } from "@/lib/i18n";
import {
  CheckCircleIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  HomeIcon,
  SearchIcon,
  ShieldIcon
} from "./Icons";

interface MarketplaceViewProps {
  t: UiStrings;
  work: OperationsText;
  ownedByEvent: Map<string, number>;
  initialSelection?: { tierId: string; quantity: number };
  onSignIn: () => void;
  onPurchase: (event: EventRecord, tierId: string, quantity: number, amount: number, requestId: string) => Promise<boolean>;
  events: EventRecord[];
  selectedSlug: string | null;
  autoConsent: string;
  exchangeWarning: string;
  loading: boolean;
  sessionIdentity: IdentityRecord | null;
  busy: boolean;
  onVerificationChange?: (identity: IdentityRecord) => void;
  onSelectEventForFlow: (slug: string | null) => void;
  onJoinWaitlist: (eventId: string, tierId: string, quantity: number, autoBuy: boolean, total:number) => Promise<boolean>;
  onEnterLottery: (eventId: string, tierId: string, quantity: number) => Promise<boolean>;
  onGoToTickets: () => void;
  onGoHome: () => void;
}

type RegionFilter = "ALL" | "US" | "EU" | "UK" | "TW" | "JP";

function posterThemeClass(code: string): string {
  const c = code.toLowerCase();
  if (c === "us-ga") return "poster-theme-us-ga";
  if (c === "us-ny") return "poster-theme-us-ny";
  if (c === "eu-fr") return "poster-theme-eu-fr";
  if (c === "uk") return "poster-theme-uk";
  if (c === "tw") return "poster-theme-tw";
  return "poster-theme-jp";
}

function matchesRegion(code: string, region: RegionFilter): boolean {
  if (region === "ALL") return true;
  if (region === "US") return code.startsWith("US");
  if (region === "EU") return code.startsWith("EU");
  return code === region;
}

export function MarketplaceView({
  t,
  work,
  ownedByEvent,
  initialSelection,
  onSignIn,
  onPurchase,
  events,
  selectedSlug,
  exchangeWarning,
  autoConsent,
  loading,
  sessionIdentity,
  busy,
  onVerificationChange,
  onSelectEventForFlow,
  onJoinWaitlist,
  onEnterLottery,
  onGoToTickets,
  onGoHome
}: MarketplaceViewProps) {
  const { features } = useSite();
  const [searchQuery, setSearchQuery] = useState("");
  const [regionFilter, setRegionFilter] = useState<RegionFilter>("ALL");

  // 4-step selection state
  const [step, setStep] = useState<2 | 3 | 4>(2);
  const [chosenTierId, setChosenTierId] = useState(initialSelection?.tierId ?? "");
  const [quantity, setQuantity] = useState(initialSelection?.quantity ?? 1);
  const [review, setReview] = useState<{ key: string; requestId: string }>();
  const [consent, setConsent] = useState("");
  const [auditVerifiedEventId, setAuditVerifiedEventId] = useState<string | null>(null);

  const selectedEvent = useMemo(
    () => events.find((e) => e.slug === selectedSlug) ?? null,
    [events, selectedSlug]
  );

  const chosenTier = selectedEvent?.tiers.find(tier => tier.id === chosenTierId);
  const activeTier = chosenTier ?? selectedEvent?.tiers[0];
  const directEvent = selectedEvent?.allocation === "DIRECT";
  // Only issued inventory opens the resale queue. Holds can expire.
  const resale = directEvent && !!activeTier && resaleTier(activeTier);
  const waitlist = resale || (!directEvent && selectedEvent?.lotteryStatus === "DRAWN");
  const deadline = !selectedEvent ? NaN : waitlist
    ? exchangeCloseTimeMs(new Date(selectedEvent.startsAt), selectedEvent.policyConfig)
    : Date.parse(selectedEvent.startsAt);
  const closed = !useSaleDeadline(deadline);
  const search = useRef<HTMLInputElement>(null);
  // A focused card can expire while the fan is browsing by keyboard.
  const posterRef = useCallback((card: HTMLButtonElement | null) => {
    if (!card) return;
    return () => {
      if (document.activeElement === card) search.current?.focus();
    };
  }, []);
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const lastPoster = useRef<string | null>(null);
  useEffect(() => {
    if (loading) return;
    if (selectedSlug && stepHeading.current) {
      window.scrollTo({ top: 0, behavior: "instant" });
      stepHeading.current.focus({ preventScroll: true });
    } else if (!selectedSlug && lastPoster.current) {
      (document.getElementById(lastPoster.current) ?? search.current)?.focus();
      lastPoster.current = null;
    }
  }, [loading, selectedSlug, step]);

  const filteredEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return events.filter((ev) => {
      if (!matchesRegion(ev.policyConfig.jurisdictionCode, regionFilter)) return false;
      if (!q) return true;
      return (
        ev.name.toLowerCase().includes(q) ||
        ev.city.toLowerCase().includes(q) ||
        ev.venueName.toLowerCase().includes(q) ||
        ev.currency.toLowerCase().includes(q)
      );
    });
  }, [events, searchQuery, regionFilter]);

  function openEventSelection(ev: EventRecord) {
    lastPoster.current = "poster-" + ev.id;
    setConsent("");
    const resaleOnly = ev.allocation === "DIRECT" && Date.now() >= Date.parse(ev.startsAt);
    setChosenTierId((resaleOnly ? ev.tiers.find(resaleTier) : ev.tiers[0])?.id ?? "");
    setQuantity(1);
    setStep(2);
    setAuditVerifiedEventId(null);
    onSelectEventForFlow(ev.slug);
  }

  // ========================================================
  // 4-STEP TICKET SELECTION FLOW (Matches Screenshot #4!)
  // ========================================================
  if (loading) return <div className="page-container" role="status">{t.loadingEvents}</div>;
  if (selectedEvent && activeTier) {
    const direct = directEvent && !resale;
    const required = selectedEvent.policyConfig.identityVerificationLevel;
    const needsVerification = sessionIdentity?.role === "FAN" &&
      !meetsVerificationLevel(sessionIdentity.verificationLevel, required);
    const maxLimit = waitlist ? 1 : selectedEvent.policyConfig.maxTicketsPerIdentity;
    const count = chosenTierId && !chosenTier ? 1 : Math.min(quantity, maxLimit);
    const remainingSeats = Math.max(0, activeTier.totalCapacity - activeTier.allocatedCount - (activeTier.heldCount ?? 0));
    const allowance = Math.max(0, maxLimit - (ownedByEvent.get(selectedEvent.id) ?? 0));
    const unavailable = direct && (remainingSeats < count || allowance < count);
    const primaryTotal = activeTier.faceValueCents * count;
    const breakdown = waitlist && primaryTotal > 0 ? calculateResaleBreakdown(
      primaryTotal,
      selectedEvent.policyConfig.feeAbsorptionPolicy,
      undefined,
      undefined,
      selectedEvent.currency
    ) : null;
    const buyerTotal = breakdown?.buyerPaysCents ?? primaryTotal;
    const offerKey = JSON.stringify([
      selectedEvent.id, activeTier.id, count, buyerTotal, selectedEvent.currency, waitlist, direct, required, deadline
    ]);
    const changed = review?.key !== offerKey || unavailable;
    const autoBuy = consent === offerKey;

    async function handleConfirmOrder() {
      if (changed || !review || !sessionIdentity || !activeTier || !(Date.now() < deadline)) return;
      if (direct) {
        await onPurchase(selectedEvent!, activeTier.id, count, buyerTotal, review.requestId);
        return;
      }
      const ok = waitlist
        ? await onJoinWaitlist(selectedEvent!.id, activeTier.id, 1, autoBuy, buyerTotal)
        : await onEnterLottery(selectedEvent!.id, activeTier.id, count);
      if (ok) setStep(4);
    }

    return (
      <div className="page-container">
        <div className="stepper-shell purchase-flow">
          <div className="stepper-subbar">
            <button
              type="button"
              className="circle-icon-btn"
              aria-label={t.backBtn}
              onClick={() => {
                if (step === 3) setStep(2);
                else onSelectEventForFlow(null);
              }}
            >
              <ChevronLeftIcon size={18} />
            </button>
            <h1 key={step} ref={stepHeading} tabIndex={-1} className="display" style={{ fontSize: 17, color: "var(--navy-900)", margin: 0 }}>
              {t.ticketSelectionTitle}
              <span className="visually-hidden"> · {step === 2 ? t.stepAddTicketsTitle : step === 3 ? t.stepReviewTitle : t.stepDoneTitle}</span>
            </h1>
            <button
              type="button"
              className="circle-icon-btn"
              aria-label={t.navHome}
              onClick={onGoHome}
            >
              <HomeIcon size={16} />
            </button>
          </div>

          {!directEvent && <div className="stepper-progress-band">
            <div className="stepper-dots" aria-hidden="true">
              <span className="step-node done">1</span>
              <span className="step-line done" />
              <span className={`step-node ${step >= 2 ? "active" : ""}`}>2</span>
              <span className={`step-line ${step >= 3 ? "done" : ""}`} />
              <span className={`step-node ${step >= 3 ? "active" : ""}`}>3</span>
              <span className={`step-line ${step >= 4 ? "done" : ""}`} />
              <span className={`step-node ${step >= 4 ? "active" : ""}`}>4</span>
            </div>
            <div className="display" style={{ fontSize: 18, fontWeight: 800, color: "var(--navy-900)" }}>
              {step === 2 ? t.stepAddTicketsTitle : step === 3 ? t.stepReviewTitle : t.stepDoneTitle}
            </div>
            <div style={{ fontSize: 13.5, color: "var(--text-secondary)", marginTop: 2 }}>
              {step === 2 ? t.stepAddTicketsSub : step === 3 ? t.stepReviewSub : t.stepDoneSub}
            </div>
          </div>}

          <div className="selection-navy-stage">
            <div className="selection-white-card">
              {closed && step !== 4 && <p role="alert" className="work-error">{waitlist ? t.exchangeClosed : t.salesClosed}</p>}
              <div className="floating-count-badge">
                <span style={{ fontSize: 16 }}>{count}</span>
                <span>{count === 1 ? t.ticket : t.ticketPlural}</span>
              </div>

              {step === 2 && (
                <div className="stack-md">
                  <div className="row-wrap" style={{ paddingRight: 50, gap: 6 }}>
                    {!directEvent && <span className="tag-pill gold">{selectedEvent.policyConfig.jurisdictionCode}</span>}
                    <span className="tag-pill navy">{selectedEvent.currency}</span>
                    <span className={`tag-pill ${waitlist ? "green" : "navy"}`}>
                      {direct ? work.directSale : waitlist ? t.waitlist : t.lottery}
                    </span>
                  </div>

                  <div>
                    <h2 className="display" style={{ fontSize: 23, color: "var(--navy-900)" }}>
                      {selectedEvent.name}
                    </h2>
                    <div style={{ fontSize: 14, color: "var(--text-secondary)", marginTop: 4 }}>
                      {selectedEvent.venueName} · {selectedEvent.city} ·{" "}
                      <time dateTime={selectedEvent.startsAt}>
                        {formatVenueTime(selectedEvent.startsAt, t.intlLocale, selectedEvent.timeZone)}
                      </time>
                    </div>
                  </div>

                  <div className="purchase-rules">
                    <ShieldIcon size={16} /> {t.kycTierLabel} · {verificationLabel(required, t)}
                  </div>
                  {selectedEvent.policyConfig.mandatoryAntiScalpNotice && (
                    <div
                      style={{
                        background: "var(--navy-50)",
                        borderRadius: 10,
                        padding: "10px 14px",
                        fontSize: 12.5,
                        color: "var(--navy-900)",
                        display: "flex",
                        alignItems: "center",
                        gap: 8
                      }}
                    >
                      <ShieldIcon size={16} />
                      <span>{selectedEvent.policyConfig.mandatoryAntiScalpNotice}</span>
                    </div>
                  )}

                  <div>
                    <label htmlFor="selected-ticket-tier"
                      style={{
                        display: "block",
                        fontSize: 12.5,
                        fontWeight: 700,
                        color: "var(--text-secondary)",
                        marginBottom: 6
                      }}
                    >
                      {t.selectTierLabel}
                    </label>
                    <select
                      className="field-select"
                      id="selected-ticket-tier"
                      value={activeTier.id}
                      onChange={e => {
                        setConsent("");
                        setQuantity(count);
                        setChosenTierId(e.target.value);
                      }}
                    >
                      {selectedEvent.tiers.map((tier) => (
                        <option key={tier.id} value={tier.id}>
                          {tier.name} — {formatCents(tier.faceValueCents, selectedEvent.currency, t.intlLocale)}
                        </option>
                      ))}
                    </select>
                  </div>

                  {resale && <p role="status">{work.soldOut} · {work.resaleWaitlist}</p>}
                  {((chosenTierId && !chosenTier) || quantity > maxLimit || unavailable) &&
                    <p role="alert">{unavailable && !remainingSeats ? work.soldOut : work.selectionChanged}</p>}
                  <div className="row-between" style={{ paddingTop: 4 }}>
                    <div style={{ flex: "1 1 120px" }}>
                      <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text-primary)" }}>
                        {t.qtyLabel}
                      </div>
                      <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>
                        {direct ? <>
                          {work.available} <strong>{remainingSeats}</strong><br />
                          {work.limit} <strong>{Math.min(remainingSeats, allowance)}</strong>
                        </> : <>
                          {t.maxLimitNotePrefix} <strong>{maxLimit}</strong> ·{" "}
                          {t.availableSeatsPrefix} <strong>{remainingSeats}</strong>
                        </>}
                      </div>
                    </div>

                    <div className="qty-stepper" role="group" aria-label={t.qtyLabel}>
                      <button
                        type="button"
                        className="qty-btn"
                        aria-label={t.fewerTickets}
                        disabled={closed || count <= 1}
                        onClick={() => { setChosenTierId(activeTier.id); setQuantity(count - 1); }}
                      >
                        -
                      </button>
                      <strong aria-live="polite" aria-atomic="true" style={{ minWidth: 22, textAlign: "center", fontSize: 16 }}>
                        {count}
                      </strong>
                      <button
                        type="button"
                        className="qty-btn"
                        aria-label={t.moreTickets}
                        disabled={closed || count >= maxLimit || (direct && count >= Math.min(allowance, remainingSeats))}
                        onClick={() => { setChosenTierId(activeTier.id); setQuantity(count + 1); }}
                      >
                        +
                      </button>
                    </div>
                  </div>

                  {direct && buyerTotal > 0 && <p className="purchase-rules">{work.holdInfo}</p>}
                  {!directEvent && features.lottery && (
                    <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>
                      {waitlist ? t.lotteryDrawnInfo : t.lotteryOpenInfo}
                    </div>
                  )}

                  {features.lottery && waitlist && selectedEvent.revealedSeedHex && (
                    <div>
                      <button
                        type="button"
                        className="pill-btn white sm"
                        onClick={() => {
                          const recomputed = createLotteryCommitment(selectedEvent.revealedSeedHex!);
                          if (recomputed === selectedEvent.lotteryCommitmentHash) {
                            setAuditVerifiedEventId(selectedEvent.id);
                          }
                        }}
                      >
                        <ShieldIcon size={15} />
                        <span>{t.verifyLotteryFairnessBtn}</span>
                      </button>
                      {auditVerifiedEventId === selectedEvent.id && (
                        <div
                          className="tag-pill green"
                          style={{ marginTop: 8, padding: "6px 12px", borderRadius: 10 }}
                        >
                          <CheckCircleIcon size={14} />
                          <span>{t.lotteryAuditPassed}</span>
                        </div>
                      )}
                    </div>
                  )}

                  <div
                    className="row-between"
                    style={{ paddingTop: 14, borderTop: "1px solid var(--border-light)" }}
                  >
                    <div>
                      <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                        {count} × {formatCents(activeTier.faceValueCents, selectedEvent.currency, t.intlLocale)}
                      </div>
                      <div className="display" style={{ fontSize: 22, fontWeight: 800, color: "var(--navy-900)" }}>
                        {formatCents(buyerTotal, selectedEvent.currency, t.intlLocale)}
                      </div>
                    </div>

                    <button
                      type="button"
                      className="pill-btn navy"
                      disabled={closed || unavailable}
                      onClick={() => {
                        if (!(Date.now() < deadline)) return;
                        setChosenTierId(activeTier.id);
                        setQuantity(count);
                        setReview({ key: offerKey, requestId: crypto.randomUUID() });
                        setStep(3);
                      }}
                    >
                      <span>{direct ? buyerTotal ? work.buyTickets : work.getTickets : resale ? work.joinQueue : t.continueBtn}</span>
                      <ChevronRightIcon size={16} />
                    </button>
                  </div>
                </div>
              )}

              {step === 3 && (
                <div className="stack-md">
                  <h3 className="display" style={{ fontSize: 20, color: "var(--navy-900)" }}>
                    {t.priceBreakdownTitle}
                  </h3>

                  <div
                    style={{
                      background: "var(--surface-canvas)",
                      borderRadius: 12,
                      padding: 16,
                      border: "1px solid var(--border-light)"
                    }}
                  >
                    <div className="price-box-row">
                      <span>{selectedEvent.name}</span>
                      <strong>
                        {activeTier.name} × {count}
                      </strong>
                    </div>
                    <div className="price-box-row">
                      <span>{t.buyerPaysLabel}</span>
                      <strong>
                        {formatCents(buyerTotal, selectedEvent.currency, t.intlLocale)}
                      </strong>
                    </div>
                    {breakdown && (
                      <>
                        <div className="price-box-row">
                          <span>{t.sellerRefundLabel}</span>
                          <span>
                            {formatCents(breakdown.sellerReceivesCents, selectedEvent.currency, t.intlLocale)}
                          </span>
                        </div>
                        <div className="price-box-row">
                          <span>{t.organizerFeeLabel}</span>
                          <span>
                            {formatCents(breakdown.organizerNetSubsidyCents, selectedEvent.currency, t.intlLocale)}
                          </span>
                        </div>
                        <div
                          className="price-box-row"
                          style={{
                            borderTop: "1px solid var(--border-light)",
                            marginTop: 6,
                            paddingTop: 10,
                            color: "var(--green-600)",
                            fontWeight: 800
                          }}
                        >
                          <span>{t.platformProfitLabel}</span>
                          <span>{formatCents(0, selectedEvent.currency, t.intlLocale)}</span>
                        </div>
                      </>
                    )}
                  </div>

                  {waitlist && !breakdown && <p role="status">{exchangeWarning}</p>}
                  {waitlist && breakdown && (
                    <label
                      style={{
                        display: "flex",
                        alignItems: "flex-start",
                        gap: 10,
                        fontSize: 13.5,
                        cursor: "pointer"
                      }}
                    >
                      <input
                        type="checkbox"
                        className="ticket-checkbox"
                        checked={autoBuy}
                        onChange={(e) => setConsent(e.target.checked ? offerKey : "")}
                      />
                      <span>{autoConsent.replace("{total}", formatCents(buyerTotal,selectedEvent.currency,t.intlLocale))}</span>
                    </label>
                  )}

                  {changed && <p role="alert">{direct && count > allowance ? work.limit + " " + allowance : work.selectionChanged}</p>}
                  {direct && buyerTotal > 0 && <p className="purchase-rules">{work.holdInfo}</p>}
                  {needsVerification && !onVerificationChange && <p role="alert">{t.verificationUnavailable}</p>}
                  {!closed && needsVerification && onVerificationChange && (
                    <IdentityVerification
                      key={sessionIdentity.id}
                      identity={sessionIdentity}
                      t={t}
                      required={required}
                      onUpdate={onVerificationChange}
                    />
                  )}
                  <div className="row-between" style={{ paddingTop: 6 }}>
                    <button
                      type="button"
                      className="pill-btn white"
                      onClick={() => setStep(2)}
                    >
                      {t.backBtn}
                    </button>
                    <button
                      type="button"
                      className="pill-btn green"
                      disabled={closed || busy || changed || needsVerification || (waitlist && !breakdown) ||
                        (!!sessionIdentity && sessionIdentity.role !== "FAN")}
                      onClick={() => {
                        if (!(Date.now() < deadline)) return;
                        if (sessionIdentity) void handleConfirmOrder();
                        else onSignIn();
                      }}
                    >
                      {!sessionIdentity ? work.signInContinue : direct
                        ? buyerTotal ? work.buyTickets + " · " + formatCents(buyerTotal, selectedEvent.currency, t.intlLocale)
                          : work.getTickets
                        : resale ? work.joinQueue : t.confirmOrderBtn}
                    </button>
                  </div>
                </div>
              )}

              {step === 4 && (
                <div className="stack-md" style={{ textAlign: "center", padding: "12px 0" }}>
                  <div
                    style={{
                      width: 56,
                      height: 56,
                      borderRadius: "50%",
                      background: "var(--green-100)",
                      color: "var(--green-600)",
                      display: "grid",
                      placeItems: "center",
                      margin: "0 auto"
                    }}
                  >
                    <CheckCircleIcon size={30} />
                  </div>
                  <h3 className="display" style={{ fontSize: 22, color: "var(--navy-900)" }}>
                    {t.stepDoneTitle}
                  </h3>
                  <p style={{ fontSize: 14, color: "var(--text-secondary)" }}>{t.stepDoneSub}</p>
                  <div className="row-wrap" style={{ justifyContent: "center", marginTop: 6 }}>
                    {features.wallet && (
                      <button
                        type="button"
                        className="pill-btn navy"
                        onClick={() => {
                          onSelectEventForFlow(null);
                          onGoToTickets();
                        }}
                      >
                        {t.viewMyTicketsBtn}
                      </button>
                    )}
                    <button
                      type="button"
                      className="pill-btn white"
                      onClick={() => onSelectEventForFlow(null)}
                    >
                      {t.featuredEventsTitle}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ========================================================
  // MARKETPLACE DISCOVERY (Matches Screenshot #2!)
  // ========================================================
  const names = new Intl.DisplayNames(t.intlLocale, { type: "region" });
  const regionLabel = (region: string, currency: string) => `${names.of(region)} (${currency})`;
  const regions: Array<{ key: RegionFilter; label: string }> = [
    { key: "ALL", label: t.filterAll },
    { key: "US", label: regionLabel("US", "USD") },
    { key: "EU", label: regionLabel("150", "EUR") },
    { key: "UK", label: regionLabel("GB", "GBP") },
    { key: "TW", label: regionLabel("TW", "TWD") },
    { key: "JP", label: regionLabel("JP", "JPY") }
  ];

  return (
    <div>
      <section className="market-hero">
        <div className="market-hero-inner">
          <h1 className="market-hero-title">{t.marketHeroTitle}</h1>
          <p className="market-hero-sub">{t.marketHeroSub}</p>

          <div className="market-search-bar">
            <div className="market-search-input-wrap">
              <SearchIcon size={18} />
              <input
                ref={search}
                className="market-search-input"
                aria-label={t.searchPlaceholder}
                placeholder={t.searchPlaceholder}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
            <span className="pill-btn navy sm" aria-live="polite" aria-atomic="true" style={{ pointerEvents: "none" }}>
              <span className="visually-hidden">{t.featuredEventsTitle} </span>
              {filteredEvents.length}
            </span>
          </div>

          <div className="region-chips" role="group" aria-label={t.regionFilter}>
            {regions.map((r) => (
              <button
                key={r.key}
                type="button"
                className={`region-chip ${regionFilter === r.key ? "active" : ""}`}
                aria-pressed={regionFilter === r.key}
                onClick={() => setRegionFilter(r.key)}
              >
                {r.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      <section className="page-container">
        {selectedSlug && <p role="status" className="toast-banner err">{t.eventUnavailable}</p>}
        <div className="section-heading">
          <span>{t.featuredEventsTitle}</span>
          <span className="tag-pill green">{t.trust1Title}</span>
        </div>

        <div className="featured-grid">
          {filteredEvents.map((ev) => {
            const lowest = Math.min(...ev.tiers.map((tier) => tier.faceValueCents));
            const scalperEst = Math.round(
              (lowest * ev.policyConfig.estimatedSecondaryMarkupMultiplierBps) / 10000
            );
            return (
              <button
                key={ev.id}
                ref={posterRef}
                id={"poster-" + ev.id}
                type="button"
                className={`event-poster-card ${posterThemeClass(ev.policyConfig.jurisdictionCode)}`}
                onClick={() => openEventSelection(ev)}
              >
                <PosterArt slug={ev.slug}>
                  <span style={{ fontSize: 11, fontWeight: 800, opacity: 0.85 }}>
                    {ev.currency}
                  </span>
                  <div className="poster-country-emblem">
                    {ev.policyConfig.jurisdictionCode}
                  </div>
                  <span style={{ fontSize: 10.5, fontWeight: 700, opacity: 0.85 }}>
                    {ev.policyConfig.gdprErasureEnabled ? "GDPR · SCA" : "VERIFIED"}
                  </span>
                </PosterArt>

                <div className="poster-info-col">
                  <div>
                    <div className="poster-city">{ev.city}</div>
                    <div className="poster-title">{ev.name}</div>
                    <div className="poster-venue">
                      {ev.venueName} ·{" "}
                      <time dateTime={ev.startsAt}>{formatVenueTime(ev.startsAt, t.intlLocale, ev.timeZone, "day")}</time>
                    </div>
                  </div>

                  <div className="poster-footer">
                    <div>
                      <span className="poster-price-main">
                        {formatCents(lowest, ev.currency, t.intlLocale)}
                      </span>
                      <span className="poster-price-scalp">
                        {t.scalperEstLabel} {formatCents(scalperEst, ev.currency, t.intlLocale)}
                      </span>
                    </div>
                    <span className="poster-cta">{t.viewDetailsBtn}</span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}
