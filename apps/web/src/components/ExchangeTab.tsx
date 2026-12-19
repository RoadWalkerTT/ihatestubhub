"use client";

import { useState } from "react";
import { calculateResaleBreakdown } from "@ihatestubhub/core";
import {
  formatCents,
  minorUnitsToMajorString,
  parseMajorInputToMinorUnits,
  type EventRecord,
  type ExchangeListingRecord,
  type IdentityRecord,
  type TicketRecord,
  type TransferRecord,
  type WaitlistEntryRecord
} from "@/lib/api";
import type { UiStrings } from "@/lib/i18n";

interface ExchangeTabProps {
  t: UiStrings;
  selectedEvent: EventRecord;
  sessionIdentity: IdentityRecord | null;
  identityMap: Map<string, IdentityRecord>;
  myTickets: TicketRecord[];
  incomingTransfers: TransferRecord[];
  listings: ExchangeListingRecord[];
  waitlist: WaitlistEntryRecord[];
  waitlistTierId: string;
  onChangeWaitlistTierId: (tierId: string) => void;
  busy: boolean;
  blockedStubIds: Record<string, string>;
  onListTicket: (ticket: TicketRecord, requestedPriceCents?: number, isScalperTest?: boolean) => void;
  onWithdrawListing: (listingId: string) => void;
  onInitiateTransfer: (ticketId: string, toEmail: string) => void;
  onAcceptTransfer: (transferId: string) => void;
  onJoinWaitlist: (tierId: string, autoBuy: boolean) => void;
  onClaimWaitlistOffer: (entryId: string) => void;
}

export function ExchangeTab({
  t,
  selectedEvent,
  sessionIdentity,
  identityMap,
  myTickets,
  incomingTransfers,
  listings,
  waitlist,
  waitlistTierId,
  onChangeWaitlistTierId,
  busy,
  blockedStubIds,
  onListTicket,
  onWithdrawListing,
  onInitiateTransfer,
  onAcceptTransfer,
  onJoinWaitlist,
  onClaimWaitlistOffer
}: ExchangeTabProps) {
  const [waitlistAutoBuy, setWaitlistAutoBuy] = useState(true);
  const [priceInputs, setPriceInputs] = useState<Record<string, string>>({});
  const [transferEmails, setTransferEmails] = useState<Record<string, string>>({});

  const activeIdentityId = sessionIdentity?.id ?? "";
  const directTransferAllowed =
    selectedEvent.policyConfig.transferMode === "DIRECT_TRANSFER_ALLOWED";

  const selectedTier =
    selectedEvent.tiers.find((tier) => tier.id === waitlistTierId) ?? selectedEvent.tiers[0];
  const breakdown = selectedTier
    ? calculateResaleBreakdown(
        selectedTier.faceValueCents,
        selectedEvent.policyConfig.feeAbsorptionPolicy,
        undefined,
        undefined,
        selectedEvent.currency
      )
    : null;

  return (
    <div className="grid-2">
      {/* LEFT: DIE-CUT STADIUM TICKET STUBS & EXCHANGE POOL */}
      <div className="panel">
        <h2 className="panel-title">{t.myTicketsTitle}</h2>
        <p className="panel-desc">{t.myTicketsDesc}</p>

        {incomingTransfers.length > 0 && (
          <div
            className="receipt-box"
            style={{ marginBottom: 16, borderColor: "var(--emerald)", background: "var(--emerald-soft)" }}
          >
            <strong>{t.incomingTransfersTitle}</strong>
            {incomingTransfers.map((xfr) => (
              <div
                key={xfr.id}
                className="row-gap"
                style={{ justifyContent: "space-between", marginTop: 8 }}
              >
                <span>
                  <strong>{xfr.seatLabel}</strong> · {t.fromLabel}:{" "}
                  {identityMap.get(xfr.fromIdentityId)?.displayName ?? xfr.fromIdentityId}
                </span>
                <button
                  type="button"
                  className="btn emerald sm"
                  disabled={busy}
                  onClick={() => onAcceptTransfer(xfr.id)}
                >
                  {t.acceptTransferBtn}
                </button>
              </div>
            ))}
          </div>
        )}

        {myTickets.length === 0 ? (
          <div className="receipt-box">{t.emptyTicketsNotice}</div>
        ) : (
          myTickets.map((tkt) => {
            const openListing = listings.find(
              (l) => l.ticketId === tkt.id && l.status === "OPEN"
            );
            const isRevoked = tkt.status === "TRANSFERRED_OUT" || tkt.status === "REVOKED";
            const blockedMsg = blockedStubIds[tkt.id];
            const majorPlaceholder = minorUnitsToMajorString(
              tkt.faceValueCents,
              selectedEvent.currency
            );
            const scalperMinor = Math.round(tkt.faceValueCents * 2.5);

            return (
              <article
                key={tkt.id}
                className={`ticket-stub ${isRevoked ? "revoked" : ""}`}
              >
                <div
                  className={`stub-spine ${
                    tkt.status === "ACTIVE"
                      ? "active-emerald"
                      : isRevoked
                        ? "revoked-crimson"
                        : ""
                  }`}
                >
                  <span className="stub-spine-text">
                    {selectedEvent.policyConfig.jurisdictionCode}
                  </span>
                </div>

                <div className="stub-body">
                  <div className="badge-row">
                    <span
                      className={`badge ${
                        tkt.status === "ACTIVE"
                          ? "emerald"
                          : isRevoked
                            ? "crimson"
                            : "marigold"
                      }`}
                    >
                      {tkt.status}
                    </span>
                    <span className="badge">v{tkt.credentialVersion}</span>
                    {tkt.parentTicketId && (
                      <span className="badge marigold">{t.reissuedBadge}</span>
                    )}
                    <span className="badge">{t.faceValueLockedLabel}</span>
                  </div>

                  <div className="stub-seat-line">
                    <span className="stub-seat">{tkt.seatLabel}</span>
                    <span className="stub-face-price">
                      {formatCents(tkt.faceValueCents, selectedEvent.currency, t.intlLocale)}
                    </span>
                  </div>

                  <div className="mono" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                    {tkt.id} · {t.transfersCountLabel}: {tkt.transferCount}
                  </div>

                  {blockedMsg && (
                    <div className="scalper-stamp" role="status">
                      {t.scalperBlockedStamp}
                    </div>
                  )}
                </div>

                <div className="stub-actions">
                  {tkt.status === "ACTIVE" && (
                    <>
                      <div className="row-gap" style={{ flexWrap: "nowrap" }}>
                        <div className="price-input-wrap" style={{ flex: 1 }}>
                          <span className="price-currency-prefix">{selectedEvent.currency}</span>
                          <input
                            className="input"
                            aria-label={`${t.askingPriceLabel} (${tkt.seatLabel})`}
                            placeholder={majorPlaceholder}
                            value={priceInputs[tkt.id] ?? ""}
                            onChange={(e) =>
                              setPriceInputs((prev) => ({
                                ...prev,
                                [tkt.id]: e.target.value
                              }))
                            }
                          />
                        </div>
                        <button
                          type="button"
                          className="btn sm"
                          disabled={busy}
                          onClick={() => {
                            const raw = priceInputs[tkt.id]?.trim();
                            const minor = raw
                              ? parseMajorInputToMinorUnits(raw, selectedEvent.currency)
                              : undefined;
                            onListTicket(tkt, minor, false);
                          }}
                        >
                          {t.returnToPoolBtn}
                        </button>
                      </div>

                      <button
                        type="button"
                        className="btn danger-outline sm"
                        style={{ width: "100%" }}
                        disabled={busy}
                        onClick={() => {
                          setPriceInputs((prev) => ({
                            ...prev,
                            [tkt.id]: minorUnitsToMajorString(scalperMinor, selectedEvent.currency)
                          }));
                          onListTicket(tkt, scalperMinor, true);
                        }}
                      >
                        {t.simulateScalperBtn} (
                        {formatCents(scalperMinor, selectedEvent.currency, t.intlLocale)})
                      </button>

                      {directTransferAllowed && (
                        <div
                          className="row-gap"
                          style={{
                            marginTop: 2,
                            paddingTop: 8,
                            borderTop: "1px dotted var(--ink)",
                            flexWrap: "nowrap"
                          }}
                        >
                          <input
                            className="input"
                            style={{ flex: 1, minWidth: 120 }}
                            placeholder={t.transferEmailPlaceholder}
                            value={transferEmails[tkt.id] ?? "bob.lin@fans.example"}
                            onChange={(e) =>
                              setTransferEmails((prev) => ({
                                ...prev,
                                [tkt.id]: e.target.value
                              }))
                            }
                          />
                          <button
                            type="button"
                            className="btn secondary sm"
                            disabled={busy}
                            onClick={() =>
                              onInitiateTransfer(
                                tkt.id,
                                transferEmails[tkt.id] ?? "bob.lin@fans.example"
                              )
                            }
                          >
                            {t.controlledTransferBtn}
                          </button>
                        </div>
                      )}
                    </>
                  )}

                  {openListing && (
                    <button
                      type="button"
                      className="btn secondary sm"
                      disabled={busy}
                      onClick={() => onWithdrawListing(openListing.id)}
                    >
                      {t.withdrawListingBtn}
                    </button>
                  )}
                </div>
              </article>
            );
          })
        )}

        {!directTransferAllowed && (
          <div className="mono" style={{ fontSize: 11, color: "var(--ink-muted)", marginTop: 6 }}>
            {t.directTransferBlockedHint}
          </div>
        )}

        <h3 className="panel-title" style={{ marginTop: 20, fontSize: 15.5 }}>
          {t.poolLedgerTitle} ({listings.length})
        </h3>
        {listings.length === 0 ? (
          <div className="mono" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
            {t.poolLedgerEmpty}
          </div>
        ) : (
          <div className="audit-timeline">
            {listings.map((l) => (
              <div key={l.id} className="audit-row mono">
                <span className={`badge ${l.status === "SOLD" ? "emerald" : "marigold"}`}>
                  {l.status}
                </span>{" "}
                <strong>{formatCents(l.listedPriceCents, selectedEvent.currency, t.intlLocale)}</strong>{" "}
                · {l.ticketId} · {t.sellerLabel}:{" "}
                {identityMap.get(l.sellerIdentityId)?.displayName ?? l.sellerIdentityId}
                {l.settlementRoute ? ` · ${t.settlementLabel}: ${l.settlementRoute}` : ""}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* RIGHT: ZERO-ESCROW FIFO WAITLIST & ALL-IN PRICING BREAKDOWN */}
      <div className="stack-sm">
        <div className="panel">
          <h2 className="panel-title">{t.waitlistTitle}</h2>
          <p className="panel-desc">{t.waitlistDesc}</p>

          <div className="stack-sm">
            <select
              className="select"
              value={waitlistTierId}
              onChange={(e) => onChangeWaitlistTierId(e.target.value)}
            >
              {selectedEvent.tiers.map((tier) => (
                <option key={tier.id} value={tier.id}>
                  {tier.name} ({formatCents(tier.faceValueCents, selectedEvent.currency, t.intlLocale)})
                </option>
              ))}
            </select>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={waitlistAutoBuy}
                onChange={(e) => setWaitlistAutoBuy(e.target.checked)}
              />
              <span>{t.autoBuyLabel}</span>
            </label>

            <button
              type="button"
              className="btn emerald"
              disabled={busy || !sessionIdentity}
              onClick={() => onJoinWaitlist(waitlistTierId, waitlistAutoBuy)}
            >
              {t.joinWaitlistBtn}
            </button>
          </div>

          {breakdown && (
            <div className="receipt-box" style={{ marginTop: 14 }}>
              <div style={{ fontWeight: 700, marginBottom: 6 }}>
                {t.breakdownTitle} ({selectedEvent.policyConfig.feeAbsorptionPolicy})
              </div>
              <div className="receipt-line">
                <span>{t.faceValueLine}</span>
                <span>
                  {formatCents(breakdown.faceValueCents, selectedEvent.currency, t.intlLocale)}
                </span>
              </div>
              <div className="receipt-line">
                <span>{t.buyerPaysLine}</span>
                <strong>
                  {formatCents(breakdown.buyerPaysCents, selectedEvent.currency, t.intlLocale)}
                </strong>
              </div>
              <div className="receipt-line">
                <span>{t.sellerReceivesLine}</span>
                <span>
                  {formatCents(breakdown.sellerReceivesCents, selectedEvent.currency, t.intlLocale)}
                </span>
              </div>
              <div className="receipt-line">
                <span>{t.organizerSubsidyLine}</span>
                <span>
                  {formatCents(
                    breakdown.organizerNetSubsidyCents,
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
          <h3 className="panel-title" style={{ fontSize: 15.5 }}>
            {t.fifoQueueTitle} ({waitlist.length})
          </h3>
          {waitlist.length === 0 ? (
            <div className="mono" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
              {t.fifoQueueEmpty}
            </div>
          ) : (
            <div className="audit-timeline">
              {waitlist.map((w) => (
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
                      className="btn sm"
                      disabled={busy}
                      onClick={() => onClaimWaitlistOffer(w.id)}
                    >
                      {t.claimManualOfferBtn}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
