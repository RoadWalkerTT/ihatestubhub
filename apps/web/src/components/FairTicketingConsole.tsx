"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SiteContext, SiteFooter } from "./Site";
import { type SiteConfig, verifyFairPassOffline, type FairPassVerificationResult } from "@ihatestubhub/core";
import {
  AccessDenied,
  createApi,
  type Api,
  type DemoPersona,
  type EventRecord,
  type Wallet,
  type HealthStatus,
  type IdentityRecord,
  type OfflineGateBundle,
  type TelemetryResponse
} from "@/lib/api";
import { freeCopy } from "@/lib/freeCopy";
import { marketEvents } from "@/lib/catalog";
import { LOCALES, type LocaleKey } from "@/lib/i18n";
import { AccountView } from "./AccountView";
import { AppShellNav, type AppView } from "./AppShellNav";
import { HomeView } from "./HomeView";
import { CloseIcon } from "./Icons";
import { MarketplaceView } from "./MarketplaceView";
import { TicketsView, type TicketsSubMode } from "./TicketsView";
import { usePayments } from "@/lib/usePayments";
import { useAssignments } from "@/lib/useAssignments";
import { useOfflineQueue } from "@/lib/useOfflineQueue";
import { VenueOpsView } from "./VenueOpsView";

function createSession(identity: IdentityRecord | null, expectedId = identity?.id) {
  const controller = new AbortController();
  return { identity, expectedId, controller, api: createApi(expectedId, controller) };
}

// Only an invalidation marker is shared across tabs. Never save a token or an
// account identifier here. A deliberate sign-out must survive a page reload.
const sessionKey = "fairfirst.session.v1";
function sessionMarker() {
  try {
    return localStorage.getItem(sessionKey);
  } catch {
    return "unavailable";
  }
}

function announceChange() {
  try {
    const revision = Number(sessionMarker()?.split(":")[1] ?? 0) + 1;
    localStorage.setItem(sessionKey, "changed:" + revision);
  } catch {
    // With storage disabled, automatic sandbox login stays off.
  }
}

export function FairTicketingConsole({ config, initialEvent, initialLocale, checkoutReturn }: {
  checkoutReturn: boolean;
  config: SiteConfig;
  initialEvent: string | null;
  initialLocale: LocaleKey;
}) {
  const { features } = config;
  const [locale, setLocale] = useState<LocaleKey>(initialLocale);
  const t = LOCALES[locale];
  const strings = useRef(t);
  useEffect(() => { strings.current = t; }, [t]);

  const [activeView, setActiveView] = useState<AppView>(initialEvent ? "marketplace" : "home");
  const [returning, setReturning] = useState(checkoutReturn);
  const [ticketsSubMode, setTicketsSubMode] = useState<TicketsSubMode>("pass");
  const [preferredPass, setPreferredPass] = useState<string>();
  const [marketSlug, setMarketSlug] = useState(initialEvent);
  const [preferredOpsEventId, setOpsSelectedEventId] = useState<string>("");

  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [identities, setIdentities] = useState<DemoPersona[]>([]);
  const [session, setSession] = useState(() => createSession(null));
  const current = useRef(session);
  const { api, identity: sessionIdentity, controller: { signal } } = session;
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [guestRevision, setGuestRevision] = useState(0);
  const { assignments, refresh: refreshAssignments, clear: clearAssignments, failed: assignmentError } =
    useAssignments(api, signal, !!sessionIdentity && features.venueOps);
  const organizer = sessionIdentity?.role === "ORGANIZER_ADMIN";
  const demo = !!health?.demoSandboxMode || identities.length > 0;
  const active = assignments.filter(a => a.status === "ACTIVE");
  const preview = demo && sessionIdentity?.role === "FAN" && !active.length;
  const venueEvents = organizer || preview ? events : events.filter(e => active.some(a => a.eventId === e.id));
  const opsSelectedEventId = venueEvents.find(e => e.id === preferredOpsEventId)?.id ?? venueEvents[0]?.id ?? "";
  const grants = active.filter(a => a.eventId === opsSelectedEventId);
  const grantScope = organizer ? "admin" : grants.map(a => a.id).sort().join("/");
  const operatorId = sessionIdentity && (organizer || grants.length) ? sessionIdentity.id : null;
  const [loadingEvents, setLoadingEvents] = useState(true);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const catalogRequest = useRef(0);
  const walletRequest = useRef(0);
  const opsRequest = useRef(0);
  const [gateBundleState, setGateBundleState] = useState<OfflineGateBundle | null>(null);
  const gateBundle = operatorId && gateBundleState?.eventId === opsSelectedEventId ? gateBundleState : null;
  const [telemetry, setTelemetry] = useState<TelemetryResponse | null>(null);

  const [scannerToken, setScannerToken] = useState("");
  const [offlineResult, setOfflineResult] = useState<FairPassVerificationResult | null>(null);
  const [onlineReceipt, setOnlineReceipt] = useState<string | null>(null);
  const { offlineQueue: ownQueue, enqueue, reconcile, storageError } = useOfflineQueue(operatorId, opsSelectedEventId, signal);

  // Never submit an old assignment's records under a replacement grant.
  const offlineQueue = ownQueue.filter(scan => organizer ? !scan.assignmentId :
    grants.some(a => a.id === scan.assignmentId && a.gateId === scan.gateId));
  const [notice, setNotice] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(true);

  const identityMap = useMemo(() => {
    const map = new Map<string, DemoPersona>();
    for (const id of identities) map.set(id.id, id);
    return map;
  }, [identities]);

  const replaceSession = useCallback((identity: IdentityRecord | null, expectedId?: string) => {
    const previous = current.current;
    const next = createSession(identity, expectedId);
    current.current = next;
    previous.controller.abort();
    setSession(next);
    walletRequest.current++;
    opsRequest.current++;
    setWallet(null);
    setPreferredPass(undefined);
    setTicketsSubMode("pass");
    setScannerToken("");
    setOfflineResult(null);
    setOnlineReceipt(null);
    setGateBundleState(null);
    setTelemetry(null);
    setNotice(null);
    setBusy(false);
    return next;
  }, []);

  const authenticateWithOtp = useCallback(async (client: Api, email: string, demo = true) => {
    const challenge = await client.requestOtp(email);
    if (!challenge.devPreviewCode) throw new Error(demo ? strings.current.actionFailed : strings.current.otpRequired);
    const verified = await client.verifyOtp(challenge.challengeId, challenge.devPreviewCode);
    return verified.identity;
  }, []);

  // Hide the previous account immediately. Only the in-flight transition can
  // install its result, including when the user switches back to the same ID.
  const changeAccount = useCallback(async (action: (client: Api) => Promise<{
    identity: IdentityRecord | null; message?: string;
  }>, options?: { resetSandbox: true }) => {
    const previousId = current.current.expectedId;
    const pending = replaceSession(null, options?.resetSandbox ? undefined : previousId);
    setBusy(true);
    try {
      const { identity, message } = await action(pending.api);
      if (pending !== current.current) return false;
      replaceSession(identity);
      announceChange();
      if (message) setNotice({ type: "ok", text: message });
      return true;
    } catch (err) {
      if (pending !== current.current) return false;
      // A rejected operation need not have changed the cookie. Restore only
      // the same account, freshly confirmed by the server. If offline, keep
      // the expected ID solely for a guarded sign-out retry, never its data.
      let restored: IdentityRecord | null = null;
      let retryId: string | undefined;
      if (previousId) {
        try {
          const checked = await createApi(previousId, pending.controller).session();
          if (checked.identity?.id === previousId) restored = checked.identity;
        } catch {
          retryId = previousId;
        }
      }
      if (pending !== current.current || pending.controller.signal.aborted) return false;
      replaceSession(restored, retryId);
      setNotice({ type: "err", text: err instanceof Error ? err.message : strings.current.actionFailed });
      return false;
    }
  }, [replaceSession]);

  function switchIdentity(email: string) {
    void changeAccount(async client => {
      const identity = await authenticateWithOtp(client, email);
      return { identity, message: t.msgSwitchedRole + " · " + identity.displayName.split("(")[0]?.trim() };
    });
  }

  const refreshWallet = useCallback(async () => {
    const requestId = ++walletRequest.current;
    const next = await api.getWallet();
    if (!signal.aborted && requestId === walletRequest.current) setWallet(next);
  }, [api, signal]);

  const loadBootstrap = useCallback(async (client: Api) => {
    const request = ++catalogRequest.current;
    const [healthRes, idRes, evRes] = await Promise.all([
      client.getHealth(), client.listIdentities(), client.listEvents()
    ]);
    if (client !== current.current.api || request !== catalogRequest.current) return;
    setHealth(healthRes);
    setIdentities(idRes.identities);
    setEvents(evRes.events);
    setLoadingEvents(false);
    setOpsSelectedEventId((prev) =>
      evRes.events.some((e) => e.id === prev) ? prev : evRes.events[0]?.id ?? ""
    );
    // Only the disposable demo directory supplies this persona.
    return idRes.identities.find(i => i.email === "alice.chen@fans.example");
  }, []);

  // An operator may already be signed in when a new event is published.
  // Refresh once per set of unknown grants, without polling the entire catalog.
  const missingEvents = assignments.filter(a => !events.some(e => e.id === a.eventId))
    .map(a => a.eventId).sort().join(",");
  useEffect(() => {
    if (missingEvents && !loadingEvents) void loadBootstrap(api).catch(() => {
      if (!signal.aborted) setNotice({ type: "err", text: strings.current.loadEventsError });
    });
  }, [missingEvents, api, signal, loadBootstrap, loadingEvents]);

  const resetScanner = useCallback(() => {
    opsRequest.current++;
    setGateBundleState(null);
    setTelemetry(null);
    setScannerToken("");
    setOfflineResult(null);
    setOnlineReceipt(null);
  }, []);
  useEffect(resetScanner, [grantScope, resetScanner]);

  const loadOpsData = useCallback(async (eventId: string) => {
    if (!eventId || signal.aborted) return;
    const requestId = ++opsRequest.current;
    try {
      const [bundle, metrics] = await Promise.all([
        api.getGateBundle(eventId), organizer ? api.getTelemetry(eventId) : null
      ]);
      if (signal.aborted || requestId !== opsRequest.current) return;
      setGateBundleState(bundle);
      setTelemetry(metrics);
    } catch (err) {
      if (signal.aborted || requestId !== opsRequest.current) return;
      if (err instanceof AccessDenied) {
        resetScanner();
        clearAssignments();
      }
      throw err;
    }
  }, [api, signal, organizer, resetScanner, clearAssignments]);

  useEffect(() => {
    let cancelled = false;
    const initial = current.current;
    const marker = sessionMarker();
    void (async () => {
      const [defaultFan, restored] = await Promise.all([
        loadBootstrap(initial.api), initial.api.session()
      ]);
      if (cancelled || initial !== current.current) return;
      if (restored.identity) {
        replaceSession(restored.identity);
        if (checkoutReturn && restored.identity.role === "FAN") setActiveView("tickets");
      } else if (checkoutReturn) {
        setActiveView("account");
        setBusy(false);
      } else if (defaultFan && marker === null) {
        await changeAccount(async client => ({ identity: await authenticateWithOtp(client, defaultFan.email) }));
      } else {
        setBusy(false);
      }
    })().catch((err: Error) => {
      if (!cancelled && initial === current.current) {
        setBusy(false);
        setLoadingEvents(false);
        setNotice({ type: "err", text: err.message });
      }
    });
    return () => { cancelled = true; };
  }, [loadBootstrap, authenticateWithOtp, replaceSession, changeAccount, checkoutReturn]);

  useEffect(() => {
    function invalidate() {
      if (current.current !== session) return;
      setGuestRevision(n => n + 1);
      const guest = replaceSession(null);
      // Another tab can change accounts before the public catalog has loaded.
      if (loadingEvents) void loadBootstrap(guest.api).catch(() => {
        if (current.current === guest) setLoadingEvents(false);
      });
    }
    function otherTab(event: StorageEvent) {
      if (event.key === sessionKey || event.key === null) invalidate();
    }
    if (signal.aborted) return invalidate();
    signal.addEventListener("abort", invalidate);
    window.addEventListener("storage", otherTab);
    return () => {
      signal.removeEventListener("abort", invalidate);
      window.removeEventListener("storage", otherTab);
    };
  }, [session, signal, replaceSession, loadingEvents, loadBootstrap]);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  // Keep refresh and copy-link behavior aligned with the selected event.
  useEffect(() => {
    const url = new URL(window.location.href);
    url.searchParams.delete("checkout");
    if (activeView === "marketplace" && marketSlug) {
      url.searchParams.set("event", marketSlug);
      url.searchParams.set("locale", locale);
    } else {
      url.searchParams.delete("event");
      url.searchParams.delete("locale");
    }
    if (url.href !== window.location.href) window.history.replaceState(null, "", url);
  }, [activeView, marketSlug, locale]);

  // Refresh incoming offers even if a different browser triggered the match.
  useEffect(() => {
    if (!features.wallet || !sessionIdentity) return;
    const refresh = () => {
      if (document.hidden || signal.aborted) return;
      void refreshWallet().catch((err: Error) => {
        if (!signal.aborted) setNotice({ type: "err", text: err.message });
      });
    };
    refresh();
    if (activeView !== "tickets") return;
    const timer = setInterval(refresh, 15000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [sessionIdentity, activeView, ticketsSubMode, refreshWallet, features.wallet, signal]);

  const activeDetailEventId = operatorId && activeView === "ops" ? opsSelectedEventId : "";
  useEffect(() => {
    if (activeDetailEventId) {
      void loadOpsData(activeDetailEventId).catch((err: Error) => {
        if (!signal.aborted) setNotice({ type: "err", text: err.message });
      });
    }
  }, [activeDetailEventId, loadOpsData, signal, grantScope]);

  function changeScannerToken(token: string) {
    if (signal.aborted) return;
    setNotice(null);
    setScannerToken(token);
    setOfflineResult(null);
    setOnlineReceipt(null);
  }

  async function refreshAfterAction() {
    // A refresh failure must never invite a second charge for an action that succeeded.
    try {
      await Promise.all([
        loadBootstrap(api),
        features.wallet && sessionIdentity ? refreshWallet() : null,
        activeDetailEventId ? loadOpsData(activeDetailEventId) : null
      ]);
    } catch {
      if (!signal.aborted) setNotice({ type: "err", text: t.refreshFailed });
    }
  }

  async function runAction(fn: (isCurrent: () => boolean) => Promise<string>): Promise<boolean> {
    // Access may be withdrawn while the server is processing a scan. Do not
    // install an old receipt or start another bundle request after revocation.
    const request = opsRequest.current;
    const isCurrent = () => !signal.aborted && (activeView !== "ops" || request === opsRequest.current);
    setBusy(true);
    setNotice(null);
    try {
      const msg = await fn(isCurrent);
      if (!isCurrent()) return false;
      setNotice({ type: "ok", text: msg });
      await refreshAfterAction();
      return !signal.aborted;
    } catch (err) {
      if (!isCurrent()) return false;
      if (activeView === "ops" && err instanceof AccessDenied) {
        resetScanner();
        clearAssignments();
      }
      setNotice({
        type: "err",
        text: err instanceof Error ? err.message : t.actionFailed
      });
      return false;
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  const handlePassTokenIssued = useCallback((token: string, eventId: string) => {
    if (signal.aborted || !health?.demoSandboxMode) return;
    setScannerToken(token);
    setOpsSelectedEventId(eventId);
    setOfflineResult(null);
    setOnlineReceipt(null);
  }, [health?.demoSandboxMode, signal]);

  // Return links select a view only. A checkout cannot be settled or
  // cancelled by following a link, even after restoring a valid session.
  const hasPaid = events.some(e => e.paidAdmission);
  const paymentScope = organizer && activeView === "account" && (hasPaid || health?.hostedCheckout)
    ? "organizer" : sessionIdentity?.role === "FAN" && features.wallet && hasPaid &&
      (activeView === "tickets" || activeView === "marketplace") ? "fan" : null;
  const payments = usePayments(api, paymentScope, health?.hostedCheckout === true, t, runAction, refreshWallet);

  // Keep past passes available to their owners and gate staff. A shared link
  // can still show the closed state, without advertising an ended event.
  const [catalogTime, setCatalogTime] = useState(Date.now);
  useEffect(() => {
    const upcoming = events.filter(e => (e.freeAdmission || e.paidAdmission) && Date.parse(e.startsAt) > catalogTime);
    if (!upcoming.length) return;
    const next = Math.min(...upcoming.map(e => Date.parse(e.startsAt)));
    const timer = setTimeout(() => setCatalogTime(Date.now()), Math.max(1, Math.min(next - Date.now(), 2147483647)));
    return () => clearTimeout(timer);
  }, [events, catalogTime]);
  const visibleEvents = useMemo(() => marketEvents(events, features).filter(event =>
    !(event.freeAdmission || event.paidAdmission) || Date.parse(event.startsAt) > catalogTime ||
    (activeView === "marketplace" && event.slug === marketSlug)
  ), [events, features, activeView, marketSlug, catalogTime]);
  const myTickets = wallet?.tickets ?? [];
  const activeMyTickets = myTickets.filter((ticket) => ticket.status === "ACTIVE");

  return (
    <SiteContext.Provider value={config}>
      <AppShellNav
        t={t}
        locale={locale}
        activeView={activeView}
        health={health}
        sessionIdentity={sessionIdentity}
        activeTicketsCount={activeMyTickets.length}
        onSelectView={(v) => {
          setReturning(false);
          setPreferredPass(undefined);
          setActiveView(v);
          if (v !== "marketplace") setMarketSlug(null);
        }}
        onChangeLocale={setLocale}
      />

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

      {activeView === "home" && (
        <HomeView
          t={t}
          events={visibleEvents}
          activeTickets={activeMyTickets}
          ticketEvent={events.find(event => event.id === activeMyTickets[0]?.eventId)}
          onGoToGamedayPass={() => {
            setPreferredPass(undefined);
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

      {features.marketplace && activeView === "marketplace" && (
        <MarketplaceView
          key={sessionIdentity?.id ?? "guest"}
          t={t}
          events={visibleEvents}
          selectedSlug={marketSlug}
          loading={loadingEvents}
          sessionIdentity={sessionIdentity}
          busy={busy}
          free={{
            wallet, payments,
            onSignIn: () => setActiveView("account"),
            onRefresh: async () => { await Promise.all([refreshAfterAction(), payments.refresh()]); },
            onTake: event => runAction(async () => {
              const tierId = event.tiers[0]!.id;
              if (event.allocationMode === "DIRECT") {
                await api.claimDirect(event.id, tierId);
                return freeCopy(t).ready;
              }
              await api.enterLottery(event.id, { tierId, requestedQuantity: 1 });
              return freeCopy(t).pending;
            })
          }}
          onSelectEventForFlow={setMarketSlug}
          onJoinWaitlist={(eventId, tierId, quantity, autoBuy) =>
            runAction(async () => {
              const res = await api.joinWaitlist(eventId, {
                tierId,
                requestedQuantity: quantity,
                autoBuy
              });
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
            setPreferredPass(events.find(e => e.slug === marketSlug && (e.freeAdmission || e.paidAdmission))?.id);
            setMarketSlug(null);
            setTicketsSubMode("pass");
            setActiveView("tickets");
          }}
          onGoHome={() => {
            setMarketSlug(null);
            setActiveView("home");
          }}
        />
      )}

      {features.wallet && activeView === "tickets" && (
        <TicketsView
          key={sessionIdentity?.id ?? "guest"}
          t={t}
          subMode={ticketsSubMode}
          onChangeSubMode={setTicketsSubMode}
          events={events}
          myTickets={myTickets}
          preferredEventId={preferredPass}
          allListings={wallet?.listings ?? []}
          incomingTransfers={wallet?.transfers ?? []}
          wallet={wallet}
          payments={paymentScope === "fan" ? payments : null}
          demo={health?.demoSandboxMode === true}
          onClaim={(kind, id) => void runAction(async () => {
            if (kind === "lottery") await api.claimLotteryWin(id);
            else await api.claimWaitlistOffer(id);
            return t.claimSuccess;
          })}
          identityMap={identityMap}
          busy={busy}
          onBrowseMarketplace={() => {
            setMarketSlug(null);
            setActiveView("marketplace");
          }}
          issueFairPass={api.issueFairPass}
          onPassTokenIssued={handlePassTokenIssued}
          onListTicket={async (ticketId, requestedPriceCents) => {
            setBusy(true);
            setNotice(null);
            try {
              const res = await api.listTicketInPool({ ticketId, requestedPriceCents });
              setNotice({
                type: "ok",
                text: res.matchOutcome.mode === "AUTO_BUY_SETTLED"
                  ? t.msgListedMatched
                  : res.matchOutcome.matched ? t.held : t.msgListedOpen
              });
              await refreshAfterAction();
              return { ok: true };
            } catch (err) {
              if (signal.aborted) return { ok: false };
              const msg = err instanceof Error && err.message.startsWith("Anti-scalping violation")
                ? t.aboveCap : err instanceof Error ? err.message : t.actionFailed;
              setNotice({ type: "err", text: msg });
              return { ok: false, error: msg };
            } finally {
              if (!signal.aborted) setBusy(false);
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
              await api.initiateTransfer(ticketId, toEmail);
              return t.msgTransferSent;
            })
          }
          onCancelTransfer={transferId => void runAction(async () => {
            await api.cancelTransfer(transferId);
            return t.transferCancelled;
          })}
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
          key={sessionIdentity?.id ?? `guest-${guestRevision}`}
          api={api}
          events={events}
          assignments={assignments}
          payments={paymentScope === "organizer" ? payments : null}
          onEventsChanged={refreshAfterAction}
          refreshAssignments={refreshAssignments}
          assignmentError={assignmentError}
          onSignIn={identity => {
            if (current.current !== session || signal.aborted || session.expectedId || sessionIdentity) return;
            replaceSession(identity);
            announceChange();
            if (returning && identity.role === "FAN") {
              setActiveView("tickets");
              setReturning(false);
            } else if (marketSlug && identity.role === "FAN") setActiveView("marketplace");
          }}
          t={t}
          health={health}
          identities={identities}
          sessionIdentity={sessionIdentity}
          busy={busy}
          retrySignOut={!sessionIdentity && !busy && !!session.expectedId}
          onSwitchIdentity={switchIdentity}
          onSignOut={() => void changeAccount(async client => {
            await client.logout();
            return { identity: null };
          })}
          onRegisterFan={payload => changeAccount(async client => {
            const res = await client.registerIdentity(payload);
            const identity = await authenticateWithOtp(client, res.identity.email, !!health?.demoSandboxMode || identities.length > 0);
            return { identity, message: t.msgFanRegistered };
          })}
          onGdprErase={() => void changeAccount(async client => {
            const res = await client.gdprEraseMe();
            setIdentities(list => list.filter(persona => persona.id !== res.identityId));
            return { identity: null, message: res.legalBasis };
          })}
          onResetSandbox={() => void changeAccount(async client => {
            await client.resetDemoSandbox();
            const defaultFan = await loadBootstrap(client);
            const identity = defaultFan ? await authenticateWithOtp(client, defaultFan.email) : null;
            return { identity, message: t.msgSandboxReset };
          }, { resetSandbox: true })}
        />
      )}

      {features.venueOps && activeView === "ops" && (
        <VenueOpsView
          key={`${sessionIdentity?.id ?? "guest"}:${grantScope}`}
          t={t}
          events={venueEvents}
          allowedGates={grants.map(a => a.gateId)}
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
          demo={!!sessionIdentity && demo}
          onSwitchRoleEmail={switchIdentity}
          onOfflineVerify={() => {
            setNotice(null);
            setOnlineReceipt(null);
            if (!gateBundle || !scannerToken.trim()) return;
            const scannedSet = new Set([
              ...gateBundle.checkedInTicketIds,
              ...offlineQueue.map((q) => q.ticketId)
            ]);
            const res = verifyFairPassOffline(scannerToken.trim(), {
              eventPublicKeyHex: gateBundle.eventPublicKeyHex,
              expectedEventId: gateBundle.eventId,
              revocationList: gateBundle.revocationList,
              scannedTicketIds: scannedSet,
              nowUnixSec: Math.floor(Date.now() / 1000)
            });
            setOfflineResult(res);
          }}
          onQueueOfflineScan={async (gateId) => {
            if (!operatorId || !offlineResult?.valid || !offlineResult.payload) return;
            const assignment = grants.find(a => a.gateId === gateId);
            if (!organizer && !assignment) return;
            const now = Math.floor(Date.now() / 1000);
            if (!gateBundle || now >= offlineResult.payload.exp) {
              setOfflineResult(null);
              setNotice({ type: "err", text: t.passExpired });
              return;
            }
            setBusy(true);
            const request = opsRequest.current;
            const saved = await enqueue({
              eventId: gateBundle.eventId, token: scannerToken.trim(),
              assignmentId: organizer ? undefined : assignment?.id, gateId, scannedAtUnixSec: now, ticketId: offlineResult.payload.tid
            });
            if (signal.aborted) return;
            setBusy(false);
            if (request !== opsRequest.current) return;
            setOfflineResult(null);
            if (!saved) {
              setNotice({ type: "err", text: t.queueStorageError });
              return;
            }
            setScannerToken("");
            setNotice({ type: "ok", text: `${t.msgOfflineQueued} (${offlineResult.payload.tid})` });
          }}
          onCommitGateCheckIn={(gateId) => {
            if (!operatorId || !opsSelectedEventId || !scannerToken.trim()) return;
            if (!organizer && !grants.some(a => a.gateId === gateId)) return;
            setOnlineReceipt(null);
            setOfflineResult(null);
            void runAction(async isCurrent => {
              const res = await api.gateCheckIn(opsSelectedEventId, scannerToken.trim(), gateId);
              if (!isCurrent()) return "";
              if (!res.admitted || !res.receipt?.signatureHex) throw new Error(t.gateDeniedStamp);
              setScannerToken("");
              setOnlineReceipt(
                `${t.msgGateAdmitted} · ${res.receipt.gateId} · ${t.metaSeat} ${res.seatLabel} · ${res.receipt.signatureHex.slice(0, 16)}…`
              );
              return `${t.msgGateAdmitted} (${res.seatLabel ?? res.ticketId})`;
            });
          }}
          onSyncOfflineQueue={() => {
            if (!operatorId || !opsSelectedEventId || offlineQueue.length === 0) return;
            void runAction(async () => {
              const batch = offlineQueue.slice(0, 200);
              const res = await api.syncOfflineGateBatch(
                opsSelectedEventId,
                batch.map(({ token, gateId, assignmentId, scannedAtUnixSec }) => ({
                  assignmentId,
                  token,
                  gateId,
                  scannedAtUnixSec
                }))
              );
              if (!await reconcile(batch, res.results)) throw new Error(t.queueStorageError);
              if (res.syncedCount !== batch.length) {
                throw new Error(`${t.scanRetained} (${batch.length - res.syncedCount})`);
              }
              return `${t.msgOfflineSynced} (${res.syncedCount})`;
            });
          }}
          onRunExpireOffers={() =>
            void runAction(async () => {
              const r = await api.runExpireOffersJob();
              return `${t.msgWorkersDone} (${t.expired} ${r.expiredCount}, ${t.rematched} ${r.rematchedCount})`;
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
          onNotify={(type, text) => { if (!signal.aborted) setNotice({ type, text }); }}
        />
      )}
      <SiteFooter />
    </SiteContext.Provider>
  );
}
