import { useEffect, useRef, useState } from "react";
import { parseSiteConfig, SiteConfigSchema, type SiteConfig } from "@ihatestubhub/core";
import { api, request, type EventRecord } from "@/lib/api";
import { SitePreview } from "./SitePreview";
import { WebsiteFields } from "./WebsiteFields";

interface State {
  revision: number;
  draft: SiteConfig | null;
  published: SiteConfig | null;
  previous?: SiteConfig | null;
  canRollback: boolean;
}
const endpoint = "/api/organizer/site";

export function SiteEditor({ defaults, visible }: { defaults: SiteConfig; visible: boolean }) {
  const [state, setState] = useState<State>();
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [history, setHistory] = useState<SiteConfig[]>([defaults]);
  const [index, setIndex] = useState(0);
  const [mobile, setMobile] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState<"publish" | "rollback">();
  const picker = useRef<HTMLInputElement>(null);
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
        setState(result);
        setHistory([result.draft ?? result.published ?? defaults]);
      })
      .catch(() => {
        if (active) setError("Could not load the site. Sign in again or reload.");
      });
    return () => {
      active = false;
    };
  }, [defaults]);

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
      setError((e as Error).message);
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
    setHistory([next.draft ?? next.published ?? defaults]);
    setIndex(0);
    setMessage(
      action === "save"
        ? "Draft saved privately."
        : action === "publish"
          ? "Site published."
          : "Previous site restored."
    );
  }
  function review(action: "publish" | "rollback") {
    setConfirmation(action);
    dialog.current?.showModal();
  }
  function exportFile() {
    if (!parsed.success) return;
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(parsed.data, null, 2) + "\n"], { type: "application/json" })
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "site.local.json";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  async function importFile(file: File) {
    if (file.size > 1024 * 1024) throw new Error("Choose a JSON file under 1 MiB.");
    const raw = await file.text();
    if (!raw.trim()) throw new Error("This file is empty.");
    change(parseSiteConfig(raw));
  }
  async function upload(file: File, key: "logo" | "banner") {
    if (file.size > 1024 * 1024) throw new Error("Choose an image under 1 MiB.");
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type))
      throw new Error("Use a PNG, JPEG or WebP.");
    const bitmap = await createImageBitmap(file);
    bitmap.close();
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1]!);
      reader.onerror = () => reject(new Error("Unable to read this image."));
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
        {error || "Loading site…"}
      </p>
    );
  const live = state.published ?? defaults;
  const candidate = confirmation === "rollback" ? (state.previous ?? defaults) : state.draft;
  const changed = candidate
    ? (Object.keys(candidate) as (keyof SiteConfig)[]).filter(
        (k) => JSON.stringify(live[k]) !== JSON.stringify(candidate[k])
      )
    : [];
  const issue = parsed.success
    ? error
    : "Check " + (parsed.error.issues[0]?.path.join(".") || "the configuration") + " before saving.";
  return (
    <div className="work-editor">
      <div className="work-tools">
        <div className="work-group">
          <button
            disabled={busy || index === 0}
            onClick={() => {
              setIndex(index - 1);
              setMessage("");
              setError("");
            }}
          >
            Undo
          </button>
          <button
            disabled={busy || index === history.length - 1}
            onClick={() => {
              setIndex(index + 1);
              setMessage("");
              setError("");
            }}
          >
            Redo
          </button>
          <input
            ref={picker}
            type="file"
            hidden
            accept=".json,application/json"
            aria-label="Import site configuration"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void run(() => importFile(file));
            }}
          />
          <button disabled={busy} onClick={() => picker.current?.click()}>
            Import
          </button>
          <button disabled={!parsed.success} onClick={exportFile}>
            Export JSON
          </button>
        </div>
        <div className="work-group">
          <a href="/" target="_blank" rel="noreferrer">
            View live site ↗
          </a>
          <button disabled={busy || dirty || !state.canRollback} onClick={() => review("rollback")}>
            Roll back
          </button>
          <button disabled={busy || !dirty || !parsed.success} onClick={() => run(() => update("save"))}>
            Save draft
          </button>
          <button
            className="work-primary"
            disabled={busy || dirty || !state.draft}
            onClick={() => review("publish")}
          >
            Publish
          </button>
        </div>
      </div>
      <aside>
        <fieldset disabled={busy}>
          <div className="work-row">
            <h2>Customize</h2>
            <button onClick={() => change(defaults)}>Use defaults</button>
          </div>
          <WebsiteFields
            config={config}
            change={change}
            upload={(file, k) => {
              void run(() => upload(file, k));
            }}
          />
          <small>
            Use public content only. Save a draft to keep your edits. Exported JSON references uploaded files
            on this installation.
          </small>
        </fieldset>
      </aside>
      <section className="work-canvas">
        <div className="work-row">
          <div className="work-group">
            <button aria-pressed={!mobile} onClick={() => setMobile(false)}>
              Desktop
            </button>
            <button aria-pressed={mobile} onClick={() => setMobile(true)}>
              Mobile
            </button>
          </div>
          <span role={issue ? "alert" : "status"}>
            {issue || message || (dirty ? "Unsaved changes" : state.draft ? "Private draft" : "Live site")}
          </span>
        </div>
        {visible && <SitePreview mobile={mobile} config={preview} events={events} />}
      </section>
      <dialog ref={dialog}>
        <div className="work-fields">
          <h2>{confirmation === "publish" ? "Publish this draft?" : "Restore the previous site?"}</h2>
          <p>
            {candidate?.site.title ?? "FairFirst Tickets"} will be visible to visitors on their next page
            load.
          </p>
          <p>Changed settings · {changed.join(", ") || "No changes"}</p>
          {confirmation === "rollback" && (
            <small>This uses the single saved rollback. Any private draft stays available.</small>
          )}
          <div className="work-group">
            <button onClick={() => dialog.current?.close()}>Cancel</button>
            <button
              className="work-primary"
              onClick={() => {
                dialog.current?.close();
                if (confirmation) void run(() => update(confirmation));
              }}
            >
              {confirmation === "publish" ? "Confirm publish" : "Confirm rollback"}
            </button>
          </div>
        </div>
      </dialog>
    </div>
  );
}
