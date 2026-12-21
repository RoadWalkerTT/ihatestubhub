"use client";
import { LOCALES, type LocaleKey } from "@/lib/i18n";
import { messagesFor } from "@/lib/operations-messages";
import { WorkspaceLocale, displayError } from "./language";
import { useCallback, useMemo, useEffect, useState } from "react";
import { can, teamRoles, type SiteConfig } from "@ihatestubhub/core";
import { api, setSessionToken, type IdentityRecord } from "@/lib/api";
import { SiteEditor } from "./SiteEditor";
import { Team } from "./Team";
import { CompanyAccess } from "./CompanyAccess";
import { Finance, EventWorkspace } from "./CompanyEvents";
import { Hosting, useHosting } from "./Hosting";
import "./operations.css";

type Tab = "setup" | "site" | "team" | "access" | "finance" | "events" | "hosting";
type Mode = "organizer" | "staff";

export function Portal({
  mode,
  defaults,
  initialConfig
}: {
  mode: Mode;
  defaults: SiteConfig;
  initialConfig: SiteConfig;
}) {
  const [config, setConfig] = useState(initialConfig);
  const [locale, setLocale] = useState(initialConfig.site.locale);
  const t = useMemo(() => messagesFor(locale), [locale]);
  const organizer = mode === "organizer";
  const [identity, setIdentity] = useState<IdentityRecord | null>();
  const [tab, setTab] = useState<Tab>();
  const beginSetup = useCallback((automatic: boolean) => {
    setTab((current) => (automatic ? (current ?? "setup") : "setup"));
  }, []);
  const [sample, setSample] = useState("");
  const [email, setEmail] = useState("");
  const [challenge, setChallenge] = useState<Awaited<ReturnType<typeof api.requestOtp>>>();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const role = identity?.role;
  const hosting = useHosting(organizer && can(role, "finance") ? identity?.id : undefined);
  const tabs: { key: Tab; label: string }[] = [];
  if (can(role, "publish")) tabs.push({ key: "setup", label: t.getStarted });
  if (can(role, "draft")) tabs.push({ key: "site", label: t.editor });
  if (can(role, "gates")) tabs.push({ key: "team", label: t.team });
  if (role === "EVENT_MANAGER") tabs.push({ key: "events", label: t.eventList });
  if (can(role, "finance")) tabs.push({ key: "finance", label: t.FINANCE });
  if (hosting.visible) tabs.push({ key: "hosting", label: t.hosting });
  if (can(role, "access")) tabs.push({ key: "access", label: t.teamAccess });
  const active = tabs.find((item) => item.key === (tab ?? "site"))?.key ?? tabs[0]?.key;
  const access = organizer ? !!active : role === "GATE_STAFF";
  const delegated = teamRoles.find((value) => value === role);

  const verifySession = useCallback(async (signal: AbortSignal) => {
    const session = await api.session(signal);
    if (signal.aborted) return false;
    if (identity && session.identity?.id === identity.id && session.identity.role === identity.role) return true;
    setIdentity(null);
    setTab(undefined);
    setError(t.sessionExpired);
    return false;
  }, [identity, t]);

  useEffect(() => {
    if (!organizer || !identity || !access) return;
    const controller = new AbortController();
    async function recheck() {
      if (document.hidden) return;
      try {
        await verifySession(controller.signal);
      } catch {
        // Preserve unsaved drafts on a temporary connection failure.
      }
    }
    window.addEventListener("focus", recheck);
    const timer = window.setInterval(recheck, 60000);
    return () => {
      controller.abort();
      window.removeEventListener("focus", recheck);
      window.clearInterval(timer);
    };
  }, [organizer, identity, access, verifySession]);

  useEffect(() => {
    try {
      const preference = localStorage.getItem("fairfirst.workspace.locale");
      if (preference && Object.hasOwn(LOCALES, preference)) setLocale(preference as LocaleKey);
    } catch {
      /* The current tab can still change language. */
    }
    let live = true;
    if (organizer) {
      if (new URLSearchParams(window.location.search).get("hosting") === "return") setTab("hosting");
      void api
        .getHealth()
        .then(async (health) => {
          if (!health.demoSandboxMode) return;
          const { identities } = await api.listIdentities();
          if (live) setSample(identities.find((row) => row.role === "ORGANIZER_ADMIN")?.email ?? "");
        })
        .catch(() => {});
    }
    api
      .session()
      .then((s) => {
        if (live) setIdentity(s.identity);
      })
      .catch(() => {
        if (live) {
          setError(t.sessionError);
          setIdentity(null);
        }
      });
    return () => {
      live = false;
    };
  }, [organizer]);

  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = organizer ? t.studio : t.staff;
    setError("");
  }, [locale, organizer, t]);

  async function run(action: () => Promise<void>) {
    setError("");
    setBusy(true);
    try {
      await action();
    } catch (e) {
      setError(displayError(t, e, challenge ? t.invalidCode : t.deliveryFailed));
    } finally {
      setBusy(false);
    }
  }

  return (
    <WorkspaceLocale.Provider value={locale}>
      <div className="workspace" lang={locale}>
        <header className="work-bar">
          <a href="/" className="work-brand">
            <span aria-hidden="true">✦</span>
            {organizer ? t.studio : t.staff}
          </a>
          {organizer && delegated && <span className="work-state">{t[delegated]}</span>}
          {organizer && tabs.length > 1 && (
            <nav>
              {tabs.map(({ key, label }) => (
                <button key={key} aria-pressed={active === key} onClick={() => setTab(key)}>
                  {label}
                </button>
              ))}
            </nav>
          )}
          <div className="work-session">
            <select
              aria-label={t.languageSelector}
              value={locale}
              onChange={(e) => {
                const next = e.target.value as LocaleKey;
                setLocale(next);
                try {
                  localStorage.setItem("fairfirst.workspace.locale", next);
                } catch {
                  /* This tab only. */
                }
              }}
            >
              {Object.entries(LOCALES).map(([key, strings]) => (
                <option key={key} value={key} lang={key}>
                  {strings.label}
                </option>
              ))}
            </select>
            {identity && (
              <button
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await api.logout();
                    setSessionToken(null);
                    setIdentity(null);
                    setTab(undefined);
                    setEmail("");
                    setCode("");
                    setChallenge(undefined);
                  })
                }
              >
                {t.signOut}
              </button>
            )}
          </div>
        </header>
        {error && (
          <div role="alert" className="work-error">
            {error}
          </div>
        )}
        {identity === undefined ? (
          <p className="work-center">{t.checking}</p>
        ) : !access || !identity ? (
          <form
            className="work-card work-login"
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                if (!challenge) {
                  setChallenge(await api.requestOtp(email));
                  return;
                }
                const res = await api.verifyOtp(challenge.challengeId, code);
                setSessionToken(null);
                setCode("");
                setChallenge(undefined);
                setIdentity(res.identity);
              });
            }}
          >
            <h1>{organizer ? t.organizerLogin : t.employeeLogin}</h1>
            <p>{organizer ? t.adminHint : t.staffHint}</p>
            {identity && <small>{t.switchRole}</small>}
            {sample && !challenge && (
              <button type="button" onClick={() => setEmail(sample)}>
                {t.useDemo}
              </button>
            )}
            <label>
              {t.email}
              <input
                type="email"
                autoComplete="email"
                value={email}
                required
                disabled={busy || !!challenge}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            {challenge && (
              <>
                <label>
                  {t.code}
                  <input
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={code}
                    required
                    onChange={(e) => setCode(e.target.value)}
                  />
                </label>
                {challenge.devPreviewCode ? (
                  <small>
                    {t.testCode} <strong>{challenge.devPreviewCode}</strong>
                  </small>
                ) : (
                  <small>{t.checkInbox}</small>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setChallenge(undefined);
                    setCode("");
                    setError("");
                  }}
                >
                  {t.newCode}
                </button>
              </>
            )}
            <button type="submit" className="work-primary" disabled={busy}>
              {challenge ? t.signIn : t.requestCode}
            </button>
          </form>
        ) : (
          <>
            {organizer && can(role, "draft") && (
              <div hidden={active !== "site" && active !== "setup"}>
                <SiteEditor
                  verifySession={verifySession}
                  defaults={defaults}
                  guided={active === "setup"}
                  beginSetup={beginSetup}
                  onTeam={() => setTab("team")}
                  visible={active === "site" || active === "setup"}
                  canPublish={can(role, "publish")}
                  onPublished={setConfig}
                />
              </div>
            )}
            {(!organizer || active === "team") && (
              <Team admin={organizer} identity={identity} config={config} />
            )}
            {organizer && active === "access" && <CompanyAccess />}
            {organizer && active === "hosting" && <Hosting {...hosting} verifySession={verifySession} />}
            {organizer && active === "finance" && <Finance canRecheck={can(role, "recheck")} />}
            {organizer && active === "events" && <EventWorkspace config={config} />}
          </>
        )}
      </div>
    </WorkspaceLocale.Provider>
  );
}
