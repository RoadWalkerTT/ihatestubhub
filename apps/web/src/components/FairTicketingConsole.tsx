"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { verifyFairPassOffline, type FairPassVerificationResult } from "@ihatestubhub/core";
import {
  api,
  setSessionToken,
  type EventRecord,
  type ExchangeListingRecord,
  type HealthStatus,
  type IdentityRecord,
  type OfflineGateBundle,
  type TelemetryResponse,
  type TicketRecord,
  type TransferRecord,
  type WaitlistEntryRecord
} from "@/lib/api";
import { LOCALES, type LocaleKey } from "@/lib/i18n";
import { AccountView } from "./AccountView";
import { AppShellNav, type AppView } from "./AppShellNav";
import { HomeView } from "./HomeView";
import { CloseIcon } from "./Icons";
import { MarketplaceView } from "./MarketplaceView";
import { TicketsView, type TicketsSubMode } from "./TicketsView";
import { VenueOpsView, type QueuedOfflineScan } from "./VenueOpsView";

export function FairTicketingConsole() {
  const [locale, setLocale] = useState<LocaleKey>("en");
  const t = LOCALES[locale];

  const [activeView, setActiveView] = useState<AppView>("home");
  const [ticketsSubMode, setTicketsSubMode] = useState<TicketsSubMode>("pass");
  const [marketSelectedEventId, setMarketSelectedEventId] = useState<string | null>(null);
  const [opsSelectedEventId, setOpsSelectedEventId] = useState<string>("");

  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [identities, setIdentities] = useState<IdentityRecord[]>([]);
  const [sessionIdentity, setSessionIdentity] = useState<IdentityRecord | null>(null);
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [allTickets, setAllTickets] = useState<TicketRecord[]>([]);
  const [allListings, setAllListings] = useState<ExchangeListingRecord[]>([]);
  const [allTransfers, setAllTransfers] = useState<TransferRecord[]>([]);
  const [selectedEventWaitlist, setSelectedEventWaitlist] = useState<WaitlistEntryRecord[]>([]);

  const [gateBundle, setGateBundle] = useState<OfflineGateBundle | null>(null);
  const [telemetry, setTelemetry] = useState<TelemetryResponse | null>(null);

  const [scannerToken, setScannerToken] = useState("");
  const [offlineResult, setOfflineResult] = useState<FairPassVerificationResult | null>(null);
  const [onlineReceipt, setOnlineReceipt] = useState<string | null>(null);
  const [offlineQueue, setOfflineQueue] = useState<QueuedOfflineScan[]>([]);

  const [notice, setNotice] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [resetting, setResetting] = useState(false);

  const identityMap = useMemo(() => {
    const map = new Map<string, IdentityRecord>();
    for (const id of identities) map.set(id.id, id);
    return map;
  }, [identities]);

  const authenticateWithOtp = useCallback(async (email: string) => {
    const challenge = await api.requestOtp(email);
    if (!challenge.devPreviewCode) {
      throw new Error("Production mode requires entering the OTP sent to your inbox/SMS.");
    }
    const verified = await api.verifyOtp(challenge.challengeId, challenge.devPreviewCode);
    setSessionToken(verified.sessionToken);
    setSessionIdentity(verified.identity);
    return verified.identity;
  }, []);

  const loadBootstrap = useCallback(async () => {
    try {
      const [healthRes, idRes, evRes, tktRes] = await Promise.all([
        api.getHealth(),
        api.listIdentities(),
        api.listEvents(),
        api.listTickets()
      ]);
      setHealth(healthRes);
      setIdentities(idRes.identities);
      setEvents(evRes.events);
      setAllTickets(tktRes.tickets);

      const firstEventId = evRes.events[0]?.id ?? "";
      setOpsSelectedEventId((prev) =>
        prev && evRes.events.some((e) => e.id === prev) ? prev : firstEventId
      );

      // Load listings & transfers across all events so Manage Your Tickets shows full wallet state
      const perEventStates = await Promise.all(
        evRes.events.map(async (ev) => {
          const [ex, xfr] = await Promise.all([
            api.getExchangeState(ev.id),
            api.listTransfers(ev.id)
          ]);
          return { eventId: ev.id, listings: ex.listings, waitlist: ex.waitlist, transfers: xfr.transfers };
        })
      );
      setAllListings(perEventStates.flatMap((s) => s.listings));
      setAllTransfers(perEventStates.flatMap((s) => s.transfers));

      return { identities: idRes.identities, events: evRes.events };
    } catch (err) {
      setHealth(null);
      setNotice({
        type: "err",
        text: err instanceof Error ? err.message : "Backend API unreachable"
      });
      return { identities: [], events: [] };
    }
  }, []);

  const loadOpsData = useCallback(async (eventId: string) => {
    if (!eventId) return;
    try {
      const [bundleRes, telRes, exRes] = await Promise.all([
        api.getGateBundle(eventId),
        api.getTelemetry(eventId),
        api.getExchangeState(eventId)
      ]);
      setGateBundle(bundleRes);
      setTelemetry(telRes);
      setSelectedEventWaitlist(exRes.waitlist);
    } catch {
      // Ignore transient ops refresh error
    }
  }, []);

  useEffect(() => {
    void (async () => {
      const { identities: idList } = await loadBootstrap();
      const defaultFan = idList.find((i) => i.email === "alice.chen@fans.example") ?? idList[0];
      if (defaultFan) {
        try {
          await authenticateWithOtp(defaultFan.email);
        } catch {
          // Stay unauthenticated if production OTP is enforced
        }
      }
    })();
  }, [loadBootstrap, authenticateWithOtp]);

  const activeDetailEventId = marketSelectedEventId || opsSelectedEventId;
  useEffect(() => {
    if (activeDetailEventId) {
      void loadOpsData(activeDetailEventId);
    }
  }, [activeDetailEventId, loadOpsData]);

  async function runAction(fn: () => Promise<string>): Promise<boolean> {
    setBusy(true);
    setNotice(null);
    try {
      const msg = await fn();
      setNotice({ type: "ok", text: msg });
      await loadBootstrap();
      if (activeDetailEventId) await loadOpsData(activeDetailEventId);
      return true;
    } catch (err) {
      setNotice({
        type: "err",
        text: err instanceof Error ? err.message : "Action failed"
      });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function handleResetSandbox() {
    setResetting(true);
    setNotice(null);
    try {
      await api.resetDemoSandbox();
      setSessionToken(null);
      setSessionIdentity(null);
      setScannerToken("");
      setOfflineResult(null);
      setOnlineReceipt(null);
      setOfflineQueue([]);
      setMarketSelectedEventId(null);
      const { identities: freshIds, events: freshEvents } = await loadBootstrap();
      const defaultFan = freshIds.find((i) => i.email === "alice.chen@fans.example") ?? freshIds[0];
      if (defaultFan) await authenticateWithOtp(defaultFan.email);
      if (freshEvents[0]?.id) {
        setOpsSelectedEventId(freshEvents[0].id);
        await loadOpsData(freshEvents[0].id);
      }
      setNotice({ type: "ok", text: t.msgSandboxReset });
    } catch (err) {
      setNotice({
        type: "err",
        text: err instanceof Error ? err.message : "Reset failed"
      });
    } finally {
      setResetting(false);
    }
  }

  const handlePassTokenIssued = useCallback((token: string, eventId: string) => {
    setScannerToken(token);
    setOpsSelectedEventId(eventId);
    setOfflineResult(null);
    setOnlineReceipt(null);
  }, []);

  const myTickets = useMemo(() => {
    if (!sessionIdentity) return [];
    return allTickets.filter((ticket) => ticket.ownerIdentityId === sessionIdentity.id);
  }, [allTickets, sessionIdentity]);

  const activeMyTickets = useMemo(
    () => myTickets.filter((ticket) => ticket.status === "ACTIVE"),
    [myTickets]
  );

  const incomingTransfers = useMemo(() => {
    if (!sessionIdentity) return [];
    const email = sessionIdentity.email.toLowerCase();
    return allTransfers.filter((x) => x.status === "PENDING" && x.toEmail.toLowerCase() === email);
  }, [allTransfers, sessionIdentity]);

  return (
    <div>
      <AppShellNav
        t={t}
        locale={locale}
        activeView={activeView}
        health={health}
        sessionIdentity={sessionIdentity}
        activeTicketsCount={activeMyTickets.length}
        onSelectView={(v) => {
          setActiveView(v);
          if (v !== "marketplace") setMarketSelectedEventId(null);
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
          events={events}
          activeTickets={activeMyTickets}
          onGoToGamedayPass={() => {
            setTicketsSubMode("pass");
            setActiveView("tickets");
          }}
          onGoToMarketplace={(eventId) => {
            setMarketSelectedEventId(eventId ?? null);
            setActiveView("marketplace");
          }}
          onGoToOps={() => setActiveView("ops")}
        />
      )}

      {activeView === "marketplace" && (
        <MarketplaceView
          t={t}
          events={events}
          selectedEventId={marketSelectedEventId}
          sessionIdentity={sessionIdentity}
          waitlist={selectedEventWaitlist}
          busy={busy}
          onSelectEventForFlow={setMarketSelectedEventId}
          onJoinWaitlist={(eventId, tierId, quantity, autoBuy) =>
            runAction(async () => {
              const res = await api.joinWaitlist(eventId, {
                tierId,
                requestedQuantity: quantity,
                autoBuy
              });
              return res.matchOutcome.matched
                ? `${t.msgWaitlistMatched} (${String(res.matchOutcome.mode)})`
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
            setTicketsSubMode("pass");
            setActiveView("tickets");
          }}
          onGoHome={() => {
            setMarketSelectedEventId(null);
            setActiveView("home");
          }}
        />
      )}

      {activeView === "tickets" && (
        <TicketsView
          t={t}
          subMode={ticketsSubMode}
          onChangeSubMode={setTicketsSubMode}
          events={events}
          myTickets={myTickets}
          allListings={allListings}
          incomingTransfers={incomingTransfers}
          identityMap={identityMap}
          busy={busy}
          onBrowseMarketplace={() => {
            setMarketSelectedEventId(null);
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
                text: res.matchOutcome.matched
                  ? `${t.msgListedMatched} (${String(res.matchOutcome.settlementRoute)})`
                  : t.msgListedOpen
              });
              await loadBootstrap();
              if (activeDetailEventId) await loadOpsData(activeDetailEventId);
              return { ok: true };
            } catch (err) {
              const msg = err instanceof Error ? err.message : "Listing rejected";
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
              await api.initiateTransfer(ticketId, toEmail);
              return `${t.msgTransferSent} (${toEmail})`;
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
          t={t}
          health={health}
          identities={identities}
          sessionIdentity={sessionIdentity}
          busy={busy}
          resetting={resetting}
          onSwitchIdentity={(email) =>
            void runAction(async () => {
              const ident = await authenticateWithOtp(email);
              return `${t.msgSwitchedRole}: ${ident.displayName.split("(")[0]?.trim()} [${ident.role}]`;
            })
          }
          onRegisterFan={(payload) =>
            runAction(async () => {
              const res = await api.registerIdentity({ ...payload, passkeyRegistered: true });
              await authenticateWithOtp(res.identity.email);
              return `${t.msgFanRegistered}: ${res.identity.displayName}`;
            })
          }
          onGdprErase={() =>
            void runAction(async () => {
              const res = await api.gdprEraseMe();
              setSessionToken(null);
              setSessionIdentity(null);
              return res.legalBasis;
            })
          }
          onResetSandbox={() => void handleResetSandbox()}
        />
      )}

      {activeView === "ops" && (
        <VenueOpsView
          t={t}
          events={events}
          selectedEventId={opsSelectedEventId}
          onSelectEventId={setOpsSelectedEventId}
          sessionIdentity={sessionIdentity}
          gateBundle={gateBundle}
          telemetry={telemetry}
          scannerToken={scannerToken}
          onChangeScannerToken={setScannerToken}
          offlineResult={offlineResult}
          onlineReceipt={onlineReceipt}
          offlineQueue={offlineQueue}
          busy={busy}
          onSwitchRoleEmail={(email) =>
            void runAction(async () => {
              const ident = await authenticateWithOtp(email);
              return `${t.msgSwitchedRole}: ${ident.displayName.split("(")[0]?.trim()} [${ident.role}]`;
            })
          }
          onOfflineVerify={() => {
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
          onQueueOfflineScan={() => {
            if (!offlineResult?.valid || !offlineResult.payload) return;
            setOfflineQueue((prev) => [
              ...prev,
              {
                token: scannerToken.trim(),
                gateId: "GATE-OFFLINE-B2",
                scannedAtUnixSec: Math.floor(Date.now() / 1000),
                ticketId: offlineResult.payload!.tid
              }
            ]);
            setNotice({ type: "ok", text: `${t.msgOfflineQueued} (${offlineResult.payload.tid})` });
          }}
          onCommitGateCheckIn={() => {
            if (!opsSelectedEventId || !scannerToken.trim()) return;
            void runAction(async () => {
              const res = await api.gateCheckIn(opsSelectedEventId, scannerToken.trim(), "GATE-MAIN-A1");
              if (res.admitted) {
                setOnlineReceipt(
                  `ADMITTED // seat=${res.seatLabel} // sig=${res.receipt?.signatureHex.slice(0, 28)}...`
                );
              }
              return `${t.msgGateAdmitted} (${res.seatLabel ?? res.ticketId})`;
            });
          }}
          onSyncOfflineQueue={() => {
            if (!opsSelectedEventId || offlineQueue.length === 0) return;
            void runAction(async () => {
              const res = await api.syncOfflineGateBatch(
                opsSelectedEventId,
                offlineQueue.map(({ token, gateId, scannedAtUnixSec }) => ({
                  token,
                  gateId,
                  scannedAtUnixSec
                }))
              );
              setOfflineQueue([]);
              return `${t.msgOfflineSynced} (synced=${res.syncedCount}, conflict=${res.conflictCount})`;
            });
          }}
          onRunExpireOffers={() =>
            void runAction(async () => {
              const r = await api.runExpireOffersJob();
              return `${t.msgWorkersDone} (expired=${r.expiredCount}, rematched=${r.rematchedCount})`;
            })
          }
          onRunReleaseSettlements={() =>
            void runAction(async () => {
              const r = await api.runReleaseSettlementsJob();
              return `${t.msgWorkersDone} (released=${r.releasedCount})`;
            })
          }
          onDrawLottery={(eventId, beacon) =>
            void runAction(async () => {
              await api.drawLottery(eventId, beacon);
              return t.msgLotteryDrawn;
            })
          }
          onNotify={(type, text) => setNotice({ type, text })}
        />
      )}
    </div>
  );
}
