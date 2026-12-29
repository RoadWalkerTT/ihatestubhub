"use client";

import { memo, useState } from "react";
import { formatCents, type Checkout, type EventRecord } from "@/lib/api";
import type { UiStrings } from "@/lib/i18n";
import { paymentCopy } from "@/lib/paymentCopy";
import type { PaymentControls } from "@/lib/usePayments";
import styles from "./Payments.module.css";

// Each bucket shows the original amount by current state. Actual refunds
// are counted independently, including those held for manual review.
function Totals({ rows, t }: { rows: Checkout[]; t: UiStrings }) {
  const c = paymentCopy(t);
  const currencies = new Map<string, { states: Map<Checkout["status"], { count: number; sum: number }>; refunded: number }>();
  for (const row of rows) {
    const group = currencies.get(row.currency) ?? { states: new Map(), refunded: 0 };
    const bucket = group.states.get(row.status) ?? { count: 0, sum: 0 };
    bucket.count++;
    bucket.sum += row.amountCents;
    group.states.set(row.status, bucket);
    group.refunded += row.refundedCents;
    currencies.set(row.currency, group);
  }
  return Array.from(currencies, ([currency, { states, refunded }]) => (
    <dl key={currency} className={styles.totals}>
      {Array.from(states, ([status, { count, sum }]) => (
        <div key={status}>
          <dt>{c.states[status]} · {count}</dt>
          <dd>{currency} {formatCents(sum, currency, t.intlLocale)}</dd>
        </div>
      ))}
      <div><dt>{c.refunded}</dt><dd>{currency} {formatCents(refunded, currency, t.intlLocale)}</dd></div>
    </dl>
  ));
}

export const Payments = memo(function Payments({ t, payments, events, busy }: {
  t: UiStrings;
  payments: PaymentControls;
  events: EventRecord[];
  busy: boolean;
}) {
  const c = paymentCopy(t);
  const { rows, organizer, disabled, loading, failed, available, refreshHistory, update } = payments;
  const [confirming, setConfirming] = useState<Checkout | null>(null);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(25);
  const title = organizer ? c.dashboard : c.mine;
  const locked = busy || disabled;
  const names = new Map(events.map(e => [e.id, e.name]));
  const term = query.trim().toLocaleLowerCase(t.intlLocale);
  const filtered = !term ? rows : rows.filter(row => [
    row.id, row.orderId, names.get(row.eventId), c.states[row.status], row.status
  ].some(value => value?.toLocaleLowerCase(t.intlLocale).includes(term)));

  return (
    <section aria-label={title} aria-busy={loading} className={`navy-cap-card ${styles.card}`}>
      <h2 className="navy-cap-header">{title}<span className="tag-pill gold">{c.test}</span></h2>
      <div className={styles.toolbar}>
        {failed ? <p role="alert">{c.failure}</p> : !available ? <p>{c.unavailable}</p> :
          !loading && !rows.length ? <p>{c.empty}</p> : !organizer && <p>{c.returnNote}</p>}
        <button type="button" className="pill-btn white sm" disabled={busy || loading}
          onClick={() => void refreshHistory()}>{c.refresh}</button>
      </div>
      {organizer && <Totals rows={rows} t={t} />}
      {organizer && rows.length > 0 && <div className={styles.search}>
        <input className="field-input" type="search" autoComplete="off" maxLength={120} spellCheck={false}
          aria-label={c.search} placeholder={c.search} value={query} onChange={e => {
            setQuery(e.currentTarget.value);
            setConfirming(null);
            setLimit(25);
          }} />
        <output>{filtered.length} / {rows.length}</output>
      </div>}
      <div className={styles.list}>
        {filtered.slice(0, limit).map(row => {
          const { id, status, amountCents, currency, orderId, expiresAt, createdAt } = row;
          const amount = formatCents(amountCents, currency, t.intlLocale);
          const event = names.get(row.eventId);
          const open = status === "OPEN" || status === "CREATING";
          const canConfirm = organizer ? row.canRefund === true : open;
          const canSync = !["EXPIRED", "CANCELLED", "REFUNDED", "LOST"].includes(status);
          const color = status === "PAID" ? "green" : ["DISPUTED", "REVIEW", "LOST"].includes(status)
            ? "crimson" : open || status === "PROCESSING" ? "gold" : "navy";
          return (
            <article key={id} className={styles.row} aria-label={event}>
              <div className={styles.info}>
                <strong>{event}</strong>
                <span className="mono">{id}</span>
                {orderId && <span className="mono">{t.metaOrderNo} {orderId}</span>}
                <time dateTime={createdAt}>{new Date(createdAt).toLocaleString(t.intlLocale)}</time>
                {open && <time dateTime={expiresAt}>{t.expires} {new Date(expiresAt).toLocaleString(t.intlLocale)}</time>}
              </div>
              <div className={styles.info}>
                <strong>{currency} {amount}</strong>
                <span className={`tag-pill ${color}`}>{c.states[status]}</span>
                {row.refundedCents > 0 && <span>{c.refunded} · {formatCents(row.refundedCents, currency, t.intlLocale)}</span>}
              </div>
              <div className="row-wrap">
                {canConfirm && confirming === row ? (
                  <>
                    {organizer && <p>{c.refundNote}</p>}
                    <button type="button" className="pill-btn danger sm" disabled={locked} onClick={() => {
                      setConfirming(null);
                      void update({ row, action: organizer ? "refund" : "cancel" });
                    }}>{organizer ? c.confirmRefund : c.confirmCancel}</button>
                    <button type="button" className="pill-btn white sm" onClick={() => setConfirming(null)}>{t.backBtn}</button>
                  </>
                ) : (
                  <>
                    {!organizer && status === "OPEN" && <button type="button" className="pill-btn navy sm"
                      disabled={locked} onClick={() => void update({ row, action: "resume" })}>{c.resume}</button>}
                    {canSync && <button type="button" className="pill-btn white sm"
                      disabled={locked} onClick={() => void update({ row, action: "sync" })}>{c.sync}</button>}
                    {canConfirm && <button type="button" className="pill-btn danger-soft sm"
                      disabled={locked} onClick={() => setConfirming(row)}>{organizer ? c.refund : c.cancel}</button>}
                  </>
                )}
              </div>
            </article>
          );
        })}
        {limit < filtered.length && <button type="button" className="pill-btn white full"
          onClick={() => setLimit(current => current + 25)}>{c.more}</button>}
      </div>
    </section>
  );
});
