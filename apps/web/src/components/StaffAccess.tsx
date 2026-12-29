"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AccessDenied, type Api, type EventRecord, type GateAssignment, type StaffAssignment } from "@/lib/api";
import type { UiStrings } from "@/lib/i18n";
import { ShieldIcon } from "./Icons";

interface AccessProps {
  t: UiStrings;
  api: Api;
  events: EventRecord[];
  busy: boolean;
  refresh: () => Promise<void>;
}

export function MyAssignments({
  t, api, events, busy, refresh, assignments, failed
}: AccessProps & { assignments: GateAssignment[]; failed: boolean }) {
  const [accepting, setAccepting] = useState(false);
  const [error, setError] = useState(false);
  if (!assignments.length && !failed && !error) return null;

  async function accept(id: string) {
    setAccepting(true);
    setError(false);
    try {
      await api.acceptInvitation(id);
    } catch {
      setError(true);
    } finally {
      await refresh();
      setAccepting(false);
    }
  }

  return (
    <section className="navy-cap-card access-panel">
      <h2 className="navy-cap-header">{t.assignmentsTitle}<ShieldIcon size={20} /></h2>
      {assignments.map(row => (
        <div key={row.id} className="account-row">
          <div>
            <strong>{events.find(event => event.id === row.eventId)?.name} · {row.gateId}</strong>
            {row.status === "PENDING" && <p className="access-note">
              {t.expires} {new Date(row.expiresAt).toLocaleString(t.intlLocale)}
            </p>}
          </div>
          {row.status === "ACTIVE" ? <span className="tag-pill green">{t.active}</span> :
            <button type="button" className="pill-btn sm navy" disabled={busy || accepting}
              onClick={() => void accept(row.id)}>{t.acceptInvitation}</button>}
        </div>
      ))}
      {(failed || error) && <div className="account-row">
        <p role="alert">{failed ? t.refreshFailed : t.invitationUnavailable}</p>
        <button className="pill-btn sm white" onClick={() => { setError(false); void refresh(); }}>
          {t.retry}
        </button>
      </div>}
    </section>
  );
}

interface ManagerProps extends AccessProps {
  canInvite: boolean;
}

export function StaffManager({ t, api, events, busy, refresh, canInvite }: ManagerProps) {
  const [selected, setSelected] = useState("");
  const eventId = events.some(e => e.id === selected) ? selected : events[0]?.id;
  return (
    <section className="navy-cap-card access-panel">
      <h2 className="navy-cap-header">{t.staff}<ShieldIcon size={20} /></h2>
      {!eventId ? <p className="card-padded">{t.noEvents}</p> :
        <EventStaff key={eventId} t={t} api={api} events={events} eventId={eventId}
          onSelect={setSelected} canInvite={canInvite} busy={busy} refresh={refresh} />}
    </section>
  );
}

function EventStaff({
  t, api, busy, refresh, events, eventId, onSelect, canInvite
}: ManagerProps & { eventId: string; onSelect: (id: string) => void }) {
  const [email, setEmail] = useState("");
  const [gate, setGate] = useState("");
  const [rows, setRows] = useState<StaffAssignment[]>([]);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState("");
  const version = useRef(0);
  const locked = busy || working;

  const reload = useCallback(async () => {
    const request = ++version.current;
    try {
      const result = await api.listStaff(eventId);
      if (request !== version.current) return;
      setRows(result.assignments);
      setFailed(false);
    } catch (error) {
      if (request !== version.current) return;
      if (error instanceof AccessDenied) setRows([]);
      setFailed(true);
    }
  }, [api, eventId]);

  useEffect(() => {
    function update() {
      if (!document.hidden && navigator.onLine) void reload();
    }
    void reload();
    const timer = setInterval(update, 15_000);
    window.addEventListener("focus", update);
    return () => {
      version.current++;
      clearInterval(timer);
      window.removeEventListener("focus", update);
    };
  }, [reload]);

  async function updateStaff(revokeId?: string) {
    if (locked || (!revokeId && !canInvite)) return;
    setWorking(true);
    setMessage("");
    try {
      if (revokeId) {
        await api.revokeStaff(eventId, revokeId);
        setMessage(t.accessRevoked);
      } else {
        await api.inviteStaff(eventId, email.trim(), gate.trim());
        setEmail("");
        setMessage(t.invited);
      }
    } catch {
      setMessage(t.actionFailed);
    } finally {
      setConfirm(null);
      await Promise.all([reload(), refresh()]);
      setWorking(false);
    }
  }

  const labels = { PENDING: t.invitePending, ACTIVE: t.active, EXPIRED: t.expired, REVOKED: t.accessRevoked };
  return (
    <>
      <form className="card-padded access-form access-grid" onSubmit={e => {
        e.preventDefault();
        void updateStaff();
      }}>
        <label>{t.staffEvent}
          <select className="field-select" value={eventId} disabled={locked}
            onChange={e => onSelect(e.target.value)}>
            {events.map(event => <option key={event.id} value={event.id}>{event.name}</option>)}
          </select>
        </label>
        <label>{t.staffEmail}
          <input className="field-input" type="email" autoComplete="off" maxLength={254} required
            disabled={locked || !canInvite} value={email} onChange={e => setEmail(e.target.value)} />
        </label>
        <label>{t.assignedGate}
          <input className="field-input" autoComplete="off" maxLength={40} required pattern={"[A-Z0-9_\\-]{1,40}"}
            placeholder="GATE-1" disabled={locked || !canInvite} value={gate} onChange={e => setGate(e.target.value.toUpperCase())} />
        </label>
        <button className="pill-btn navy" type="submit" disabled={locked || !canInvite || !email.trim() || !gate.trim()}>
          {t.inviteStaff}
        </button>
      </form>
      {!canInvite && <p className="account-row" role="status">{t.mailUnavailable}</p>}
      {message && <p className="account-row" role="status">{message}</p>}
      {failed && <div className="account-row">
        <p role="alert">{t.refreshFailed}</p>
        <button className="pill-btn sm white" onClick={() => void reload()}>{t.retry}</button>
      </div>}
      {rows.map(row => (
        <div className="account-row" key={row.id}>
          <div>
            <strong>{row.email} · {row.gateId}</strong>
            {row.status === "PENDING" && <p className="access-note">
              {t.expires} {new Date(row.expiresAt).toLocaleString(t.intlLocale)}
            </p>}
          </div>
          <div className="row-wrap">
            <span className={`tag-pill ${row.status === "ACTIVE" ? "green" : "gold"}`}>{labels[row.status]}</span>
            {(row.status === "PENDING" || row.status === "ACTIVE") && (confirm === row.id ? (
              <>
                <button className="pill-btn sm danger" disabled={locked} onClick={() => void updateStaff(row.id)}>
                  {t.confirmRevoke}
                </button>
                <button className="pill-btn sm white" disabled={locked} onClick={() => setConfirm(null)}>
                  {t.closeBtn}
                </button>
              </>
            ) : <button className="pill-btn sm danger-soft" disabled={locked}
              onClick={() => setConfirm(row.id)}>{t.revokeAccess}</button>)}
          </div>
        </div>
      ))}
    </>
  );
}
