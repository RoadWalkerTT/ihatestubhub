"use client";
import { useEffect, useState } from "react";
import type { SiteConfig } from "@ihatestubhub/core";
import { api, setSessionToken, type IdentityRecord } from "@/lib/api";
import { SiteEditor } from "./SiteEditor";
import { Team } from "./Team";
import "./operations.css";

type Mode = "organizer" | "staff";

export function Portal({ mode, defaults }: { mode: Mode; defaults: SiteConfig }) {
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
          setError("Unable to check your session.");
          setIdentity(null);
        }
      });
    return () => {
      live = false;
    };
  }, [admin]);

  async function run(action: () => Promise<void>) {
    setError("");
    setBusy(true);
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="workspace">
      <header className="work-bar">
        <a href="/" className="work-brand">
          <span aria-hidden="true">✦</span>
          {admin ? "Organizer studio" : "Gate staff"}
        </a>
        {admin && access && (
          <nav>
            <button aria-pressed={tab === "site"} onClick={() => setTab("site")}>
              Site editor
            </button>
            <button
              aria-pressed={tab === "team"}
              onClick={() => {
                setTab("team");
                setOpenedTeam(true);
              }}
            >
              Gate team
            </button>
          </nav>
        )}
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
            Sign out
          </button>
        )}
      </header>
      {error && (
        <div role="alert" className="work-error">
          {error}
        </div>
      )}
      {identity === undefined ? (
        <p className="work-center">Checking session…</p>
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
          <h1>{admin ? "Organizer sign-in" : "Staff sign-in"}</h1>
          <p>
            {admin
              ? "Use your organizer email to edit the site and manage gate access."
              : "Use the work address your organizer invited."}
          </p>
          {identity && <small>Sign in with a different account to switch roles.</small>}
          {sample && !challenge && (
            <button type="button" onClick={() => setEmail(sample)}>
              Use demo organizer
            </button>
          )}
          <label>
            Work email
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
                Sign-in code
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
                  Test code <strong>{challenge.devPreviewCode}</strong>
                </small>
              ) : (
                <small>Check your inbox. The code expires in ten minutes.</small>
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
                Use another email or request a new code
              </button>
            </>
          )}
          <button type="submit" className="work-primary" disabled={busy}>
            {challenge ? "Sign in" : "Request code"}
          </button>
        </form>
      ) : (
        <>
          {admin && (
            <div hidden={tab !== "site"}>
              <SiteEditor defaults={defaults} visible={tab === "site"} />
            </div>
          )}
          {openedTeam && tab === "team" && <Team admin={admin} identity={identity} config={defaults} />}
        </>
      )}
    </div>
  );
}
