import { useCallback, useEffect, useState } from "react";
import type { SiteConfig } from "@ihatestubhub/core";
import { api, request, type EventRecord, type IdentityRecord } from "@/lib/api";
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
      .catch((e) => setError(e.message))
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
      setError((e as Error).message);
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
              void reload().catch((e) => setError(e.message));
            }}
          >
            All gates
          </button>
          <strong>
            {event.name} · {selected.gateId}
          </strong>
        </div>
        <FairTicketingConsole
          key={selected.id}
          lane={{ id: selected.id, staff: identity, event, gateId: selected.gateId }}
          initialEvent={null}
          initialLocale={config.site.locale}
          config={config}
        />
      </div>
    );

  return (
    <section className="work-team">
      <div className="work-row">
        <h1>{admin ? "Gate team" : "Your assignments"}</h1>
        <button
          disabled={busy}
          onClick={() => {
            setError("");
            void reload().catch((e) => setError(e.message));
          }}
        >
          Refresh
        </button>
      </div>
      {admin && <CreateEvent onCreated={reload} />}
      {admin && (
        <form
          className="work-card"
          onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const body = Object.fromEntries(new FormData(form));
            void change(
              route,
              body,
              "Invitation created. Share the staff link privately with the invited employee."
            );
          }}
        >
          <h2>Invite gate staff</h2>
          <p>Give one work address access to one gate. The employee has 48 hours to accept.</p>
          <div className="work-invite">
            <label>
              Staff email
              <input name="email" type="email" autoComplete="off" required />
            </label>
            <label>
              Event
              <select name="eventId" required>
                {events.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Gate ID
              <input name="gateId" placeholder="NORTH-03" maxLength={64} required />
            </label>
            <button className="work-primary" disabled={!events.length || busy}>
              Create invitation
            </button>
          </div>
          <label>
            Staff sign-in link
            <input readOnly value={link} onFocus={(e) => e.target.select()} />
          </label>
          <small>
            Send this link yourself. Employees sign in with a one-time code. Use a separate address from a fan
            or organizer account.
          </small>
        </form>
      )}
      {admin && reports.length > 0 && (
        <div className="work-card">
          <h2>Scanner reports · {reports.filter((r) => r.pending > 0).length} with outstanding scans</h2>
          <p>
            Latest reports per gate and device. Offline devices may have further scans. Refresh after
            reconnecting.
          </p>
          {reports.map((report) => {
            const grant = list.find((s) => s.id === report.assignmentId);
            const stale = Date.now() - Date.parse(report.lastSeen) > 90000;
            return (
              <div key={report.id} className="work-report">
                <strong>
                  {grant?.event} · {grant?.gateId} · Device {report.deviceId.slice(0, 6)}
                </strong>
                <p>
                  {report.pending} queued · {stale ? "Last seen" : "Reported"}{" "}
                  {new Date(report.lastSeen).toLocaleString()}
                </p>
                {report.conflicts.length > 0 && (
                  <>
                    {report.conflicts.map((item) => (
                      <p key={item.ticketId}>
                        {item.ticketId} · {item.reason} ·{" "}
                        {new Date(item.scannedAtUnixSec * 1000).toLocaleString()}
                      </p>
                    ))}
                    {report.reviewed ? (
                      <b>Reviewed. Waiting for the device to reconnect.</b>
                    ) : (
                      <details>
                        <summary>Review conflicts</summary>
                        <p>
                          Check the original entry with the gate lead. Acknowledging clears these rejected
                          records when the scanner reconnects. It does not grant admission.
                        </p>
                        <button
                          disabled={busy}
                          onClick={() =>
                            change(
                              "/api/organizer/reports/" + report.id + "/review",
                              { revision: report.revision },
                              "Review recorded in the audit trail."
                            )
                          }
                        >
                          Acknowledge rejected scans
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
        {admin && <h2>Assignments</h2>}
        {loading ? (
          "Loading…"
        ) : !list.length ? (
          <p>No assignments yet.</p>
        ) : (
          list.map((s) => {
            const state = s.revokedAt
              ? "Revoked"
              : s.acceptedAt
                ? "Active"
                : Date.parse(s.expiresAt) <= Date.now()
                  ? "Expired"
                  : "Pending";
            return (
              <div className="work-grant" key={s.id}>
                <div>
                  <strong>
                    {s.event} · {s.gateId}
                  </strong>
                  <p>
                    {admin ? s.email : state === "Pending" ? "Accept to start scanning." : "Staff access"}
                  </p>
                </div>
                <span className={"work-state state-" + state.toLowerCase()}>{state}</span>
                {admin &&
                  !s.revokedAt &&
                  (confirm === s.id ? (
                    <div>
                      <button disabled={busy} onClick={() => setConfirm("")}>
                        Cancel
                      </button>
                      <button
                        className="work-danger"
                        disabled={busy}
                        onClick={() =>
                          change(route + "/" + s.id + "/revoke", {}, "Online gate access revoked.")
                        }
                      >
                        Confirm revoke
                      </button>
                    </div>
                  ) : (
                    <button disabled={busy} onClick={() => setConfirm(s.id)}>
                      Revoke
                    </button>
                  ))}
                {!admin && state === "Pending" && (
                  <button
                    disabled={busy}
                    onClick={() => change(route + "/" + s.id + "/accept", {}, "Invitation accepted.")}
                  >
                    Accept invitation
                  </button>
                )}
                {!admin && state === "Active" && (
                  <button className="work-primary" disabled={busy} onClick={() => setLane(s.id)}>
                    Open scanner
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
