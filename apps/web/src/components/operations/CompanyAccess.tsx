import { useEffect, useState } from "react";
import { teamRoles, type MemberRole, type TeamMember, type TeamRole } from "@ihatestubhub/core";
import { request } from "@/lib/api";
import { displayError, useOperations } from "./language";

const endpoint = "/api/organizer/members";
const descriptions = {
  SITE_DESIGNER: "draftHelp",
  EVENT_MANAGER: "eventHelp",
  GATE_SUPERVISOR: "gateHelp",
  FINANCE: "financeHelp"
} as const;

export function CompanyAccess() {
  const { t } = useOperations();
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<TeamRole>(teamRoles[0]);
  const [editing, setEditing] = useState<{ id: string; role: MemberRole }>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<unknown>();
  const [saved, setSaved] = useState(false);

  async function load() {
    setBusy(true);
    setSaved(false);
    setEditing(undefined);
    setError(undefined);
    try {
      const result = await request<{ members: TeamMember[] }>(endpoint);
      setMembers(result.members);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void load();
  }, []);

  async function save(member?: TeamMember) {
    setBusy(true);
    setSaved(false);
    setError(undefined);
    try {
      const result = await request<TeamMember>(member ? endpoint + "/" + member.id : endpoint, {
        method: "POST",
        body: JSON.stringify(
          member ? { role: editing?.role, revision: member.revision } : { email: email.trim(), role }
        )
      });
      setMembers((current) =>
        [result, ...current.filter((m) => m.id !== result.id)].sort((a, b) => a.email.localeCompare(b.email))
      );
      if (!member) setEmail("");
      setEditing(undefined);
      setSaved(true);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  const options = teamRoles.map((key) => (
    <option key={key} value={key}>
      {t[key]}
    </option>
  ));
  return (
    <main className="work-team">
      <div className="work-row">
        <h1>{t.teamAccess}</h1>
        <button disabled={busy} onClick={load}>
          {t.refresh}
        </button>
      </div>
      <form
        className="work-card"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <p>{t.accessHelp}</p>
        <div className="work-member-fields">
          <label>
            {t.email}
            <input
              type="email"
              required
              autoComplete="off"
              value={email}
              disabled={busy}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          <label>
            {t.role}
            <select disabled={busy} value={role} onChange={(e) => setRole(e.target.value as TeamRole)}>
              {options}
            </select>
          </label>
          <button className="work-primary" disabled={busy || !!editing}>
            {t.addMember}
          </button>
        </div>
        <small>{t[descriptions[role]]}</small>
        <label>
          {t.organizerLink}
          <input
            readOnly
            onFocus={(e) => e.target.select()}
            value={new URL("/organizer", window.location.origin).href}
          />
        </label>
      </form>
      {!!error && (
        <div className="work-error" role="alert">
          {displayError(t, error)}
        </div>
      )}
      {saved && (
        <div className="work-success" role="status">
          {t.accessSaved}
        </div>
      )}
      <section className="work-card">
        <h2>{t.memberList}</h2>
        {members.length === 0 && !error && <p>{busy ? t.loading : t.noMembers}</p>}
        {members.map((member) => (
          <div className="work-fields" key={member.id}>
            <div className="work-grant">
              <div>
                <strong>{member.email}</strong>
              </div>
              <span className={member.role === "INACTIVE" ? "work-state" : "work-state state-active"}>
                {t[member.role]}
              </span>
              <button
                disabled={busy || !!editing}
                onClick={() => {
                  setSaved(false);
                  setError(undefined);
                  setEditing(member);
                }}
              >
                {t.editAccess}
              </button>
            </div>
            {editing?.id === member.id && (
              <form
                className="work-fields"
                onSubmit={(e) => {
                  e.preventDefault();
                  void save(member);
                }}
              >
                <label>
                  {t.newRole}
                  <select
                    value={editing.role}
                    disabled={busy}
                    onChange={(e) => setEditing({ ...editing, role: e.target.value as MemberRole })}
                  >
                    {options}
                    <option value="INACTIVE">
                      {member.role === "INACTIVE" ? t.INACTIVE : t.removeAccess}
                    </option>
                  </select>
                </label>
                {editing.role !== "INACTIVE" && <p>{t[descriptions[editing.role]]}</p>}
                <small>{t.accessWarning}</small>
                <div className="work-group">
                  <button type="button" disabled={busy} onClick={() => setEditing(undefined)}>
                    {t.cancel}
                  </button>
                  <button
                    className={editing.role === "INACTIVE" ? "work-danger" : "work-primary"}
                    disabled={busy || editing.role === member.role}
                  >
                    {t.confirmAccess}
                  </button>
                </div>
              </form>
            )}
          </div>
        ))}
      </section>
    </main>
  );
}
