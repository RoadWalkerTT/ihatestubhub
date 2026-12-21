import { useEffect, useState } from "react";
import { formatMinorUnits, type HostingSummary } from "@ihatestubhub/core";
import { request } from "@/lib/api";
import { useOperations } from "./language";

type Payment = {
  collection: "paid" | "failed" | "action_required" | "submitted" | "released" | "draft";
  canAuthenticate?: boolean;
  refund?: "requested" | "submitting" | "pending" | "partial" | "refunded" | "failed";
  refundedMinor?: number;
  dispute?: "unverified" | "needs_response" | "under_review" | "won" | "lost" | "closed";
};
type Collection = {
  revision: string;
  enabled: boolean;
  eligible: boolean;
  pending: boolean;
  canApprove: boolean;
  approvedAt?: number;
  last4?: string;
  pendingLast4?: string;
  invoices: Record<string, Payment>;
};

export function useHosting(owner?: string) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    owner: string;
    revision: number;
    hosting?: HostingSummary | null;
    collection?: Collection;
  }>();
  useEffect(() => {
    if (!owner) {
      setResult(undefined);
      return;
    }
    const controller = new AbortController();
    request<{ hosting: HostingSummary | null; collection?: Collection }>("/api/organizer/hosting", {
      signal: controller.signal
    })
      .then(({ hosting, collection }) => {
        if (!controller.signal.aborted) setResult({ owner, revision, hosting, collection });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ owner, revision });
      });
    return () => controller.abort();
  }, [owner, revision]);
  const current = owner && result?.owner === owner ? result : undefined;
  return {
    visible: !!current && current.hosting !== null,
    account: current?.hosting,
    collection: current?.collection,
    busy: current?.revision !== revision,
    refresh: () => setRevision((value) => value + 1)
  };
}

function download(account: HostingSummary) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify(account, null, 2)], { type: "application/json" }));
  link.download = "hosting-" + account.period + ".json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function Hosting({ account, collection, busy: loading, refresh }: ReturnType<typeof useHosting>) {
  const { locale, t } = useOperations();
  const [approval, setApproval] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const busy = loading || saving;
  const consent = !!collection && approval === collection.revision;
  async function act(action: string, invoice?: string) {
    if (busy || !collection || !account) return;
    setSaving(true);
    setError(false);
    try {
      const data = await request<{ redirect?: string }>("/api/organizer/hosting", {
        method: "POST",
        body: JSON.stringify({
          action,
          revision: collection.revision,
          invoice,
          ...(action === "approve" && { accepted: consent, plan: account.plan, period: account.period })
        })
      });
      if (data.redirect) {
        const url = new URL(data.redirect);
        const host = action === "setup" ? "checkout.stripe.com" : "invoice.stripe.com";
        if (url.origin !== "https://" + host || url.username || url.password) throw new Error();
        window.location.assign(url.href);
        return;
      }
      setApproval("");
      refresh();
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  }
  const status = {
    active: t.active,
    past_due: t.hostingPastDue,
    canceled: t.hostingCanceled,
    paid: t.hostingPaid,
    open: t.hostingOpen,
    void: t.hostingVoid
  };
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
  const price = ({ amountMinor, currency }: { amountMinor: number; currency: string }) =>
    formatMinorUnits(amountMinor, currency, locale) + " " + currency;
  const plan = account?.plan;
  const renewal = account?.renewal;
  const full = plan && account.eventsUsed >= plan.monthlyEvents;
  return (
    <main className="work-team hosting" aria-busy={busy}>
      <div className="work-row">
        <h1>{t.hosting}</h1>
        <div className="work-group">
          {account && <button onClick={() => download(account)}>{t.exportAction}</button>}
          <button onClick={refresh} disabled={busy}>
            {busy ? t.loading : t.refresh}
          </button>
        </div>
      </div>
      {!account ? (
        <div className="work-error" role="alert">
          {t.hostingUnavailable}
        </div>
      ) : (
        <>
          <section className="work-card">
            <div className="work-row">
              <h2>
                {t.hostingPlan} · {account.period} UTC
              </h2>
              <span className="hosting-state" data-status={account.status}>
                {status[account.status]}
              </span>
            </div>
            <div className="hosting-overview">
              <div>
                <small>{plan?.code ?? t.hostingCanceled}</small>
                <strong>{plan ? price(plan) : "—"}</strong>
              </div>
              <div>
                <small>{t.hostingUsage}</small>
                <strong>
                  {account.eventsUsed}
                  {plan && " / " + plan.monthlyEvents}
                </strong>
                {plan && (
                  <progress
                    aria-label={t.hostingUsage}
                    max={plan.monthlyEvents}
                    value={Math.min(plan.monthlyEvents, account.eventsUsed)}
                  />
                )}
              </div>
              <div>
                <small>
                  {t.hostingNext} · {account.next}
                </small>
                <strong>{renewal ? renewal.code : t.hostingEnds}</strong>
                {renewal && (
                  <small>
                    {price(renewal)} · {t.hostingUsage} ≤ {renewal.monthlyEvents}
                  </small>
                )}
              </div>
            </div>
            {(account.status !== "active" || full) && (
              <div role="status" className="work-connection">
                {account.status !== "active" ? t.hostingBlocked : t.hostingLimit}
              </div>
            )}
            <p>{t.hostingHelp}</p>
          </section>
          {collection && (
            <section className="work-card hosting-pay">
              <div className="work-row">
                <h2>{t.hostingAuto}</h2>
                <span className="hosting-state" data-status="open">
                  {t.hostingSandbox}
                </span>
              </div>
              <strong>
                {collection.enabled ? t.hostingOn : t.hostingManual}
                {collection.last4 && " · •••• " + collection.last4}
              </strong>
              {collection.approvedAt && <small>{date.format(collection.approvedAt)} UTC</small>}
              <p>{t.hostingAutoHelp}</p>
              {collection.pending &&
                (collection.canApprove && plan ? (
                  <label className="hosting-consent">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={consent}
                      onChange={(e) => setApproval(e.target.checked ? collection.revision : "")}
                    />
                    <span>
                      <strong>•••• {collection.pendingLast4}</strong>{" "}
                      {t.hostingConsent.replace("{amount}", price(plan)).replace("{period}", account.period)}
                    </span>
                  </label>
                ) : (
                  <p>{t.hostingStale}</p>
                ))}
              <div className="work-group">
                {collection.pending ? (
                  <>
                    {collection.canApprove && (
                      <button
                        className="work-primary"
                        disabled={busy || !consent}
                        onClick={() => act("approve")}
                      >
                        {t.hostingApprove}
                      </button>
                    )}
                    <button disabled={busy} onClick={() => act("discard")}>
                      {t.cancel}
                    </button>
                  </>
                ) : (
                  collection.eligible && (
                    <button className="work-primary" disabled={busy} onClick={() => act("setup")}>
                      {collection.enabled ? t.hostingReplace : t.hostingAdd}
                    </button>
                  )
                )}
                {collection.enabled && (
                  <button className="work-danger" disabled={busy} onClick={() => act("withdraw")}>
                    {t.hostingWithdraw}
                  </button>
                )}
                {Object.keys(collection.invoices).length > 0 && (
                  <button disabled={busy} onClick={() => act("sync")}>
                    {t.hostingCheck}
                  </button>
                )}
              </div>
              {error && (
                <p role="alert" className="work-error">
                  {t.hostingActionFailed}
                </p>
              )}
            </section>
          )}
          <section className="work-card">
            <h2>{t.hostingInvoices}</h2>
            <ul>
              {account.invoices
                .slice()
                .reverse()
                .map((invoice) => (
                  <li key={invoice.id}>
                    <div>
                      <strong>
                        {invoice.period} · {invoice.code}
                      </strong>
                      <small>{invoice.id}</small>
                    </div>
                    <div>
                      <strong>{price(invoice)}</strong>
                      <small>
                        {t.hostingDue} {date.format(invoice.dueAt)} UTC
                      </small>
                    </div>
                    {collection?.invoices[invoice.id]?.refund !== "refunded" && (
                      <span className="hosting-state" data-status={invoice.status}>
                        {status[invoice.status]}
                      </span>
                    )}
                    {collection?.invoices[invoice.id] && (
                      <InvoicePayment
                        payment={collection.invoices[invoice.id]!}
                        busy={busy}
                        canPay={collection.enabled && invoice.period === account.period}
                        amount={(n) => price({ amountMinor: n, currency: invoice.currency })}
                        act={(action) => act(action, invoice.id)}
                      />
                    )}
                  </li>
                ))}
            </ul>
          </section>
        </>
      )}
    </main>
  );
}

function InvoicePayment({
  payment,
  canPay,
  busy,
  amount,
  act
}: {
  payment: Payment;
  canPay: boolean;
  busy: boolean;
  amount: (n: number) => string;
  act: (action: string) => void;
}) {
  const { t } = useOperations();
  const [confirm, setConfirm] = useState(false);
  const { refund, refundedMinor, dispute, collection } = payment;
  const refunds = {
    requested: t.hostingRequested,
    submitting: t.hostingRefundPending,
    pending: t.hostingRefundPending,
    partial: t.hostingPartial,
    refunded: t.hostingRefunded,
    failed: t.hostingRefundFailed
  };
  const disputes = {
    unverified: t.hostingDisputeCheck,
    needs_response: t.hostingDispute,
    under_review: t.hostingReview,
    won: t.hostingWon,
    lost: t.hostingLost,
    closed: t.hostingClosed
  };
  const requestable =
    collection === "paid" && !refund && (!dispute || dispute === "won" || dispute === "closed");
  if (collection === "released") return null;
  return (
    <div className="work-group hosting-payment">
      {refund && (
        <strong>
          {refunds[refund]}
          {refundedMinor ? " · " + amount(refundedMinor) : ""}
        </strong>
      )}
      {dispute && <strong>{disputes[dispute]}</strong>}
      {collection === "action_required" && (
        <>
          <strong>{t.hostingAction}</strong>
          {(!canPay || !payment.canAuthenticate) && <span>{t.hostingContact}</span>}
          {canPay && payment.canAuthenticate && (
            <button className="work-primary" disabled={busy} onClick={() => act("authenticate")}>
              {t.hostingVerify}
            </button>
          )}
        </>
      )}
      {collection === "failed" && (
        <>
          <strong>{t.hostingDeclined}</strong>
          {canPay && (
            <button disabled={busy} onClick={() => act("retry")}>
              {t.hostingRetry}
            </button>
          )}
        </>
      )}
      {(collection === "draft" || collection === "submitted") && <strong>{t.hostingProcessing}</strong>}
      {requestable &&
        (confirm ? (
          <>
            <button disabled={busy} className="work-primary" onClick={() => act("request-refund")}>
              {t.hostingSubmitRefund}
            </button>
            <button disabled={busy} onClick={() => setConfirm(false)}>
              {t.cancel}
            </button>
          </>
        ) : (
          <button disabled={busy} onClick={() => setConfirm(true)}>
            {t.hostingAskRefund}
          </button>
        ))}
    </div>
  );
}
