"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SiteContext, SiteFooter } from "./Site";
import { ActionError } from "./ActionDialog";
import { type SiteConfig, verifyFairPassOffline, type FairPassVerificationResult } from "@ihatestubhub/core";
import {
  api,
  ApiError,
  formatTransferDeadline,
  setSessionToken,
  type CheckoutStatus,
  type EventRecord,
  type Wallet,
  type HealthStatus,
  type IdentityRecord,
  type OfflineGateBundle,
  type TelemetryResponse,
  getSessionToken
} from "@/lib/api";
import { marketDeadline, marketEvents } from "@/lib/catalog";
import { useSaleClock } from "@/lib/useSaleDeadline";
import { LOCALES, type LocaleKey } from "@/lib/i18n";
import { AccountView } from "./AccountView";
import { AppShellNav, type AppView } from "./AppShellNav";
import { HomeView } from "./HomeView";
import { CloseIcon } from "./Icons";
import { MarketplaceView } from "./MarketplaceView";
import { TicketsView, type TicketsSubMode } from "./TicketsView";
import { useOfflineQueue, useOperatorGate } from "@/lib/useOfflineQueue";
import { entryHold, submitGateEntry, validGateBundle } from "@/lib/gate-entry";
import { messagesFor, type OperationsText } from "@/lib/operations-messages";
import { VenueOpsView } from "./VenueOpsView";

export function FairTicketingConsole({ config, initialEvent, initialLocale, initialSelection, lane }: {
  lane?: {
    id: string;
    event: EventRecord;
    gateId: string;
    staff: IdentityRecord;
    messages: OperationsText;
    errorFor: (err: unknown) => string;
  };
  config: SiteConfig;
  initialEvent: string | null;
  initialSelection?: { tierId: string; quantity: number };
  initialLocale: LocaleKey;
}) {
  const { features } = config;
  const staffLane = !!lane;
  const [connected, setConnected] = useState(true);
  useEffect(() => {
    if (!staffLane) return;
    const update = () => setConnected(navigator.onLine);
    update();
    window.addEventListener("offline", update);
    window.addEventListener("online", update);
    return () => {
      window.removeEventListener("offline", update);
      window.removeEventListener("online", update);
    };
  }, [staffLane]);

  const [userLocale, setLocale] = useState<LocaleKey>(initialLocale);
  const locale = lane ? initialLocale : userLocale;
  const t = LOCALES[locale];
  // Hosted returns contain a checkout reference only. Restore the language
  // for this attempt in this tab without changing the provider's return URL.
  useEffect(() => {
    if (staffLane) return;
    const params = new URLSearchParams(window.location.search);
    const id = params.get("checkout");
    if (!id || !/^[a-f0-9-]{36}$/i.test(id)) return;
    try {
      const key = "fairfirst.checkout.locale." + id;
      const saved = sessionStorage.getItem(key);
      sessionStorage.removeItem(key);
      if (!params.has("locale") && saved && Object.hasOwn(LOCALES, saved)) setLocale(saved as LocaleKey);
    } catch {
      // The site language still works in a browser without session storage.
    }
  }, [staffLane]);
  const strings = useRef(t);
  useEffect(() => { strings.current = t; }, [t]);

  const [activeView, setActiveView] = useState<AppView>(lane ? "ops" : initialEvent ? "marketplace" : "home");
  const previousView = useRef(activeView);
  const main = useRef<HTMLElement>(null);
  useEffect(() => {
    if (previousView.current === activeView) return;
    previousView.current = activeView;
    if (!main.current?.contains(document.activeElement)) main.current?.focus();
  }, [activeView]);
  const [ticketsSubMode, setTicketsSubMode] = useState<TicketsSubMode>("pass");
  const [marketSlug, setMarketSlug] = useState(initialEvent);
  const [selection, setSelection] = useState(initialSelection);
  const [returnToMarket, setReturnToMarket] = useState(false);
  const work = useMemo(() => messagesFor(locale), [locale]);
  const [opsSelectedEventId, setOpsSelectedEventId] = useState<string>(lane?.event.id ?? "");

  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [identities, setIdentities] = useState<IdentityRecord[]>([]);
  const [sessionIdentity, setSessionIdentity] = useState<IdentityRecord | null>(lane?.staff ?? null);
  const [events, setEvents] = useState<EventRecord[]>(lane ? [lane.event] : []);
  const [loadingEvents, setLoadingEvents] = useState(true);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const walletRequest = useRef(0);
  const opsRequest = useRef(0);
  const operatorId = sessionIdentity?.id;
  const [gateBundleState, setGateBundleState] = useState<(OfflineGateBundle & { operatorId?: string }) | null>(null);
  const gateBundle = gateBundleState?.eventId === opsSelectedEventId && gateBundleState.operatorId === operatorId
    ? gateBundleState : null;
  const [telemetry, setTelemetry] = useState<TelemetryResponse | null>(null);

  const [scannerToken, setScannerToken] = useState("");
  const [offlineResult, setOfflineResult] = useState<FairPassVerificationResult | null>(null);
  const [onlineReceipt, setOnlineReceipt] = useState<string | null>(null);
  const [entryReview, setEntryReview] = useState<{
    ticketId: string;
    status: "entryUncertain" | "entryMissing" | "blocked";
  } | null>(null);
  const [gateUnavailable, setGateUnavailable] = useState(false);
  const [accessDenied, setAccessDenied] = useState<401 | 403>();
  const checkLaneAccess = useCallback((error: unknown) => {
    if (staffLane && error instanceof ApiError && (error.status === 401 || error.status === 403)) {
      setAccessDenied(error.status);
    }
  }, [staffLane]);
  const scannerOperator = !accessDenied && activeView === "ops" &&
    (sessionIdentity?.role === "ORGANIZER_ADMIN" || (sessionIdentity?.role === "GATE_STAFF" && (lane || health?.demoSandboxMode)))
    ? operatorId : undefined;
  const { gateId: selectedGate, setGateId } = useOperatorGate(scannerOperator, lane?.gateId);
  const queue = useOfflineQueue(scannerOperator, opsSelectedEventId, selectedGate.trim(), lane?.id, checkLaneAccess);
  const { offlineQueue, enqueue, reconcile, storageError, retire, retired, retiring, canRetire } = queue;

  const [notice, setNotice] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [resetting, setResetting] = useState(false);

  const afterSignIn = useRef<AppView>("account");
  function signInForPurchase() {
    afterSignIn.current = "marketplace";
    setReturnToMarket(true);
    setActiveView("account");
    window.scrollTo(0, 0);
  }
  const changeCustomer = useCallback((identity: IdentityRecord | null) => {
    // Private sessions use the company's HttpOnly cookie.
    setSessionToken(null);
    walletRequest.current++;
    opsRequest.current++;
    setWallet(null);
    setTelemetry(null);
    setGateBundleState(null);
    setScannerToken("");
    setEntryReview(null);
    setGateUnavailable(false);
    setOfflineResult(null);
    setOnlineReceipt(null);
    setNotice(null);
    setSessionIdentity(identity);
    setReturnToMarket(false);
    if (identity && afterSignIn.current === "marketplace") {
      setLoadingEvents(true);
      void api.listEvents().then(({ events }) => setEvents(events)).catch(() => {
        setEvents([]);
        setNotice({ type: "err", text: strings.current.refreshFailed });
      }).finally(() => setLoadingEvents(false));
      window.scrollTo(0, 0);
    } else {
      setSelection(undefined);
      setMarketSlug(null);
    }
    setActiveView(identity ? afterSignIn.current : "account");
    afterSignIn.current = "account";
  }, []);

  const authenticateWithOtp = useCallback(async (email: string) => {
    const challenge = await api.requestOtp(email);
    if (!challenge.devPreviewCode) {
      throw new Error(strings.current.otpRequired);
    }
    const verified = await api.verifyOtp(challenge.challengeId, challenge.devPreviewCode);
    setSessionToken(verified.sessionToken);
    walletRequest.current++;
    opsRequest.current++;
    setScannerToken("");
    setOfflineResult(null);
    setOnlineReceipt(null);
    setEntryReview(null);
    setGateUnavailable(false);
    setGateBundleState(null);
    setTelemetry(null);
    setWallet(null);
    setSessionIdentity(verified.identity);
    return verified.identity;
  }, []);

  const refreshWallet = useCallback(async () => {
    const requestId = ++walletRequest.current;
    try {
      const next = await api.getWallet();
      if (requestId === walletRequest.current) setWallet(next);
    } catch (err) {
      if (requestId !== walletRequest.current) return;
      if (err instanceof ApiError && err.status === 401) changeCustomer(null);
      throw err;
    }
  }, [changeCustomer]);

  const loadBootstrap = useCallback(async () => {
    if (staffLane) return [];
    const [healthRes, idRes, evRes] = await Promise.all([
      api.getHealth(), api.listIdentities(), api.listEvents()
    ]);
    setHealth(healthRes);
    setIdentities(idRes.identities);
    setEvents(evRes.events);
    setLoadingEvents(false);
    setOpsSelectedEventId((prev) =>
      evRes.events.some((e) => e.id === prev) ? prev : evRes.events[0]?.id ?? ""
    );
    return idRes.identities;
  }, [staffLane]);

  const loadOpsData = useCallback(async (eventId: string) => {
    if (!eventId) return;
    const requestId = ++opsRequest.current;
    try {
      const [bundle, metrics] = await Promise.all([api.getGateBundle(eventId), staffLane ? null : api.getTelemetry(eventId)]);
      if (requestId !== opsRequest.current) return;
      if (!validGateBundle(bundle, eventId)) throw new Error(strings.current.actionFailed);
      setGateBundleState({ ...bundle, operatorId });
      setGateUnavailable(false);
      setTelemetry(metrics);
      return bundle;
    } catch (error) {
      if (requestId !== opsRequest.current) return;
      if (staffLane) setGateUnavailable(true);
      throw error;
    }
  }, [staffLane, operatorId]);

  // A receipt can arrive just before connectivity drops. Retain confirmed
  // entries in this operator's bundle even if the subsequent refresh fails.
  function rememberAdmissions(ticketIds: string[]) {
    if (!ticketIds.length) return;
    opsRequest.current++;
    setGateBundleState(current => {
      if (!current || current.eventId !== opsSelectedEventId || current.operatorId !== operatorId) return current;
      return { ...current, checkedInTicketIds: [...new Set([...current.checkedInTicketIds, ...ticketIds])] };
    });
  }

  useEffect(() => {
    if (staffLane) return;
    let cancelled = false;
    void (async () => {
      const [idList, session] = await Promise.all([loadBootstrap(), api.session()]);
      if (cancelled) return;
      if (session.identity) {
        setSessionIdentity(session.identity);
      } else {
        const defaultFan = idList.find((i) => i.email === "alice.chen@fans.example");
        if (defaultFan) await authenticateWithOtp(defaultFan.email);
      }
    })().catch((err: Error) => {
      if (!cancelled) {
        setLoadingEvents(false);
        setNotice({ type: "err", text: err.message });
      }
    });
    return () => { cancelled = true; };
  }, [staffLane, loadBootstrap, authenticateWithOtp]);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  // Keep refresh and copy-link behavior aligned with the selected event.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (staffLane) return;
    url.searchParams.delete("tier");
    url.searchParams.delete("quantity");
    if ((activeView === "marketplace" || returnToMarket) && marketSlug) {
      if (url.pathname.startsWith("/events/")) url.pathname = "/events/" + encodeURIComponent(marketSlug);
      else url.searchParams.set("event", marketSlug);
      url.searchParams.set("locale", locale);
    } else {
      if (url.pathname.startsWith("/events/")) url.pathname = "/";
      url.searchParams.delete("event");
      url.searchParams.delete("locale");
    }
    if (url.href !== window.location.href) window.history.replaceState(null, "", url);
  }, [activeView, marketSlug, locale, returnToMarket, staffLane]);

  // A return URL identifies an attempt. Only the API can confirm payment.
  useEffect(() => {
    if (staffLane || !health || !features.wallet) return;
    const url = new URL(window.location.href);
    const id = url.searchParams.get("checkout");
    if (!id || !/^[a-f0-9-]{36}$/i.test(id)) return;
    if (!sessionIdentity) {
      afterSignIn.current = "tickets";
      setActiveView("account");
      return;
    }
    let current = true;
    setActiveView("tickets");
    void api.checkoutStatus(id).then(result => {
      if (!current) return;
      const paid = result.status === "PAID";
      const ready = result.status === "READY";
      const work = messagesFor(locale);
      const pending = result.status === "PENDING" && !result.checkoutUrl;
      const refund = result.status === "REFUND_PENDING" || result.status === "REFUND_REVIEW" || result.status === "REFUNDED"
        ? work[result.status] : undefined;
      setNotice({ type: paid || pending || ready ? "ok" : "err",
        text: paid ? t.claimSuccess : ready ? work.setupReady : pending ? work.paymentPending : refund ?? work.paymentRetry });
      url.searchParams.delete("checkout");
      url.searchParams.delete("cancelled");
      window.history.replaceState(null, "", url);
      return refreshWallet();
    }).catch(err => {
      if (!current) return;
      if (err instanceof ApiError && err.status === 401) changeCustomer(null);
      setNotice({ type: "err", text: t.refreshFailed });
    });
    return () => { current = false; };
  }, [staffLane, health, features.wallet, sessionIdentity, locale, t, refreshWallet, changeCustomer]);

  // Refresh incoming offers even if a different browser triggered the match.
  useEffect(() => {
    if (lane || !features.wallet || !sessionIdentity) return;
    const refresh = () => {
      if (document.hidden) return;
      void refreshWallet().catch((err: Error) => setNotice({ type: "err", text: err.message }));
    };
    refresh();
    if (activeView !== "tickets") return;
    const timer = setInterval(refresh, 15000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [sessionIdentity, activeView, ticketsSubMode, refreshWallet, features.wallet]);

  const venueAccess = lane || health?.demoSandboxMode ||
    sessionIdentity?.role === "ORGANIZER_ADMIN";
  const activeDetailEventId = !retired && !retiring && venueAccess && activeView === "ops" ? opsSelectedEventId : "";
  useEffect(() => {
    if (!activeDetailEventId || !connected || accessDenied) return;
    let current = true;
    void loadOpsData(activeDetailEventId).catch((err: Error) => {
      if (!current) return;
      checkLaneAccess(err);
      if (!staffLane) setNotice({ type: "err", text: err.message });
    });
    return () => { current = false; };
  }, [activeDetailEventId, loadOpsData, connected, staffLane, checkLaneAccess, accessDenied]);

  function changeScannerToken(token: string) {
    if (entryReview?.status === "entryUncertain") return;
    setEntryReview(null);
    setNotice(null);
    setScannerToken(token);
    setOfflineResult(null);
    setOnlineReceipt(null);
  }

  function verifyScan(nowUnixSec: number) {
    if (!gateBundle || !scannerToken.trim()) return null;
    const scannedSet = new Set([
      ...gateBundle.checkedInTicketIds,
      ...offlineQueue.map((q) => q.ticketId)
    ]);
    const result = verifyFairPassOffline(scannerToken.trim(), {
      eventPublicKeyHex: gateBundle.eventPublicKeyHex,
      expectedEventId: gateBundle.eventId,
      revocationList: gateBundle.revocationList,
      scannedTicketIds: scannedSet,
      nowUnixSec
    });
    if (lane && result.valid && result.payload) {
      const ticketId = result.payload.tid;
      try {
        if (entryHold(lane.staff.id, gateBundle.eventId, ticketId).pending()) {
          setEntryReview({ ticketId, status: "entryMissing" });
          return null;
        }
      } catch {
        setNotice({ type: "err", text: t.queueStorageError });
        return null;
      }
    }
    return result;
  }

  async function checkEntry() {
    if (!lane || !connected || busy) return;
    setBusy(true);
    setNotice(null);
    setOfflineResult(null);
    try {
      // A bundle only tells us whether someone admitted the ticket. It
      // cannot replace this scanner's signed receipt or authorize entry.
      const bundle = await loadOpsData(lane.event.id);
      if (!bundle || !entryReview) return;
      const { ticketId } = entryReview;
      const recorded = bundle.checkedInTicketIds.includes(ticketId);
      if (recorded) entryHold(lane.staff.id, bundle.eventId, ticketId).clear();
      setEntryReview({ ticketId, status: recorded ? "blocked" : "entryMissing" });
    } catch (error) {
      checkLaneAccess(error);
    } finally {
      setBusy(false);
    }
  }

  async function refreshAfterAction(refresh = true) {
    // A refresh failure must never invite a second charge for an action that succeeded.
    try {
      await Promise.all([
        loadBootstrap(),
        !lane && features.wallet && refresh && (sessionIdentity || getSessionToken()) ? refreshWallet() : null,
        activeDetailEventId ? loadOpsData(activeDetailEventId) : null
      ]);
    } catch (err) {
      checkLaneAccess(err);
      if (!lane) setNotice({ type: "err", text: t.refreshFailed });
    }
  }

  async function runAction(fn: () => Promise<string | void>, refresh = true, stillActive?: () => boolean): Promise<boolean> {
    setBusy(true);
    setNotice(null);
    try {
      const msg = await fn();
      if (msg === undefined || (stillActive && !stillActive())) return false;
      setNotice({ type: "ok", text: msg });
      await refreshAfterAction(refresh);
      return true;
    } catch (err) {
      if (stillActive && !stillActive()) return false;
      checkLaneAccess(err);
      if (!lane && err instanceof ApiError && err.status === 401) changeCustomer(null);
      setNotice({
        type: "err",
        text: lane ? lane.errorFor(err) : err instanceof Error ? err.message : t.actionFailed
      });
      return false;
    } finally {
      setBusy(false);
    }
  }

  function handleCheckout(result: CheckoutStatus) {
    if (result.status === "PAID") return t.claimSuccess;
    if (result.status === "READY") return work.setupReady;
    if (result.status === "REFUND_PENDING" || result.status === "REFUND_REVIEW" || result.status === "REFUNDED")
      return work[result.status];
    if (result.status === "CANCELLED") return work.CANCELLED;
    if (result.status !== "PENDING") {
      if ("orderId" in result) return work.paymentRetry;
      throw new Error(work.paymentRetry);
    }
    if (!result.checkoutUrl) return work.paymentPending;
    const destination = new URL(result.checkoutUrl);
    if (destination.protocol !== "https:" || destination.username || destination.password) throw new Error(t.actionFailed);
    try {
      sessionStorage.setItem("fairfirst.checkout.locale." + result.checkoutId, locale);
    } catch {
      // A language preference must never interrupt checkout.
    }
    window.location.assign(destination.href);
  }

  async function handleResetSandbox() {
    setResetting(true);
    setNotice(null);
    try {
      await api.resetDemoSandbox();
      setSessionToken(null);
      walletRequest.current++;
      setSessionIdentity(null);
      setScannerToken("");
      setOfflineResult(null);
      setOnlineReceipt(null);
      setWallet(null);
      setMarketSlug(null);
      const freshIds = await loadBootstrap();
      const defaultFan = freshIds.find((i) => i.email === "alice.chen@fans.example") ?? freshIds[0];
      if (defaultFan) await authenticateWithOtp(defaultFan.email);
      setNotice({ type: "ok", text: t.msgSandboxReset });
    } catch (err) {
      setNotice({
        type: "err",
        text: err instanceof Error ? err.message : t.actionFailed
      });
    } finally {
      setResetting(false);
    }
  }

  const handlePassTokenIssued = useCallback((token: string, eventId: string) => {
    if (!health?.demoSandboxMode) return;
    setScannerToken(token);
    setOpsSelectedEventId(eventId);
    setOfflineResult(null);
    setOnlineReceipt(null);
  }, [health?.demoSandboxMode]);

  const deadlines = useMemo(() => events.map(marketDeadline), [events]);
  const catalogTime = useSaleClock(deadlines);
  const visibleEvents = useMemo(() => marketEvents(events, features, catalogTime, marketSlug),
    [events, features, catalogTime, marketSlug]);
  const myTickets = wallet?.tickets ?? [];
  const activeMyTickets = myTickets.filter((ticket) => ticket.status === "ACTIVE");
  const ownedByEvent = new Map<string, number>();
  for (const ticket of myTickets) {
    if (["RESERVED", "ACTIVE", "LISTED_IN_POOL", "MATCHING_LOCKED", "TRANSFER_PENDING"].includes(ticket.status))
      ownedByEvent.set(ticket.eventId, (ownedByEvent.get(ticket.eventId) ?? 0) + 1);
  }

  useEffect(() => {
    if (!retired && !retiring) return;
    opsRequest.current++;
    setGateBundleState(null);
    setScannerToken("");
    setOfflineResult(null);
    setOnlineReceipt(null);
  }, [retiring, retired]);

  if (lane && retired) return <p role="status" className="work-success">{lane.messages.scannerRetired}</p>;

  // A revoked assignment or expired login must stop the camera and all entry
  // actions. Keep pending scans in the original browser profile for recovery.
  if (lane && accessDenied) {
    return (
      <div className="work-error" role="alert">
        <strong>{accessDenied === 401 ? lane.messages.sessionExpired : lane.messages.noAccess}</strong>
        {offlineQueue.length > 0 && <p>{lane.messages.queued.replace("{count}", String(offlineQueue.length))}</p>}
      </div>
    );
  }

  return (
    <SiteContext.Provider value={config}>
      {!lane && <a href="#fan-content" className="skip-link">{t.skipToContent}</a>}
      {!lane && <AppShellNav
        t={t}
        locale={locale}
        activeView={activeView}
        health={health}
        sessionIdentity={sessionIdentity}
        activeTicketsCount={activeMyTickets.length}
        onSelectView={(v) => {
          if (v === "account" && marketSlug && !sessionIdentity) return signInForPurchase();
          afterSignIn.current = "account";
          setReturnToMarket(false);
          setSelection(undefined);
          setActiveView(v);
          if (v !== "marketplace") setMarketSlug(null);
        }}
        onChangeLocale={setLocale}
      />}

      <main id="fan-content" ref={main} tabIndex={-1}>
      <ActionError.Provider value={notice?.type === "err" ? notice : null}>
      {notice && (
        <div className="toast-container">
          <div className={`toast-banner ${notice.type}`} role="status">
            <span>{notice.text}</span>
            <button
              type="button"
              style={{ background: "transparent", border: "none", color: "inherit", cursor: "pointer" }}
              aria-label={t.closeBtn}
              onClick={() => setNotice(null)}
            >
              <CloseIcon size={16} />
            </button>
          </div>
        </div>
      )}

      {health && !health.demoSandboxMode && !sessionIdentity && ((activeView === "marketplace" && !marketSlug) || activeView === "tickets") && (
        <div className="page-container">
          <button type="button" className="pill-btn navy" onClick={() => {
            afterSignIn.current = activeView;
            setActiveView("account");
          }}>{messagesFor(locale).signIn}</button>
        </div>
      )}

      {activeView === "home" && (
        <HomeView
          directSale={work.directSale}
          t={t}
          events={visibleEvents}
          activeTickets={activeMyTickets}
          ticketEvent={events.find(event => event.id === activeMyTickets[0]?.eventId)}
          onGoToGamedayPass={() => {
            setTicketsSubMode("pass");
            setActiveView("tickets");
          }}
          onGoToMarketplace={(slug) => {
            setMarketSlug(slug ?? null);
            setActiveView("marketplace");
          }}
          onGoToOps={() => setActiveView("ops")}
        />
      )}

      {features.marketplace && (activeView === "marketplace" || returnToMarket) && (
        <div hidden={returnToMarket}>
        <MarketplaceView
          t={t}
          work={work}
          ownedByEvent={ownedByEvent}
          initialSelection={selection}
          onSignIn={signInForPurchase}
          onPurchase={(event, tierId, quantity, amountCents, requestId) => runAction(async () => {
            try {
              const result = await api.purchase(event.id, {
                tierId, quantity, amountCents, requestId, currency: event.currency
              });
              setSelection(undefined);
              setMarketSlug(null);
              setTicketsSubMode("pass");
              setActiveView("tickets");
              window.scrollTo(0, 0);
              return handleCheckout(result);
            } catch (error) {
              await refreshAfterAction();
              throw error;
            }
          })}
          events={visibleEvents}
          selectedSlug={marketSlug}
          exchangeWarning={messagesFor(locale).exchangeUnavailable}
          autoConsent={health?.paymentProvider === "stripe" ? messagesFor(locale).autoConsent : t.autoBuyCheckboxLabel}
          loading={loadingEvents}
          sessionIdentity={sessionIdentity}
          busy={busy}
          onVerificationChange={health?.hostedVerification ? setSessionIdentity : undefined}
          onSelectEventForFlow={slug => { setSelection(undefined); setMarketSlug(slug); }}
          onJoinWaitlist={(eventId, tierId, quantity, autoBuy, total) =>
            runAction(async () => {
              const res = await api.joinWaitlist(eventId, {
                tierId,
                requestedQuantity: quantity,
                autoBuy,
                autoBuyMaxCents: autoBuy ? total : undefined
              });
              if ("checkoutId" in res) return handleCheckout(res);
              return res.matchOutcome.matched
                ? res.matchOutcome.mode === "MANUAL_OFFER_LOCKED" ? t.held : t.msgWaitlistMatched
                : `${t.msgWaitlistJoined} (#${res.waitlistEntry.fifoPosition})`;
            })
          }
          onEnterLottery={(eventId, tierId, quantity) =>
            runAction(async () => {
              await api.enterLottery(eventId, { tierId, requestedQuantity: quantity });
              return t.msgLotteryEntered;
            })
          }
          onGoToTickets={() => {
            setMarketSlug(null);
            setTicketsSubMode("pass");
            setActiveView("tickets");
          }}
          onGoHome={() => {
            setMarketSlug(null);
            setActiveView("home");
          }}
        />
        </div>
      )}

      {features.wallet && activeView === "tickets" && (
        <TicketsView
          locale={locale}
          t={t}
          subMode={ticketsSubMode}
          exchangeText={messagesFor(locale)}
          onCancelPurchase={id => void runAction(async () => handleCheckout(await api.cancelPurchase(id)))}
          onCheckPayment={id => void runAction(async () => handleCheckout(await api.checkoutStatus(id)))}
          onCancelAuto={id => void runAction(async () => {
            await api.cancelWaitlist(id);
            return messagesFor(locale).autoCancelled;
          })}
          onChangeSubMode={setTicketsSubMode}
          events={events}
          myTickets={myTickets}
          allListings={wallet?.listings ?? []}
          incomingTransfers={wallet?.transfers ?? []}
          wallet={wallet}
          demo={health?.demoSandboxMode === true}
          onClaim={(kind, id) => void runAction(async () => {
            const result = kind === "lottery" ? await api.claimLotteryWin(id) : await api.claimWaitlistOffer(id);
            if ("checkoutId" in result) return handleCheckout(result);
            return t.claimSuccess;
          })}
          busy={busy}
          onBrowseMarketplace={() => {
            setMarketSlug(null);
            setActiveView("marketplace");
          }}
          onPassTokenIssued={handlePassTokenIssued}
          onListTicket={async (ticketId, requestedPriceCents) => {
            setBusy(true);
            setNotice(null);
            try {
              const res = await api.listTicketInPool({ ticketId, requestedPriceCents });
              setNotice({
                type: "ok",
                text: res.matchOutcome.mode === "PAYMENT_PENDING"
                  ? messagesFor(locale).paymentPending
                  : res.matchOutcome.mode === "AUTO_BUY_SETTLED" ? t.msgListedMatched
                  : res.matchOutcome.matched ? t.held : t.msgListedOpen
              });
              await refreshAfterAction();
              return { ok: true };
            } catch (err) {
              const msg = err instanceof Error && err.message.startsWith("Anti-scalping violation")
                ? t.aboveCap : err instanceof Error ? err.message : t.actionFailed;
              setNotice({ type: "err", text: msg });
              return { ok: false, error: msg };
            } finally {
              setBusy(false);
            }
          }}
          onWithdrawListing={(listingId) =>
            void runAction(async () => {
              await api.withdrawListing(listingId);
              return t.msgListingWithdrawn;
            })
          }
          onInitiateTransfer={(ticketId, toEmail) =>
            runAction(async () => {
              const { transfer } = await api.initiateTransfer(ticketId, toEmail);
              const eventId = myTickets.find((ticket) => ticket.id === ticketId)?.eventId;
              const timeZone = events.find((event) => event.id === eventId)?.timeZone;
              return `${t.msgTransferSent} · ${t.expires} ${formatTransferDeadline(transfer.expiresAt, t.intlLocale, timeZone)}`;
            })
          }
          onAcceptTransfer={(transferId) =>
            void runAction(async () => {
              await api.acceptTransfer(transferId);
              return t.msgTransferClaimed;
            })
          }
        />
      )}

      {activeView === "account" && (
        <AccountView
          locale={locale}
          t={t}
          health={health}
          identities={identities}
          sessionIdentity={sessionIdentity}
          busy={busy}
          resetting={resetting}
          onSessionChange={changeCustomer}
          onLogout={() => void runAction(async () => {
            await api.logout();
            changeCustomer(null);
          }, false)}
          onSwitchIdentity={(email) =>
            void runAction(async () => {
              const ident = await authenticateWithOtp(email);
              return `${t.msgSwitchedRole}: ${ident.displayName.split("(")[0]?.trim()}`;
            })
          }
          onRegisterFan={(payload) =>
            runAction(async () => {
              const res = await api.registerIdentity(payload);
              await authenticateWithOtp(res.identity.email);
              return `${t.msgFanRegistered}: ${res.identity.displayName}`;
            })
          }
          onGdprErase={() => {
            if (!window.confirm(t.gdprEraseConfirm)) return;
            void runAction(async () => {
              await api.gdprEraseMe();
              changeCustomer(null);
              return t.gdprEraseComplete;
            }, false);
          }}
          onResetSandbox={() => void handleResetSandbox()}
        />
      )}

      {!lane && activeView === "ops" && !health?.demoSandboxMode && sessionIdentity?.role !== "ORGANIZER_ADMIN" && (
        <div className="page-container"><a href="/staff" className="pill-btn navy">{t.opsTabScanner}</a></div>
      )}
      {!retiring && (lane || (features.venueOps && venueAccess)) && activeView === "ops" && (
        <VenueOpsView
          assignedGate={lane?.gateId}
          gateId={selectedGate}
          onGateChange={setGateId}
          queueLoading={queue.loading}
          legacyQueue={queue.legacy}
          onRecoverQueue={() => void runAction(queue.recover, false, queue.current)}
          laneMessages={lane?.messages}
          connected={connected}
          entryReview={entryReview?.status}
          gateUnavailable={gateUnavailable}
          onCheckEntry={() => void checkEntry()}
          t={t}
          events={events}
          selectedEventId={opsSelectedEventId}
          onSelectEventId={(eventId) => {
            changeScannerToken("");
            setOpsSelectedEventId(eventId);
          }}
          sessionIdentity={sessionIdentity}
          gateBundle={gateBundle}
          telemetry={telemetry?.eventId === opsSelectedEventId ? telemetry : null}
          scannerToken={scannerToken}
          onChangeScannerToken={changeScannerToken}
          offlineResult={offlineResult}
          onlineReceipt={onlineReceipt}
          offlineQueue={offlineQueue}
          storageError={storageError}
          busy={busy}
          demo={health?.demoSandboxMode === true}
          onSwitchRoleEmail={(email) =>
            void runAction(async () => {
              const ident = await authenticateWithOtp(email);
              return `${t.msgSwitchedRole}: ${ident.displayName.split("(")[0]?.trim()}`;
            })
          }
          onOfflineVerify={() => {
            setNotice(null);
            setOnlineReceipt(null);
            setOfflineResult(verifyScan(Math.floor(Date.now() / 1000)));
          }}
          onQueueOfflineScan={async (gateId) => {
            if (!queue.current() || !offlineResult?.valid || !offlineResult.payload || busy) return;
            const now = Math.floor(Date.now() / 1000);
            if (!gateBundle || now >= offlineResult.payload.exp) {
              setOfflineResult(null);
              setNotice({ type: "err", text: t.passExpired });
              return;
            }
            // A fresh bundle or another tab may have invalidated the pass since verification.
            const current = verifyScan(now);
            if (!current?.valid) {
              setOfflineResult(current);
              return;
            }
            setBusy(true);
            const saved = await enqueue({
              eventId: gateBundle.eventId, token: scannerToken.trim(),
              gateId, scannedAtUnixSec: now, ticketId: offlineResult.payload.tid
            });
            setBusy(false);
            if (!queue.current()) return;
            setOfflineResult(null);
            if (!saved) {
              setNotice({ type: "err", text: t.queueStorageError });
              return;
            }
            setScannerToken("");
            setNotice({ type: "ok", text: `${t.msgOfflineQueued} (${offlineResult.payload.tid})` });
          }}
          onCommitGateCheckIn={(gateId) => {
            if (!queue.current() || !scannerOperator || !opsSelectedEventId || !scannerToken.trim() || entryReview?.status === "entryUncertain") return;
            if (lane && (!gateBundle || gateUnavailable)) return;
            setOnlineReceipt(null);
            setOfflineResult(null);
            // A reconnect cannot make a provisional entry safe to admit again.
            // Compare signed ticket IDs across rotating QRs. The server still
            // decides all online scans unrelated to this device's queue.
            const token = scannerToken.trim();
            const pass = gateBundle && verifyFairPassOffline(token, {
              eventPublicKeyHex: gateBundle.eventPublicKeyHex,
              expectedEventId: gateBundle.eventId,
              scannedTicketIds: new Set(offlineQueue.map(scan => scan.ticketId))
            });
            if (offlineQueue.length && !pass?.valid) {
              setNotice(pass ? null : { type: "err", text: work.gateUnavailable });
              setOfflineResult(pass);
              return;
            }
            setEntryReview(null);
            void runAction(async () => {
              const res = await submitGateEntry({
                eventId: opsSelectedEventId, gateId, token,
                scanner: { expectedOperatorId: scannerOperator, assignmentId: lane?.id },
                assigned: lane && pass ? { operatorId: lane.staff.id, pass } : undefined
              });
              if (!queue.current()) return;
              if (res.status === "storageError") {
                setNotice({ type: "err", text: t.queueStorageError });
                return;
              }
              if (res.status === "uncertain") {
                setScannerToken("");
                setEntryReview({ ticketId: res.ticketId, status: "entryUncertain" });
                return;
              }
              rememberAdmissions([res.ticketId]);
              if (res.status === "duplicate") throw res.error;
              setScannerToken("");
              setOnlineReceipt(
                `${t.msgGateAdmitted} · ${res.receipt.gateId} · ${t.metaSeat} ${res.seatLabel} · ${res.receipt.signatureHex.slice(0, 16)}…`
              );
              return `${t.msgGateAdmitted} (${res.seatLabel ?? res.ticketId})`;
            }, true, queue.current);
          }}
          onSyncOfflineQueue={() => {
            if (!queue.current() || !scannerOperator || !opsSelectedEventId || !offlineQueue.length) return;
            void runAction(async () => {
              const res = await api.syncOfflineGateBatch(
                opsSelectedEventId,
                offlineQueue.map(({ scanId, token, gateId, scannedAtUnixSec }) => ({
                  scanId,
                  token,
                  gateId,
                  scannedAtUnixSec
                })),
                { expectedOperatorId: scannerOperator, assignmentId: lane?.id }
              );
              if (!queue.current()) return;
              const reconciled = await reconcile(offlineQueue, res.results);
              if (!queue.current()) return;
              if (!reconciled) {
                setNotice({ type: "err", text: t.queueStorageError });
                return;
              }
              // A mixed batch keeps conflicts for review. Both a successful
              // row and a cross-gate duplicate confirm a recorded admission.
              rememberAdmissions(res.results.flatMap((result, index) =>
                (result.status === "SYNCED" || result.status === "CONFLICT_DUPLICATE") &&
                  result.ticketId && result.ticketId === offlineQueue[index]?.ticketId
                  ? [result.ticketId] : []
              ));
              if (res.syncedCount !== offlineQueue.length) {
                setNotice({ type: "err", text: `${t.scanRetained} (${offlineQueue.length - res.syncedCount})` });
                return;
              }
              return `${t.msgOfflineSynced} (${res.syncedCount})`;
            }, true, queue.current);
          }}
          onRunExpireOffers={() =>
            void runAction(async () => {
              const r = await api.runExpireOffersJob();
              return `${t.msgWorkersDone} (${t.expired} ${r.expiredCount}, ${t.rematched} ${r.rematchedCount}, ` +
                `${t.expiredTransfers} ${r.expiredTransferCount}, ${t.restoredTickets} ${r.restoredTicketCount})`;
            })
          }
          onRunReleaseSettlements={() =>
            void runAction(async () => {
              const r = await api.runReleaseSettlementsJob();
              return `${t.msgWorkersDone} (${t.release} ${r.releasedCount})`;
            })
          }
          onDrawLottery={(eventId, beacon) =>
            void runAction(async () => {
              await api.drawLottery(eventId, beacon);
              return t.msgLotteryDrawn;
            })
          }
        />
      )}
      {lane && (
        <div className="work-card">
          <p>{lane.messages.retireHint}</p>
          <button
            disabled={!connected || busy || !canRetire || entryReview?.status === "entryUncertain"}
            onClick={() => {
              if (window.confirm(lane.messages.retireConfirm)) void runAction(retire, false);
            }}
          >
            {lane.messages.retireScanner}
          </button>
        </div>
      )}
      </ActionError.Provider>
      </main>
      {!lane && <SiteFooter />}
    </SiteContext.Provider>
  );
}
