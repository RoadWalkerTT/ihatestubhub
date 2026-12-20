"use client";
import { LOCALES, type LocaleKey } from "@/lib/i18n";
import { messagesFor } from "@/lib/operations-messages";
import { WorkspaceLocale, displayError } from "./language";
import { useMemo, useEffect, useState } from "react";
import type { SiteConfig } from "@ihatestubhub/core";
import { api, setSessionToken, type IdentityRecord } from "@/lib/api";
import { SiteEditor } from "./SiteEditor";
import { Team } from "./Team";
import "./operations.css";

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
  const admin = mode === "organizer";
  const [identity, setIdentity] = useState<IdentityRecord | null>();
  const [tab, setTab] = useState<"site" | "team">(admin ? "site" : "team");
  const [openedTeam, setOpenedTeam] = useState(!admin);
  const [sample, setSample] = useState("");
  const [email, setEmail] = useState("");
  const [challenge, setChallenge] = useState<Awaited<ReturnType<typeof api.requestOtp>>>();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const access = identity?.role === (admin ? "ORGANIZER_ADMIN" : "GATE_STAFF");

  useEffect(() => {
    try {
      const preference = localStorage.getItem("fairfirst.workspace.locale");
      if (preference && Object.hasOwn(LOCALES, preference)) setLocale(preference as LocaleKey);
    } catch {
      /* The current tab can still change language. */
    }
    let live = true;
    if (admin) {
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
  }, [admin]);

  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = admin ? t.studio : t.staff;
    setError("");
  }, [locale, admin, t]);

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
            {admin ? t.studio : t.staff}
          </a>
          {admin && access && (
            <nav>
              <button aria-pressed={tab === "site"} onClick={() => setTab("site")}>
                {t.editor}
              </button>
              <button
                aria-pressed={tab === "team"}
                onClick={() => {
                  setTab("team");
                  setOpenedTeam(true);
                }}
              >
                {t.team}
              </button>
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
            <h1>{admin ? t.organizerLogin : t.employeeLogin}</h1>
            <p>{admin ? t.adminHint : t.staffHint}</p>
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
            {admin && (
              <div hidden={tab !== "site"}>
                <SiteEditor defaults={defaults} visible={tab === "site"} onPublished={setConfig} />
              </div>
            )}
            {openedTeam && tab === "team" && <Team admin={admin} identity={identity} config={config} />}
          </>
        )}
      </div>
    </WorkspaceLocale.Provider>
  );
}
