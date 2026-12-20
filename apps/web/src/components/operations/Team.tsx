import { useOperations, displayError } from "./language";
import { useCallback, useEffect, useState } from "react";
import { can, type SiteConfig } from "@ihatestubhub/core";
import { api, request, type EventRecord, type IdentityRecord } from "@/lib/api";
import { DeviceCheck } from "./DeviceCheck";
import { CreateEvent } from "./CreateEvent";
import { FairTicketingConsole } from "../FairTicketingConsole";

type Report = {
  id: string;
  assignmentId: string;
  deviceId: string;
  pending: number;
  revision: number;
  lastSeen: string;
  reviewed: boolean;
  conflicts: { ticketId: string; reason: string; scannedAtUnixSec: number }[];
};
type Grant = {
  id: string;
  eventId: string;
  gateId: string;
  event: string;
  email: string;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
};

export function Team({
  admin,
  identity,
  config
}: {
  admin: boolean;
  identity: IdentityRecord;
  config: SiteConfig;
}) {
  const { locale, t } = useOperations();
  const [list, setList] = useState<Grant[]>([]);
  const [reports, setReports] = useState<Report[]>([]);
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [lane, setLane] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState("");
  const [link, setLink] = useState("");
  const route = admin ? "/api/organizer/staff" : "/api/staff/assignments";
  const reload = useCallback(async () => {
    const [grants, catalog] = await Promise.all([
      request<{ assignments: Grant[]; reports?: Report[] }>(route),
      api.listEvents()
    ]);
    setList(grants.assignments);
    setReports(grants.reports ?? []);
    setEvents(catalog.events);
  }, [route]);
  useEffect(() => {
    setLink(window.location.origin + "/staff");
    void reload()
      .catch((e) => setError(displayError(t, e)))
      .finally(() => setLoading(false));
  }, [reload]);

  async function change(path: string, body: object, message: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request(path, { method: "POST", body: JSON.stringify(body) });
      setConfirm("");
      setNotice(message);
      await reload();
    } catch (e) {
      setError(displayError(t, e));
    } finally {
      setBusy(false);
    }
  }

  const selected = list.find((s) => s.id === lane && s.acceptedAt && !s.revokedAt);
  const event = events.find((e) => e.id === selected?.eventId);
  if (selected && event && !admin)
    return (
      <div className="work-lane">
        <div className="work-row">
          <button
            onClick={() => {
              setLane("");
              void reload().catch((e) => setError(displayError(t, e)));
            }}
          >
            {t.allGates}
          </button>
          <strong>
            {event.name} · {selected.gateId}
          </strong>
        </div>
        <FairTicketingConsole
          key={selected.id}
          lane={{
            id: selected.id,
            staff: identity,
            event,
            gateId: selected.gateId,
            messages: t,
            errorFor: (e) => displayError(t, e)
          }}
          initialEvent={null}
          initialLocale={locale}
          config={config}
        />
      </div>
    );

  return (
    <section className="work-team">
      <div className="work-row">
        <h1>{admin ? t.team : t.yourAssignments}</h1>
        <div className="work-group">
          <DeviceCheck />
          <button
            disabled={busy}
            onClick={() => {
              setError("");
              void reload().catch((e) => setError(displayError(t, e)));
            }}
          >
            {t.refresh}
          </button>
        </div>
      </div>
      {admin && can(identity.role, "events") && (
        <CreateEvent initialCurrency={config.site.currency} onCreated={reload} />
      )}
      {admin && (
        <form
          className="work-card"
          onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const body = Object.fromEntries(new FormData(form));
            void change(route, body, t.invited);
          }}
        >
          <h2>{t.inviteStaff}</h2>
          <p>{t.assignmentHint}</p>
          <div className="work-invite">
            <label>
              {t.staffEmail}
              <input name="email" type="email" autoComplete="off" required />
            </label>
            <label>
              {t.event}
              <select name="eventId" required>
                {events.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t.gate}
              <input name="gateId" placeholder="NORTH-03" maxLength={64} required />
            </label>
            <button className="work-primary" disabled={!events.length || busy}>
              {t.invite}
            </button>
          </div>
          <label>
            {t.link}
            <input readOnly value={link} onFocus={(e) => e.target.select()} />
          </label>
          <small>{t.linkHelp}</small>
        </form>
      )}
      {admin && reports.length > 0 && (
        <div className="work-card">
          <h2>{t.reports.replace("{count}", String(reports.filter((r) => r.pending > 0).length))}</h2>
          <p>{t.reportHint}</p>
          {reports.map((report) => {
            const grant = list.find((s) => s.id === report.assignmentId);
            const stale = Date.now() - Date.parse(report.lastSeen) > 90000;
            return (
              <div key={report.id} className="work-report">
                <strong>
                  {grant?.event} · {grant?.gateId} · {t.device} {report.deviceId.slice(0, 6)}
                </strong>
                <p>
                  {t.queued.replace("{count}", String(report.pending))} · {stale ? t.lastSeen : t.reported}{" "}
                  {new Date(report.lastSeen).toLocaleString(locale)}
                </p>
                {report.conflicts.length > 0 && (
                  <>
                    {report.conflicts.map((item) => (
                      <p key={item.ticketId}>
                        {item.ticketId} · {item.reason} ·{" "}
                        {new Date(item.scannedAtUnixSec * 1000).toLocaleString(locale)}
                      </p>
                    ))}
                    {report.reviewed ? (
                      <b>{t.reviewWait}</b>
                    ) : (
                      <details>
                        <summary>{t.review}</summary>
                        <p>{t.reviewHint}</p>
                        <button
                          disabled={busy}
                          onClick={() =>
                            change(
                              "/api/organizer/reports/" + report.id + "/review",
                              { revision: report.revision },
                              t.reviewed
                            )
                          }
                        >
                          {t.acknowledge}
                        </button>
                      </details>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
      {notice && (
        <p className="work-success" role="status">
          {notice}
        </p>
      )}
      {error && (
        <div className="work-error" role="alert">
          {error}
        </div>
      )}
      <div className="work-card">
        {admin && <h2>{t.assignments}</h2>}
        {loading ? (
          t.loading
        ) : !list.length ? (
          <p>{t.none}</p>
        ) : (
          list.map((s) => {
            const state = s.revokedAt
              ? "revoked"
              : s.acceptedAt
                ? "active"
                : Date.parse(s.expiresAt) <= Date.now()
                  ? "expired"
                  : "pending";
            return (
              <div className="work-grant" key={s.id}>
                <div>
                  <strong>
                    {s.event} · {s.gateId}
                  </strong>
                  <p>{admin ? s.email : state === "pending" ? t.acceptHint : t.staffAccess}</p>
                </div>
                <span className={"work-state state-" + state.toLowerCase()}>{t[state]}</span>
                {admin &&
                  !s.revokedAt &&
                  (confirm === s.id ? (
                    <div>
                      <button disabled={busy} onClick={() => setConfirm("")}>
                        {t.cancel}
                      </button>
                      <button
                        className="work-danger"
                        disabled={busy}
                        onClick={() => change(route + "/" + s.id + "/revoke", {}, t.revokedNotice)}
                      >
                        {t.confirmRevoke}
                      </button>
                    </div>
                  ) : (
                    <button disabled={busy} onClick={() => setConfirm(s.id)}>
                      {t.revoke}
                    </button>
                  ))}
                {!admin && state === "pending" && (
                  <button
                    disabled={busy}
                    onClick={() => change(route + "/" + s.id + "/accept", {}, t.accepted)}
                  >
                    {t.accept}
                  </button>
                )}
                {!admin && state === "active" && (
                  <button className="work-primary" disabled={busy} onClick={() => setLane(s.id)}>
                    {t.openScanner}
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
