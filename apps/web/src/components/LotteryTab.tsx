"use client";

import { useState } from "react";
import { createLotteryCommitment } from "@ihatestubhub/core";
import {
  formatCents,
  type EventRecord,
  type IdentityRecord,
  type LotteryEntryRecord
} from "@/lib/api";
import type { UiStrings } from "@/lib/i18n";

interface LotteryTabProps {
  t: UiStrings;
  selectedEvent: EventRecord;
  sessionIdentity: IdentityRecord | null;
  identityMap: Map<string, IdentityRecord>;
  lotteryEntries: LotteryEntryRecord[];
  lotteryTierId: string;
  onChangeLotteryTierId: (tierId: string) => void;
  busy: boolean;
  onEnterLottery: (tierId: string, quantity: number) => void;
  onDrawLottery: (publicBeacon: string) => void;
  onClaimLotteryWin: (entryId: string) => void;
  onLotteryAuditPassed: () => void;
}

export function LotteryTab({
  t,
  selectedEvent,
  sessionIdentity,
  identityMap,
  lotteryEntries,
  lotteryTierId,
  onChangeLotteryTierId,
  busy,
  onEnterLottery,
  onDrawLottery,
  onClaimLotteryWin,
  onLotteryAuditPassed
}: LotteryTabProps) {
  const [lotteryQty, setLotteryQty] = useState(2);
  const [drawBeacon, setDrawBeacon] = useState("drand-public-beacon-20261220");
  const [auditResult, setAuditResult] = useState<{
    eventId: string;
    verified: boolean;
    recomputedHash: string;
  } | null>(null);

  const activeIdentityId = sessionIdentity?.id ?? "";
  const currentAudit = auditResult?.eventId === selectedEvent.id ? auditResult : null;

  return (
    <div className="grid-2-even">
      <div className="panel">
        <h2 className="panel-title">{t.lotteryTitle}</h2>
        <p className="panel-desc">{t.lotteryDesc}</p>

        <div className="receipt-box" style={{ marginBottom: 16 }}>
          <div className="receipt-line">
            <strong>{t.lotteryStatusLabel}</strong>
            <span className={`badge ${selectedEvent.lotteryStatus === "DRAWN" ? "emerald" : "marigold"}`}>
              {selectedEvent.lotteryStatus}
            </span>
          </div>
          <div style={{ wordBreak: "break-all", marginTop: 8 }}>
            <strong>{t.commitmentHashLabel}:</strong>
            <div style={{ fontSize: 11, color: "var(--ink-muted)", marginTop: 2 }}>
              {selectedEvent.lotteryCommitmentHash}
            </div>
          </div>
          {selectedEvent.revealedSeedHex && (
            <div style={{ wordBreak: "break-all", marginTop: 8, color: "var(--emerald)" }}>
              <strong>{t.revealedSeedLabel}:</strong>
              <div style={{ fontSize: 11, marginTop: 2 }}>{selectedEvent.revealedSeedHex}</div>
            </div>
          )}
        </div>

        {selectedEvent.lotteryStatus === "OPEN" ? (
          <div className="stack-sm">
            <select
              className="select"
              value={lotteryTierId}
              onChange={(e) => onChangeLotteryTierId(e.target.value)}
            >
              {selectedEvent.tiers.map((tier) => (
                <option key={tier.id} value={tier.id}>
                  {tier.name} ({formatCents(tier.faceValueCents, selectedEvent.currency, t.intlLocale)}{" "}
                  · cap {tier.totalCapacity})
                </option>
              ))}
            </select>

            <div className="row-gap">
              <label className="mono" style={{ fontSize: 12 }}>
                {t.lotteryQtyLabel} ({t.lotteryMaxLabel}{" "}
                {selectedEvent.policyConfig.maxTicketsPerIdentity}):
              </label>
              <input
                type="number"
                min={1}
                max={selectedEvent.policyConfig.maxTicketsPerIdentity}
                className="input"
                style={{ width: 84 }}
                value={lotteryQty}
                onChange={(e) => setLotteryQty(Number(e.target.value))}
              />
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => onEnterLottery(lotteryTierId, lotteryQty)}
              >
                {t.submitLotteryEntryBtn}
              </button>
            </div>

            <div
              className="row-gap"
              style={{ marginTop: 12, paddingTop: 14, borderTop: "1.5px dashed var(--ink)" }}
            >
              <input
                className="input"
                style={{ flex: 1 }}
                value={drawBeacon}
                onChange={(e) => setDrawBeacon(e.target.value)}
                placeholder={t.beaconPlaceholder}
              />
              <button
                type="button"
                className="btn emerald"
                disabled={busy}
                onClick={() => onDrawLottery(drawBeacon)}
              >
                {t.runAdminDrawBtn}
              </button>
            </div>
          </div>
        ) : (
          <div className="stack-sm">
            <div className="mono" style={{ fontSize: 12, color: "var(--emerald)" }}>
              {t.lotteryDrawnNote}
            </div>
            {selectedEvent.revealedSeedHex && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  const recomputed = createLotteryCommitment(selectedEvent.revealedSeedHex!);
                  const verified = recomputed === selectedEvent.lotteryCommitmentHash;
                  setAuditResult({
                    eventId: selectedEvent.id,
                    verified,
                    recomputedHash: recomputed
                  });
                  if (verified) onLotteryAuditPassed();
                }}
              >
                {t.auditDrawBtn}
              </button>
            )}
            {currentAudit && (
              <div className={`gate-stamp ${currentAudit.verified ? "admitted" : "denied"}`}>
                {currentAudit.verified
                  ? `${t.auditPassedPrefix} (${currentAudit.recomputedHash.slice(0, 22)}...)`
                  : t.auditFailedPrefix}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="panel">
        <h3 className="panel-title">
          {t.lotteryRosterTitle} ({lotteryEntries.length})
        </h3>
        {lotteryEntries.length === 0 ? (
          <div className="receipt-box">{t.lotteryRosterEmpty}</div>
        ) : (
          <div className="audit-timeline">
            {lotteryEntries.map((ent) => (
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
                  </span>
                  <div style={{ fontSize: 11, color: "var(--ink-muted)", marginTop: 3 }}>
                    {t.requestedAllocatedLabel}: {ent.requestedQuantity} / {ent.allocatedQuantity}
                  </div>
                </div>
                {ent.status === "WON" && ent.identityId === activeIdentityId && (
                  <button
                    type="button"
                    className="btn sm"
                    disabled={busy}
                    onClick={() => onClaimLotteryWin(ent.id)}
                  >
                    {t.claimWinBtn}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
