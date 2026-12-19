"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";
import { verifyFairPassOffline, type FairPassVerificationResult } from "@ihatestubhub/core";
import {
  api,
  setSessionToken,
  type EventRecord,
  type ExchangeListingRecord,
  type HealthStatus,
  type IdentityRecord,
  type LotteryEntryRecord,
  type OfflineGateBundle,
  type TelemetryResponse,
  type TicketRecord,
  type TransferRecord,
  type WaitlistEntryRecord
} from "@/lib/api";
import { LOCALES, type LocaleKey } from "@/lib/i18n";
import { EventTourStrip } from "./EventTourStrip";
import { ExchangeTab } from "./ExchangeTab";
import { GateTab, type IssuedPassState, type QueuedOfflineScan } from "./GateTab";
import { GuidedDemoRail, type DemoMissionsState } from "./GuidedDemoRail";
import { IdentityBar } from "./IdentityBar";
import { LotteryTab } from "./LotteryTab";
import { TelemetryTab } from "./TelemetryTab";
import { TopTelemetryBar } from "./TopTelemetryBar";

type TabKey = "exchange" | "lottery" | "gate" | "telemetry";

export function FairTicketingConsole() {
  const [locale, setLocale] = useState<LocaleKey>("en");
  const t = LOCALES[locale];

  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [identities, setIdentities] = useState<IdentityRecord[]>([]);
  const [sessionIdentity, setSessionIdentity] = useState<IdentityRecord | null>(null);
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

  const [lotteryTierId, setLotteryTierId] = useState("");
  const [waitlistTierId, setWaitlistTierId] = useState("");

  const [notice, setNotice] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [blockedStubIds, setBlockedStubIds] = useState<Record<string, string>>({});
  const [missions, setMissions] = useState<DemoMissionsState>({
    scalperBlocked: false,
    faceValueReissued: false,
    lotteryAudited: false,
    fairPassVerified: false
  });

  // FairPass Wallet & Gate Scanner state
  const [bypassDelayDemo, setBypassDelayDemo] = useState(true);
  const [issuedPass, setIssuedPass] = useState<IssuedPassState | null>(null);
  const [scannerInputToken, setScannerInputToken] = useState("");
  const [offlineResult, setOfflineResult] = useState<FairPassVerificationResult | null>(null);
  const [onlineGateReceipt, setOnlineGateReceipt] = useState<string | null>(null);
  const [offlineQueue, setOfflineQueue] = useState<QueuedOfflineScan[]>([]);

  const selectedEvent = useMemo(
    () => events.find((e) => e.id === selectedEventId) ?? null,
    [events, selectedEventId]
  );

  const identityMap = useMemo(() => {
    const map = new Map<string, IdentityRecord>();
    for (const id of identities) map.set(id.id, id);
    return map;
  }, [identities]);

  const authenticateWithOtp = useCallback(async (email: string) => {
    const challenge = await api.requestOtp(email);
    if (!challenge.devPreviewCode) {
      throw new Error("Production mode requires entering the OTP delivered to your inbox/SMS.");
    }
    const verified = await api.verifyOtp(challenge.challengeId, challenge.devPreviewCode);
    setSessionToken(verified.sessionToken);
    setSessionIdentity(verified.identity);
    return verified.identity;
  }, []);

  const loadBootstrap = useCallback(async () => {
    try {
      const [healthRes, idRes, evRes] = await Promise.all([
        api.getHealth(),
        api.listIdentities(),
        api.listEvents()
      ]);
      setHealth(healthRes);
      setIdentities(idRes.identities);
      setEvents(evRes.events);
      setSelectedEventId((prev) => {
        if (prev && evRes.events.some((e) => e.id === prev)) return prev;
        return evRes.events[0]?.id || "";
      });
      return { identities: idRes.identities, events: evRes.events };
    } catch (err) {
      setHealth(null);
      setNotice({
        type: "err",
        text: `${t.msgApiUnreachable} (${err instanceof Error ? err.message : "Unknown"})`
      });
      return { identities: [], events: [] };
    }
  }, [t.msgApiUnreachable]);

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
        text: err instanceof Error ? err.message : "Failed to load event details"
      });
    }
  }, []);

  useEffect(() => {
    void (async () => {
      const { identities: idList } = await loadBootstrap();
      const defaultFan =
        idList.find((i) => i.email === "alice.chen@fans.example") ?? idList[0];
      if (defaultFan) {
        try {
          await authenticateWithOtp(defaultFan.email);
        } catch {
          // Stay unauthenticated when production OTP delivery is enforced without sandbox mode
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

  async function runAction(fn: () => Promise<string>): Promise<boolean> {
    setBusy(true);
    setNotice(null);
    try {
      const msg = await fn();
      setNotice({ type: "ok", text: msg });
      await loadBootstrap();
      if (selectedEventId) await loadEventDetails(selectedEventId);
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
      setBlockedStubIds({});
      setIssuedPass(null);
      setScannerInputToken("");
      setOfflineResult(null);
      setOnlineGateReceipt(null);
      setOfflineQueue([]);
      setMissions({
        scalperBlocked: false,
        faceValueReissued: false,
        lotteryAudited: false,
        fairPassVerified: false
      });
      const { identities: freshIds, events: freshEvents } = await loadBootstrap();
      const defaultFan =
        freshIds.find((i) => i.email === "alice.chen@fans.example") ?? freshIds[0];
      if (defaultFan) {
        await authenticateWithOtp(defaultFan.email);
      }
      const nextEventId = freshEvents[0]?.id ?? "";
      if (nextEventId) {
        setSelectedEventId(nextEventId);
        await loadEventDetails(nextEventId);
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

  function handleJumpToMission(mission: 1 | 2 | 3 | 4) {
    if (mission === 1 || mission === 2) {
      setActiveTab("exchange");
      return;
    }
    if (mission === 3) {
      const drawnEvent = events.find((e) => e.lotteryStatus === "DRAWN");
      if (drawnEvent) setSelectedEventId(drawnEvent.id);
      setActiveTab("lottery");
      return;
    }
    setActiveTab("gate");
  }

  async function handleListTicket(
    ticket: TicketRecord,
    requestedPriceCents?: number,
    isScalperTest?: boolean
  ) {
    setBusy(true);
    setNotice(null);
    try {
      const res = await api.listTicketInPool({
        ticketId: ticket.id,
        requestedPriceCents
      });
      const m = res.matchOutcome;
      setMissions((prev) => ({ ...prev, faceValueReissued: true }));
      setNotice({
        type: "ok",
        text: m.matched
          ? `${t.msgListedMatched} (${String(m.mode)} · ${String(m.settlementRoute)})`
          : `${t.msgListedOpen} (${res.listing.id})`
      });
      await loadBootstrap();
      if (selectedEventId) await loadEventDetails(selectedEventId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Listing rejected";
      if (
        isScalperTest ||
        msg.toLowerCase().includes("anti-scalping") ||
        msg.toLowerCase().includes("face-value cap")
      ) {
        setBlockedStubIds((prev) => ({ ...prev, [ticket.id]: msg }));
        setMissions((prev) => ({ ...prev, scalperBlocked: true }));
      }
      setNotice({ type: "err", text: msg });
    } finally {
      setBusy(false);
    }
  }

  async function handleIssuePass(ticket: TicketRecord) {
    if (!selectedEvent) return;
    await runAction(async () => {
      const res = await api.issueFairPass(ticket.id, bypassDelayDemo);
      const qrUrl = await QRCode.toDataURL(res.token, {
        width: 210,
        margin: 1,
        color: { dark: "#141311", light: "#ffffff" }
      });
      const payloadExp =
        typeof res.payload.exp === "number"
          ? res.payload.exp
          : Math.floor(Date.now() / 1000) + selectedEvent.policyConfig.credentialTokenTtlSeconds;

      setIssuedPass({
        ticketId: ticket.id,
        seatLabel: ticket.seatLabel,
        credentialVersion: ticket.credentialVersion,
        token: res.token,
        qrUrl,
        expiresAtUnixSec: payloadExp,
        ttlSeconds: selectedEvent.policyConfig.credentialTokenTtlSeconds
      });
      setScannerInputToken(res.token);
      setOfflineResult(null);
      setOnlineGateReceipt(null);
      return `${t.msgFairPassIssued} (${ticket.seatLabel})`;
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
    if (result.valid) {
      setMissions((prev) => ({ ...prev, fairPassVerified: true }));
    }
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
      text: `${t.msgOfflineQueued} (${offlineResult.payload.tid})`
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
      return `${t.msgOfflineSynced}: synced=${res.syncedCount}, conflict=${res.conflictCount}, rejected=${res.rejectedCount}`;
    });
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
        setMissions((prev) => ({ ...prev, fairPassVerified: true }));
        setNotice({
          type: "ok",
          text: `${t.msgGateAdmitted}: ${res.ticketId} (${res.seatLabel})`
        });
      }
      await loadEventDetails(selectedEventId);
    } catch (err) {
      setNotice({
        type: "err",
        text: err instanceof Error ? err.message : "Gate check-in rejected"
      });
    } finally {
      setBusy(false);
    }
  }

  const activeIdentityId = sessionIdentity?.id ?? "";
  const myTickets = tickets.filter((ticket) => ticket.ownerIdentityId === activeIdentityId);
  const incomingTransfers = transfers.filter(
    (x) => x.status === "PENDING" && x.toEmail.toLowerCase() === sessionIdentity?.email.toLowerCase()
  );

  return (
    <>
      <TopTelemetryBar
        health={health}
        locale={locale}
        t={t}
        busy={busy}
        resetting={resetting}
        onChangeLocale={setLocale}
        onResetSandbox={() => void handleResetSandbox()}
      />

      <main className="shell">
        <IdentityBar
          t={t}
          identities={identities}
          sessionIdentity={sessionIdentity}
          selectedEvent={selectedEvent}
          busy={busy}
          onSwitchIdentity={(email) =>
            void runAction(async () => {
              const ident = await authenticateWithOtp(email);
              return `${t.msgSessionSwitched}: ${ident.displayName} [${ident.role}]`;
            })
          }
          onRegisterFan={async (payload) =>
            runAction(async () => {
              const res = await api.registerIdentity({ ...payload, passkeyRegistered: true });
              await authenticateWithOtp(res.identity.email);
              return `${t.msgFanRegistered}: ${res.identity.displayName} (${res.identity.verificationLevel})`;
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
        />

        {notice && (
          <div className={`banner ${notice.type}`} role="status">
            <span>{notice.text}</span>
            <button
              type="button"
              className="btn secondary sm"
              onClick={() => setNotice(null)}
            >
              {t.closeBtn}
            </button>
          </div>
        )}

        <GuidedDemoRail t={t} missions={missions} onJumpToMission={handleJumpToMission} />

        <EventTourStrip
          t={t}
          events={events}
          selectedEventId={selectedEventId}
          selectedEvent={selectedEvent}
          onSelectEvent={setSelectedEventId}
        />

        <nav className="tabs" aria-label="Workspace Sections">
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

        {activeTab === "exchange" && selectedEvent && (
          <ExchangeTab
            t={t}
            selectedEvent={selectedEvent}
            sessionIdentity={sessionIdentity}
            identityMap={identityMap}
            myTickets={myTickets}
            incomingTransfers={incomingTransfers}
            listings={listings}
            waitlist={waitlist}
            waitlistTierId={waitlistTierId}
            onChangeWaitlistTierId={setWaitlistTierId}
            busy={busy}
            blockedStubIds={blockedStubIds}
            onListTicket={(ticket, minor, isScalper) =>
              void handleListTicket(ticket, minor, isScalper)
            }
            onWithdrawListing={(listingId) =>
              void runAction(async () => {
                await api.withdrawListing(listingId);
                return t.msgListingWithdrawn;
              })
            }
            onInitiateTransfer={(ticketId, toEmail) =>
              void runAction(async () => {
                const res = await api.initiateTransfer(ticketId, toEmail);
                return `${t.msgTransferInitiated} (${res.transfer.id} -> ${toEmail})`;
              })
            }
            onAcceptTransfer={(transferId) =>
              void runAction(async () => {
                const res = await api.acceptTransfer(transferId);
                return `${t.msgTransferAccepted} (${res.newTicket.id})`;
              })
            }
            onJoinWaitlist={(tierId, autoBuy) =>
              void runAction(async () => {
                const res = await api.joinWaitlist(selectedEvent.id, {
                  tierId,
                  requestedQuantity: 1,
                  autoBuy
                });
                return res.matchOutcome.matched
                  ? `${t.msgWaitlistMatched} (${String(res.matchOutcome.mode)})`
                  : `${t.msgWaitlistQueued} (#${res.waitlistEntry.fifoPosition})`;
              })
            }
            onClaimWaitlistOffer={(entryId) =>
              void runAction(async () => {
                await api.claimWaitlistOffer(entryId);
                return t.msgWaitlistClaimed;
              })
            }
          />
        )}

        {activeTab === "lottery" && selectedEvent && (
          <LotteryTab
            t={t}
            selectedEvent={selectedEvent}
            sessionIdentity={sessionIdentity}
            identityMap={identityMap}
            lotteryEntries={lotteryEntries}
            lotteryTierId={lotteryTierId}
            onChangeLotteryTierId={setLotteryTierId}
            busy={busy}
            onEnterLottery={(tierId, quantity) =>
              void runAction(async () => {
                await api.enterLottery(selectedEvent.id, {
                  tierId,
                  requestedQuantity: quantity
                });
                return `${t.msgLotteryEntered} (${sessionIdentity?.displayName ?? ""})`;
              })
            }
            onDrawLottery={(publicBeacon) =>
              void runAction(async () => {
                const res = await api.drawLottery(selectedEvent.id, publicBeacon);
                return `${t.msgLotteryDrawn} (seed=${res.revealedSeedHex.slice(0, 16)}...)`;
              })
            }
            onClaimLotteryWin={(entryId) =>
              void runAction(async () => {
                const claim = await api.claimLotteryWin(entryId);
                return `${t.msgLotteryClaimed} (${claim.tickets.length})`;
              })
            }
            onLotteryAuditPassed={() =>
              setMissions((prev) => ({ ...prev, lotteryAudited: true }))
            }
          />
        )}

        {activeTab === "gate" && selectedEvent && (
          <GateTab
            t={t}
            selectedEvent={selectedEvent}
            myTickets={myTickets}
            gateBundle={gateBundle}
            busy={busy}
            bypassDelayDemo={bypassDelayDemo}
            onToggleBypassDelay={setBypassDelayDemo}
            issuedPass={issuedPass}
            scannerInputToken={scannerInputToken}
            onChangeScannerInputToken={setScannerInputToken}
            offlineResult={offlineResult}
            onlineGateReceipt={onlineGateReceipt}
            offlineQueue={offlineQueue}
            onIssuePass={(ticket) => void handleIssuePass(ticket)}
            onOfflineVerify={handleOfflineVerify}
            onQueueOfflineScan={handleQueueOfflineScan}
            onCommitGateCheckIn={() => void handleCommitGateCheckIn()}
            onSyncOfflineQueue={() => void handleSyncOfflineQueue()}
            onNotify={(type, text) => setNotice({ type, text })}
          />
        )}

        {activeTab === "telemetry" && telemetry && (
          <TelemetryTab
            t={t}
            telemetry={telemetry}
            busy={busy}
            onRunExpireOffers={() =>
              void runAction(async () => {
                const r = await api.runExpireOffersJob();
                return `${t.msgWorkersExpired} (expired=${r.expiredCount}, rematched=${r.rematchedCount})`;
              })
            }
            onRunReleaseSettlements={() =>
              void runAction(async () => {
                const r = await api.runReleaseSettlementsJob();
                return `${t.msgWorkersReleased} (released=${r.releasedCount})`;
              })
            }
          />
        )}
      </main>
    </>
  );
}
