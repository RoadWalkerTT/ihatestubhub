import { useEffect, useState } from "react";
import { formatMinorUnits, type HostingSummary } from "@ihatestubhub/core";
import { request } from "@/lib/api";
import { useOperations } from "./language";

export function useHosting(owner?: string) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    owner: string;
    revision: number;
    hosting?: HostingSummary | null;
  }>();
  useEffect(() => {
    if (!owner) {
      setResult(undefined);
      return;
    }
    const controller = new AbortController();
    request<{ hosting: HostingSummary | null }>("/api/organizer/hosting", { signal: controller.signal })
      .then(({ hosting }) => {
        if (!controller.signal.aborted) setResult({ owner, revision, hosting });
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

export function Hosting({ account, busy, refresh }: ReturnType<typeof useHosting>) {
  const { locale, t } = useOperations();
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
                    <span className="hosting-state" data-status={invoice.status}>
                      {status[invoice.status]}
                    </span>
                  </li>
                ))}
            </ul>
          </section>
        </>
      )}
    </main>
  );
}
