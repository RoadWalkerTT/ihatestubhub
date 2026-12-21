import { useEffect, useState } from "react";
import {
  paymentViews,
  type PaymentDashboard,
  type PaymentReview,
  type PaymentCheck,
  type PaymentView
} from "@ihatestubhub/core";
import { formatCents, request } from "@/lib/api";
import { displayError, useOperations } from "./language";

const path = "/api/organizer/payments";

function tone(status: PaymentReview["status"]) {
  if (["FULFILLMENT_FAILED", "FROZEN_DISPUTE", "REFUND_REVIEW", "FAILED"].includes(status))
    return "state-review";
  if (["PENDING", "REFUND_PENDING"].includes(status)) return "state-pending";
  if (["PAID", "READY", "RELEASED"].includes(status)) return "state-active";
  return "";
}

function PaymentRow({
  item,
  recheck,
  checking
}: {
  item: PaymentReview;
  recheck?: (item: PaymentReview) => void;
  checking?: string;
}) {
  const { locale, t } = useOperations();
  const date = (value: string) =>
    new Date(value).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
  return (
    <details className="payment-row">
      <summary>
        <span className="payment-label">
          <strong>{item.eventName}</strong>
          <small>
            {t[item.kind]} · <time dateTime={item.createdAt}>{date(item.createdAt)}</time>
          </small>
        </span>
        <span className={`work-state ${tone(item.status)}`}>{t[item.status]}</span>
        <strong className="payment-price">{formatCents(item.amountCents, item.currency, locale)}</strong>
        <svg
          aria-hidden="true"
          width="16"
          height="16"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
        >
          <path d="m3 6 5 5 5-5" />
        </svg>
      </summary>
      <div className="payment-details">
        <div className="work-row">
          <div>
            <b>{t.reference}</b> <code>{item.id}</code>
          </div>
          {recheck && item.canRecheck && (
            <button className="work-primary" disabled={!!checking} onClick={() => recheck(item)}>
              {checking === item.id ? t.checkProgress : t.recheck}
            </button>
          )}
        </div>
        {recheck && item.canRecheck && <p>{t.checkHelp}</p>}
        {recheck && item.status === "REFUND_REVIEW" && !item.canRecheck && <p>{t.refundHelp}</p>}
        {item.checks.length > 0 && (
          <div className="payment-history">
            <b>{t.checkHistory}</b>
            {item.checks.map((check, index) => (
              <div key={index}>
                <time dateTime={check.createdAt}>{date(check.createdAt)}</time>
                <span>
                  <b>{t[check.outcome]}</b> · {t[check.before]}
                  {check.after && check.after !== check.before && <> → {t[check.after]}</>}
                </span>
                <small>
                  {t.operator} <code>{check.operatorId}</code>
                </small>
              </div>
            ))}
          </div>
        )}
      </div>
    </details>
  );
}

export function PaymentActivity({
  revision,
  canRecheck,
  refreshTotals
}: {
  revision: number;
  canRecheck: boolean;
  refreshTotals: () => Promise<void>;
}) {
  const { locale, t } = useOperations();
  const [view, setView] = useState<PaymentView>("open");
  const [page, setPage] = useState(1);
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<PaymentDashboard>();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>();
  const [checking, setChecking] = useState<string>();
  const [feedback, setFeedback] = useState<{
    name: string;
    outcome: PaymentCheck["outcome"];
    after?: PaymentCheck["after"];
    error?: unknown;
  }>();
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError(undefined);
    const params = new URLSearchParams({ view, page: String(page), q: query });
    request<PaymentDashboard>(path + "?" + params, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setResult(data);
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setResult(undefined);
          setLoadError(error);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [view, page, query, revision, reload]);

  function filter(next: PaymentView, q: string, current = 1) {
    setPage(current);
    setView(next);
    setQuery(q);
    setFeedback(undefined);
  }

  async function recheck(item: PaymentReview) {
    setChecking(item.id);
    setFeedback(undefined);
    try {
      const response = await request<Pick<PaymentCheck, "outcome" | "after">>(
        `${path}/${item.kind}/${encodeURIComponent(item.id)}/recheck`,
        { method: "POST" }
      );
      setFeedback({ name: item.eventName, ...response });
    } catch (error) {
      setFeedback({ name: item.eventName, outcome: "ERROR", error });
    } finally {
      setChecking(undefined);
      setReload((v) => v + 1);
      void refreshTotals();
    }
  }

  return (
    <section className="work-card payment-activity" aria-busy={loading} aria-labelledby="payments-title">
      <div className="work-row">
        <h2 id="payments-title">{t.payments}</h2>
        <form
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            filter(view, draft.trim());
          }}
        >
          <input
            type="search"
            aria-label={t.searchPayment}
            placeholder={t.searchPayment}
            maxLength={100}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              if (!e.target.value) filter(view, "");
            }}
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setDraft("");
                filter(view, "");
              }}
            >
              {t.clear}
            </button>
          )}
          <button>{t.search}</button>
        </form>
      </div>
      <div className="payment-filters">
        {paymentViews.map((key) => (
          <button key={key} aria-pressed={view === key} onClick={() => filter(key, query)}>
            {t[key]} <strong>{result?.counts[key].toLocaleString(locale) ?? "–"}</strong>
          </button>
        ))}
      </div>
      {feedback && (
        <div
          className={feedback.outcome === "ERROR" ? "work-error" : "work-success"}
          role={feedback.outcome === "ERROR" ? "alert" : "status"}
        >
          {feedback.name} · {feedback.error ? displayError(t, feedback.error, t.ERROR) : t[feedback.outcome]}
          {feedback.after && <> · {t[feedback.after]}</>}
        </div>
      )}
      {!!loadError && (
        <div role="alert" className="work-error">
          {displayError(t, loadError)}
        </div>
      )}
      {loading && !result && <p role="status">{t.loading}</p>}
      {result && !result.items.length && (
        <p className="payment-empty" role="status">
          {loading ? t.loading : view === "open" && !query ? t.noOpen : t.noPayments}
        </p>
      )}
      {!!result?.items.length && (
        <div>
          {result.items.map((item) => (
            <PaymentRow
              key={item.kind + item.id}
              item={item}
              recheck={canRecheck ? recheck : undefined}
              checking={checking || (loading ? "loading" : undefined)}
            />
          ))}
        </div>
      )}
      {result && result.pages > 1 && (
        <div className="work-row">
          <button disabled={loading || result.page <= 1} onClick={() => filter(view, query, result.page - 1)}>
            {t.previous}
          </button>
          <span>
            {result.page} / {result.pages}
          </span>
          <button
            disabled={loading || result.page >= result.pages}
            onClick={() => filter(view, query, result.page + 1)}
          >
            {t.next}
          </button>
        </div>
      )}
    </section>
  );
}
