import { useState } from "react";
import type { SiteConfig } from "@ihatestubhub/core";
import { messagesFor } from "@/lib/operations-messages";
import { request, type EventRecord } from "@/lib/api";
import { useOperations, displayError } from "./language";
import { CreateEvent } from "./CreateEvent";
import { GateInvite, StaffLink } from "./GateInvite";

const templates = {
  music: { primary: "#211957", accent: "#ff9d98", font: "system", borderRadius: 18 },
  arts: { primary: "#650e23", accent: "#ffbd57", font: "serif", borderRadius: 4 },
  community: { primary: "#005354", accent: "#ffcd43", font: "rounded", borderRadius: 26 }
} as const;
type Template = keyof typeof templates;
const designs = Object.keys(templates) as Template[];

function applyTemplate(config: SiteConfig, name: Template, title: string): SiteConfig {
  const copy = messagesFor(config.site.locale);
  return {
    ...config,
    site: { ...config.site, title },
    theme: templates[name],
    home: {
      banner: `/templates/${name}.svg`,
      kicker: copy[`${name}Template`],
      heading: copy[`${name}Heading`],
      subtitle: copy[`${name}Intro`],
      sections: name === "arts" ? ["hero", "trust", "events"] : ["hero", "events", "trust"]
    }
  };
}

// Keep only the public event ID for this tab, never a staff address or invitation.
const pendingEvent = "fairfirst.workspace.pendingEvent";
export function rememberEvent(id?: string) {
  try {
    if (id) sessionStorage.setItem(pendingEvent, id);
    else sessionStorage.removeItem(pendingEvent);
  } catch {
    // The guide still works if browser storage is disabled.
  }
}

export function resumeEvent(events: EventRecord[]) {
  try {
    const id = sessionStorage.getItem(pendingEvent);
    return events.find((event) => event.id === id)?.id;
  } catch {
    return undefined;
  }
}

export type GuideStep = "templates" | "edit" | "event" | "gate";

function Steps({ step, complete = false }: { step: GuideStep; complete?: boolean }) {
  const { t } = useOperations();
  const current = step === "gate" ? 2 : step === "event" ? 1 : 0;
  return (
    <ol className="guide-progress" aria-label={t.getStarted}>
      {[t.websiteStep, t.eventStep, t.team].map((label, index) => (
        <li
          key={index}
          aria-current={index === current && !complete ? "step" : undefined}
          className={index <= current ? "reached" : undefined}
        >
          <span>{index < current || complete ? "✓" : index + 1}</span>
          {label}
        </li>
      ))}
    </ol>
  );
}

export function TemplatePicker({
  config,
  confirmChange,
  onApply,
  onKeep
}: {
  config: SiteConfig;
  confirmChange: boolean;
  onApply: (config: SiteConfig) => void;
  onKeep: (title: string) => void;
}) {
  const { t } = useOperations();
  const [design, setDesign] = useState<Template>(
    () => designs.find((name) => config.home.banner === `/templates/${name}.svg`) ?? "music"
  );
  const [title, setTitle] = useState(config.site.title ?? "");
  return (
    <main className="guide">
      <Steps step="templates" />
      <form
        className="work-card guide-chooser"
        onSubmit={(e) => {
          e.preventDefault();
          if (!title.trim() || (confirmChange && !window.confirm(t.replaceDesign))) return;
          onApply(applyTemplate(config, design, title.trim()));
        }}
      >
        <div>
          <h1 id="choose-template">{t.chooseTemplate}</h1>
          <p>{t.templateHint}</p>
        </div>
        <div role="radiogroup" aria-labelledby="choose-template" className="guide-options">
          {designs.map((name) => (
            <label key={name} className="guide-design">
              <img src={`/templates/${name}.svg`} width={450} height={216} alt="" />
              <span>
                <input
                  type="radio"
                  name="template"
                  value={name}
                  checked={name === design}
                  onChange={() => setDesign(name)}
                />
                <strong>{t[`${name}Template`]}</strong>
                <small>{t[`${name}Audience`]}</small>
              </span>
            </label>
          ))}
        </div>
        <label className="guide-title">
          {t.websiteName}
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
            pattern={".*\\S.*"}
            maxLength={55}
            placeholder={t.organization}
          />
        </label>
        <div className="work-row guide-actions">
          <button type="button" className="guide-skip" onClick={() => onKeep(title.trim())}>
            {t.keepDesign}
          </button>
          <button className="work-primary">
            {t.openEditor} <span aria-hidden="true">→</span>
          </button>
        </div>
      </form>
    </main>
  );
}

export function FirstEvent({
  live,
  events,
  onCreated,
  onStep
}: {
  live: SiteConfig;
  events: EventRecord[];
  onCreated: (event: EventRecord) => void;
  onStep: (step: GuideStep) => void;
}) {
  const { t } = useOperations();
  const [useDirect, setUseDirect] = useState(false);
  const canSell = live.features.marketplace && live.features.wallet;
  const missing = (["marketplace", "lottery"] as const)
    .filter((feature) => !live.features[feature])
    .map((feature) => t[feature]);
  return (
    <main className="guide">
      <Steps step="event" />
      {missing.length && !(useDirect && canSell) ? (
        <section className="work-card">
          <h2>{t.hiddenListing}</h2>
          <p>{t.enableListing.replace("{region}", t.region).replace("{features}", missing.join(" · "))}</p>
          {canSell && <button onClick={() => setUseDirect(true)}>{t.directSale}</button>}
        </section>
      ) : (
        <CreateEvent
          free
          expanded
          directAvailable={canSell}
          directOnly={useDirect && canSell}
          existingEvents={events}
          initialCurrency={live.site.currency}
          onCreated={async (event) => onCreated(event)}
        />
      )}
      <div className="work-row guide-links">
        <button onClick={() => onStep("edit")}>← {t.editor}</button>
        {events.length > 0 && <button onClick={() => onStep("gate")}>{t.useEvent} →</button>}
      </div>
    </main>
  );
}

export function FirstGate({
  events,
  eventId,
  onTeam,
  onBack
}: {
  events: EventRecord[];
  eventId?: string;
  onTeam: () => void;
  onBack: () => void;
}) {
  const { t } = useOperations();
  const [invited, setInvited] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function invite(body: Record<string, FormDataEntryValue>) {
    setBusy(true);
    setError("");
    try {
      await request("/api/organizer/staff", { method: "POST", body: JSON.stringify(body) });
      rememberEvent();
      setInvited(String(body.eventId));
    } catch (err) {
      setError(displayError(t, err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="guide">
      <Steps step="gate" complete={!!invited} />
      {invited ? (
        <section className="work-card">
          <h1>{t.inviteReady}</h1>
          <p role="status">
            {events.find((event) => event.id === invited)?.name} · {t.shareStaff}
          </p>
          <StaffLink />
        </section>
      ) : (
        <>
          {eventId && (
            <div className="work-success work-row guide-published">
              <div>
                <strong role="status">{t.eventLive} · {events.find((event) => event.id === eventId)?.name}</strong>
                <p>{t.gateLater}</p>
              </div>
              <a href="/" target="_blank" rel="noreferrer">{t.viewLive}</a>
            </div>
          )}
          <GateInvite events={events} eventId={eventId} busy={busy} invite={invite} />
        </>
      )}
      {error && (
        <p className="work-error" role="alert">
          {error}
        </p>
      )}
      <div className="work-row guide-links">
        {invited ? (
          <a href="/" target="_blank" rel="noreferrer">
            {t.viewLive}
          </a>
        ) : (
          <button disabled={busy} onClick={onBack}>
            ← {t.eventStep}
          </button>
        )}
        <button disabled={busy} className={invited ? "work-primary" : ""} onClick={onTeam}>
          {t.openTeam} →
        </button>
      </div>
    </main>
  );
}
