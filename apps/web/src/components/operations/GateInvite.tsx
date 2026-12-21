import { useEffect, useState } from "react";
import type { EventRecord } from "@/lib/api";
import { useOperations } from "./language";

export function StaffLink() {
  const { t } = useOperations();
  const [link, setLink] = useState("");
  useEffect(() => {
    setLink(window.location.origin + "/staff");
  }, []);
  return (
    <>
      <label>
        {t.link}
        <input readOnly value={link} onFocus={(e) => e.target.select()} />
      </label>
      <small>{t.linkHelp}</small>
    </>
  );
}

export function GateInvite({
  events,
  eventId,
  busy,
  invite
}: {
  events: EventRecord[];
  eventId?: string;
  busy: boolean;
  invite: (body: Record<string, FormDataEntryValue>) => void;
}) {
  const { t } = useOperations();
  return (
    <form
      className="work-card"
      onSubmit={(e) => {
        e.preventDefault();
        invite(Object.fromEntries(new FormData(e.currentTarget)));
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
          <select name="eventId" required defaultValue={eventId}>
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
      <StaffLink />
    </form>
  );
}
