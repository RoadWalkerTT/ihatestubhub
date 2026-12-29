"use client";

import { useEffect, useState } from "react";
import type { Api, IdentityRecord } from "@/lib/api";
import type { UiStrings } from "@/lib/i18n";

export interface EmailChallenge {
  challengeId: string;
  email: string;
  expiresAt: number;
  resendAt: number;
}

export async function requestEmailCode(api: Api, address: string): Promise<EmailChallenge> {
  const email = address.trim();
  const { challengeId, expiresAt } = await api.requestOtp(email);
  return { challengeId, email, expiresAt: Date.parse(expiresAt), resendAt: Date.now() + 60_000 };
}

export function EmailSignIn({
  t, api, busy, challenge, onChallenge, onSignIn
}: {
  t: UiStrings;
  api: Api;
  busy: boolean;
  challenge: EmailChallenge | null;
  onChallenge: (step: EmailChallenge | null) => void;
  onSignIn: (identity: IdentityRecord) => void;
}) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now);
  const locked = busy || working;
  const expired = !!challenge && challenge.expiresAt <= now;
  const wait = challenge ? Math.max(0, Math.ceil((challenge.resendAt - now) / 1000)) : 0;

  useEffect(() => {
    if (!challenge) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [challenge]);

  async function send() {
    const address = challenge?.email ?? email.trim();
    if (locked || !address || wait > 0) return;
    setWorking(true);
    setError("");
    setCode("");
    try {
      const next = await requestEmailCode(api, address);
      setNow(Date.now());
      onChallenge(next);
      setEmail("");
    } catch {
      setError(t.sendFailed);
    } finally {
      setWorking(false);
    }
  }

  async function verify() {
    if (!challenge || locked || expired || !/^\d{6}$/.test(code)) return;
    setWorking(true);
    setError("");
    try {
      const { identity } = await api.verifyOtp(challenge.challengeId, code);
      onSignIn(identity);
    } catch {
      setError(t.invalidCode);
    } finally {
      setCode("");
      setWorking(false);
    }
  }

  return (
    <form className="stack-md access-form" onSubmit={event => {
      event.preventDefault();
      void (challenge ? verify() : send());
    }}>
      {challenge ? (
        <>
          <p className="access-note" role="status">
            {expired ? t.codeExpired : t.codeHelp}
          </p>
          <label>{t.codeLabel}
            <input key={challenge.challengeId} className="field-input" autoFocus autoComplete="one-time-code"
              value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ""))}
              disabled={locked || expired} required inputMode="numeric" maxLength={6} pattern="[0-9]{6}" />
          </label>
          <button className="pill-btn navy" type="submit" disabled={locked || expired || code.length !== 6}>
            {t.verifyCode}
          </button>
          <div className="row-wrap">
            <button className="pill-btn sm white" type="button" disabled={locked || wait > 0}
              aria-label={t.resendCode} onClick={() => void send()}>
              {t.resendCode}{wait > 0 && ` (${wait})`}
            </button>
            <button className="pill-btn sm white" type="button" disabled={locked}
              onClick={() => { setError(""); setCode(""); onChallenge(null); }}>
              {t.changeEmail}
            </button>
          </div>
        </>
      ) : (
        <>
          <label>{t.registerEmailPlaceholder}
            <input className="field-input" type="email" autoComplete="email" maxLength={254}
              value={email} onChange={e => setEmail(e.target.value)} required disabled={locked} />
          </label>
          <button className="pill-btn navy" type="submit" disabled={locked || !email.trim()}>{t.sendCode}</button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
