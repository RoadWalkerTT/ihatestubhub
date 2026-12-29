"use client";

import { useEffect, useState } from "react";
import { formatCents, type EventRecord, type IdentityRecord, type Wallet } from "@/lib/api";
import type { PaymentControls } from "@/lib/usePayments";
import { checkoutWindowMs, paymentCopy } from "@/lib/paymentCopy";
import { freeCopy } from "@/lib/freeCopy";
import type { UiStrings } from "@/lib/i18n";
import { formatVenueTime } from "@/lib/venueTime";
import { ChevronLeftIcon, TicketIcon } from "./Icons";
import styles from "./FreeAdmission.module.css";

export interface FreeActions {
  wallet: Wallet | null;
  payments: PaymentControls;
  onTake: (event: EventRecord) => Promise<boolean>;
  onRefresh: () => Promise<void>;
  onSignIn: () => void;
}

export function FreeAdmission({ event, t, identity, busy, actions, back, view }: {
  event: EventRecord;
  t: UiStrings;
  identity: IdentityRecord | null;
  busy: boolean;
  actions: FreeActions;
  back: () => void;
  view: () => void;
}) {
  const c = freeCopy(t);
  const pay = paymentCopy(t);
  const paid = !!event.paidAdmission;
  const checkout = paid && actions.payments.existing(event.id);
  const [now, setNow] = useState(Date.now);
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const ticket = actions.wallet?.tickets.find(row => row.eventId === event.id);
  const entry = actions.wallet?.entries.find(row => row.eventId === event.id);
  const tier = event.tiers[0]!;
  const left = Math.max(0, tier.totalCapacity - tier.allocatedCount);
  const expired = now + (paid ? checkoutWindowMs : 0) >= Date.parse(event.startsAt);
  const direct = event.allocationMode === "DIRECT";
  const drawn = event.lotteryStatus === "DRAWN";
  const status = ticket?.status === "CHECKED_IN" ? c.admitted
    : paid && checkout && checkout.status !== "PAID" ? pay.states[checkout.status]
    : ticket?.status === "FROZEN" ? pay.frozen
    : ticket?.status === "REVOKED" ? t.revoked
    : ticket?.status === "ACTIVE" || (direct && confirmed) ? c.ready
    : checkout ? pay.states[checkout.status]
    : entry?.status === "NOT_SELECTED" ? c.lost
    : expired ? c.closed
    : entry?.status === "WON" ? paid ? pay.won : c.won
    : entry || confirmed ? c.pending
    : paid && !actions.payments.available ? pay.unavailable
    : paid && actions.payments.failed ? pay.failure
    : direct && !left ? c.full
    : drawn ? c.closed
    : identity && identity.role !== "FAN" ? c.fan : null;
  const locked = refreshing || busy;

  async function refresh() {
    setRefreshing(true);
    try {
      await actions.onRefresh();
    } finally {
      setRefreshing(false);
    }
  }

  async function take() {
    setFailed(false);
    if (paid && direct) {
      if (!await actions.payments.update({ event })) setFailed(true);
      return;
    }
    if (await actions.onTake(event)) setConfirmed(true);
    else {
      setFailed(true);
      await refresh();
    }
  }

  return (
    <div className={styles.wrap}>
      <button type="button" className="pill-btn white sm" onClick={back}>
        <ChevronLeftIcon size={16} /> {t.navMarketplace}
      </button>
      <article className={styles.ticket}>
        <header>
          <span className="tag-pill gold"><TicketIcon size={15} /> {paid ? pay.test : c.free} · {direct ? c.direct : t.lottery}</span>
          <h1>{event.name}</h1>
          <div>{event.venueName} · {event.city}</div>
        </header>
        <div className={styles.body}>
          <dl>
            <div><dt>{t.metaShowtime}</dt><dd><time dateTime={event.startsAt}>
              {formatVenueTime(event.startsAt, event.venueTimeZone, t.intlLocale)}
            </time></dd></div>
            <div><dt>{direct ? c.left : c.capacity}</dt><dd>{direct ? left : tier.totalCapacity}</dd></div>
          </dl>
          {paid && <div className="row-between">{pay.price}
            <b>{event.currency} {formatCents(tier.faceValueCents, event.currency, t.intlLocale)}</b>
          </div>}
          <p>{paid ? pay.rule : c.rules}</p>
          {status && <strong role="status">{status}</strong>}
          {failed && !ticket && !entry && <p role="alert">{paid ? pay.failure : c.failure}</p>}
          {(!status || !identity) && (!identity
            ? <button className="pill-btn navy full" onClick={actions.onSignIn}>{c.login}</button>
            : <button className="pill-btn green full" disabled={locked || !actions.wallet || (paid && actions.payments.disabled)}
                onClick={() => void take()}>{paid ? direct ? pay.checkout : pay.enter : direct ? c.take : c.enter}</button>)}
          {(ticket || entry || confirmed || checkout || (paid && failed)) && (
            <button className="pill-btn navy full" disabled={busy} onClick={view}>{c.wallet}</button>
          )}
          <button className="pill-btn white full sm" disabled={locked} onClick={() => void refresh()}>
            {c.refresh}
          </button>
        </div>
      </article>
    </div>
  );
}
