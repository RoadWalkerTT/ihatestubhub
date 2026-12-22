import { ExportButton, type VerifySession } from "./ExportButton";
import { useOperations, displayError } from "./language";
import { useEffect, useRef, useState } from "react";
import { applySiteTheme, parseSiteConfig, SiteConfigSchema, type SiteConfig } from "@ihatestubhub/core";
import { api, request, type EventRecord } from "@/lib/api";
import { SitePreview } from "./SitePreview";
import {
  rememberEvent,
  resumeEvent,
  TemplatePicker,
  FirstEvent,
  FirstGate,
  type GuideStep
} from "./Onboarding";
import { WebsiteFields } from "./WebsiteFields";

interface State {
  revision: number;
  draft: SiteConfig | null;
  published: SiteConfig | null;
  previous?: SiteConfig | null;
  canRollback: boolean;
}
const endpoint = "/api/organizer/site";

export function SiteEditor({
  verifySession,
  defaults,
  visible,
  guided,
  beginSetup,
  onTeam,
  canPublish,
  onPublished
}: {
  verifySession: VerifySession;
  defaults: SiteConfig;
  visible: boolean;
  guided: boolean;
  beginSetup: (automatic: boolean) => void;
  onTeam: () => void;
  canPublish: boolean;
  onPublished: (config: SiteConfig) => void;
}) {
  const { t } = useOperations();
  const [state, setState] = useState<State>();
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [history, setHistory] = useState<SiteConfig[]>([defaults]);
  const [index, setIndex] = useState(0);
  const [step, setStep] = useState<GuideStep>("templates");
  const [newEvent, setNewEvent] = useState<string>();
  const [mobile, setMobile] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState<"publish" | "rollback">();
  const picker = useRef<HTMLInputElement>(null);
  const themePicker = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const config = history[index]!;
  const parsed = SiteConfigSchema.safeParse(config);
  const baseline = state?.draft ?? state?.published ?? defaults;
  // JSONB reorders keys. Normalize both snapshots before comparing them.
  const dirty =
    !parsed.success || JSON.stringify(SiteConfigSchema.parse(baseline)) !== JSON.stringify(parsed.data);
  // Preserve the last valid preview while editing incomplete fields.
  const preview = parsed.success
    ? parsed.data
    : (history
        .slice(0, index)
        .reverse()
        .map((x) => SiteConfigSchema.safeParse(x))
        .find((x) => x.success)?.data ?? baseline);

  useEffect(() => {
    let active = true;
    void Promise.all([request<State>(endpoint), api.listEvents()])
      .then(([result, items]) => {
        if (!active) return;
        setEvents(items.events);
        const pending = canPublish ? resumeEvent(items.events) : undefined;
        setNewEvent(pending);
        setStep(result.draft ? "edit" : pending ? "gate" : result.published ? "event" : "templates");
        if (canPublish && (pending || (!items.events.length && !defaults.site.title))) beginSetup(true);
        setState(result);
        onPublished(result.published ?? defaults);
        setHistory([result.draft ?? result.published ?? defaults]);
      })
      .catch(() => {
        if (active) setError(t.siteLoadError);
      });
    return () => {
      active = false;
    };
  }, [defaults, onPublished, canPublish, beginSetup]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function change(next: SiteConfig) {
    const items = [...history.slice(0, index + 1), next].slice(-80);
    setHistory(items);
    setIndex(items.length - 1);
    setError("");
    setMessage("");
  }
  async function run(fn: () => Promise<void>) {
    setError("");
    setMessage("");
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(displayError(t, e));
    } finally {
      setBusy(false);
    }
  }
  async function update(action: "save" | "publish" | "rollback") {
    if (!state || !parsed.success) return;
    const next = await request<State>(endpoint, {
      method: "POST",
      body: JSON.stringify({
        action,
        revision: state.revision,
        ...(action === "save" ? { config: parsed.data } : {})
      })
    });
    setState(next);
    onPublished(next.published ?? defaults);
    setHistory([next.draft ?? next.published ?? defaults]);
    setIndex(0);
    setMessage(action === "save" ? t.saved : action === "publish" ? t.published : t.restored);
  }
  function review(action: "publish" | "rollback") {
    setConfirmation(action);
    dialog.current?.showModal();
  }
  async function importFile(file: File, themeOnly = false) {
    if (file.size > 1024 * 1024) throw new Error(t.jsonSize);
    const raw = await file.text();
    if (!raw.trim()) throw new Error(t.emptyFile);
    if (!themeOnly) return change(parseSiteConfig(raw));
    try {
      change(applySiteTheme(config, raw));
    } catch {
      throw new Error(t.invalidTheme);
    }
  }
  async function upload(file: File, key: "logo" | "banner") {
    if (file.size > 1024 * 1024) throw new Error(t.imageSize);
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) throw new Error(t.imageFormat);
    const bitmap = await createImageBitmap(file);
    bitmap.close();
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1]!);
      reader.onerror = () => reject(new Error(t.imageError));
      reader.readAsDataURL(file);
    });
    const { path } = await request<{ path: string }>("/api/organizer/images", {
      method: "POST",
      body: JSON.stringify({ data })
    });
    change(
      key === "logo"
        ? { ...config, site: { ...config.site, logo: path } }
        : { ...config, home: { ...config.home, banner: path } }
    );
  }

  if (!state)
    return (
      <p className="work-center" role="status">
        {error || t.loadingSite}
      </p>
    );
  const live = state.published ?? defaults;
  function goTo(next: GuideStep) {
    setStep(next);
    window.scrollTo(0, 0);
  }
  if (guided && step === "templates")
    return (
      <TemplatePicker
        config={config}
        confirmChange={
          !!(
            dirty ||
            state.draft ||
            state.published ||
            config.site.title ||
            config.home.banner ||
            config.home.heading ||
            config.theme.primary
          )
        }
        onApply={(next) => {
          change(next);
          goTo("edit");
        }}
        onKeep={(title) => {
          if (title && title !== config.site.title) {
            change({ ...config, site: { ...config.site, title } });
            goTo("edit");
          } else goTo(dirty || state.draft ? "edit" : "event");
        }}
      />
    );
  if (guided && step === "event")
    return (
      <FirstEvent
        live={live}
        events={events}
        onStep={goTo}
        onCreated={(event) => {
          setEvents((items) => [event, ...items]);
          rememberEvent(event.id);
          setNewEvent(event.id);
          goTo("gate");
        }}
      />
    );
  if (guided && step === "gate")
    return <FirstGate events={events} eventId={newEvent} onTeam={onTeam} onBack={() => goTo("event")} />;
  const candidate = confirmation === "rollback" ? (state.previous ?? defaults) : state.draft;
  const changed = candidate
    ? (Object.keys({ ...live, ...candidate }) as (keyof SiteConfig)[]).filter(
        (k) => JSON.stringify(live[k]) !== JSON.stringify(candidate[k])
      )
    : [];
  const issue = parsed.success
    ? error
    : t.validation.replace(
        "{field}",
        t[parsed.error.issues[0]?.path[0] as keyof SiteConfig] ?? t.configuration
      );
  return (
    <div className="work-editor">
      <div className={guided ? "work-tools guide-tools" : "work-tools"}>
        <div className="work-group">
          {guided && (
            <button disabled={busy} onClick={() => goTo("templates")}>
              ← {t.templates}
            </button>
          )}
          <button
            disabled={busy || index === 0}
            onClick={() => {
              setIndex(index - 1);
              setMessage("");
              setError("");
            }}
          >
            {t.undo}
          </button>
          <button
            disabled={busy || index === history.length - 1}
            onClick={() => {
              setIndex(index + 1);
              setMessage("");
              setError("");
            }}
          >
            {t.redo}
          </button>
          {canPublish && !guided && (
            <button
              disabled={busy}
              onClick={() => {
                goTo("templates");
                beginSetup(false);
              }}
            >
              {t.templates}
            </button>
          )}
          <input
            ref={picker}
            type="file"
            hidden
            accept=".json,application/json"
            aria-label={t.importLabel}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void run(() => importFile(file));
            }}
          />
          {!guided && (
            <>
              <button disabled={busy} onClick={() => picker.current?.click()}>
                {t.importAction}
              </button>
              <input
                ref={themePicker}
                type="file"
                hidden
                accept=".json,application/json"
                aria-label={t.importTheme}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) void run(() => importFile(file, true));
                }}
              />
              <button disabled={busy || !parsed.success} onClick={() => themePicker.current?.click()}>
                {t.importTheme}
              </button>
              {visible && (
                <ExportButton verifySession={verifySession} disabled={busy || !parsed.success} site={parsed.data} />
              )}
            </>
          )}
        </div>
        {guided && <p>{dirty ? t.saveGuide : state.draft ? t.publishGuide : t.live}</p>}
        <div className="work-group">
          {!guided && (
            <a href="/" target="_blank" rel="noreferrer">
              {t.viewLive}
            </a>
          )}
          {canPublish && !guided && (
            <button disabled={busy || dirty || !state.canRollback} onClick={() => review("rollback")}>
              {t.rollback}
            </button>
          )}
          {(!guided || dirty) && (
            <button
              className={guided || !canPublish ? "work-primary" : undefined}
              disabled={busy || !dirty || !parsed.success}
              onClick={() => run(() => update("save"))}
            >
              {t.save}
            </button>
          )}
          {canPublish && (!guided || (!dirty && state.draft)) && (
            <button
              className="work-primary"
              disabled={busy || dirty || !state.draft}
              onClick={() => review("publish")}
            >
              {t.publish}
            </button>
          )}
          {guided && !dirty && !state.draft && (
            <button className="work-primary" disabled={busy} onClick={() => goTo("event")}>
              {t.nextEvent} →
            </button>
          )}
        </div>
      </div>
      <aside>
        <fieldset disabled={busy}>
          <div className="work-row">
            <h2>{t.customize}</h2>
            <button onClick={() => change(defaults)}>{t.useDefaults}</button>
          </div>
          <WebsiteFields
            config={config}
            change={change}
            upload={(file, k) => {
              void run(() => upload(file, k));
            }}
          />
          <small>{t.publicOnly}</small>
          {!canPublish && <small>{t.draftHelp}</small>}
        </fieldset>
      </aside>
      <section className="work-canvas">
        <div className="work-row">
          <div className="work-group">
            <button aria-pressed={!mobile} onClick={() => setMobile(false)}>
              {t.desktop}
            </button>
            <button aria-pressed={mobile} onClick={() => setMobile(true)}>
              {t.mobile}
            </button>
          </div>
          <span role={issue ? "alert" : "status"}>
            {issue || message || (dirty ? t.unsaved : state.draft ? t.draft : t.live)}
          </span>
        </div>
        {visible && <SitePreview mobile={mobile} config={preview} events={events} />}
      </section>
      {canPublish && (
        <dialog ref={dialog}>
          <div className="work-fields">
            <h2>{confirmation === "publish" ? t.publishPrompt : t.rollbackPrompt}</h2>
            <p>{t.visibility.replace("{site}", () => candidate?.site.title ?? "FairFirst Tickets")}</p>
            <p>
              {t.changes} {changed.map((k) => t[k]).join(", ") || t.noChanges}
            </p>
            {confirmation === "rollback" && <small>{t.rollbackHint}</small>}
            <div className="work-group">
              <button onClick={() => dialog.current?.close()}>{t.cancel}</button>
              <button
                className="work-primary"
                onClick={() => {
                  dialog.current?.close();
                  if (confirmation) void run(() => update(confirmation));
                }}
              >
                {confirmation === "publish" ? t.confirmPublish : t.confirmRollback}
              </button>
            </div>
          </div>
        </dialog>
      )}
    </div>
  );
}
