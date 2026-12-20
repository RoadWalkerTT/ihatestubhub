import { useState } from "react";
import { api, ApiError, type IdentityRecord } from "@/lib/api";
import type { UiStrings } from "@/lib/i18n";
import type { OperationsText } from "@/lib/operations-messages";

export function FanSignIn({
  t,
  work,
  onSessionChange
}: {
  t: UiStrings;
  work: OperationsText;
  onSessionChange: (identity: IdentityRecord) => void;
}) {
  const [email, setEmail] = useState("");
  const [challenge, setChallenge] = useState<Awaited<ReturnType<typeof api.requestFanCode>>>();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (!challenge) setChallenge(await api.requestFanCode(email.trim()));
      else onSessionChange((await api.verifyOtp(challenge.challengeId, code.trim())).identity);
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 429
          ? work.slowDown
          : challenge
            ? work.invalidCode
            : work.deliveryFailed
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page-container">
      <div className="navy-cap-card" style={{ maxWidth: 480, margin: "32px auto" }}>
        <div className="navy-cap-header">
          <span>
            {work.signIn} · {t.fan}
          </span>
        </div>
        <form
          className="card-padded stack-md"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <label className="stack-sm">
            {t.emailLabel}
            <input
              className="field-input"
              type="email"
              autoComplete="email"
              value={email}
              required
              maxLength={254}
              readOnly={Boolean(challenge)}
              disabled={busy}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          {challenge ? (
            <>
              <p role="status">
                {challenge.devPreviewCode ? `${work.testCode} ${challenge.devPreviewCode}` : work.checkInbox}
              </p>
              <label className="stack-sm">
                {work.code}
                <input
                  className="field-input"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  required
                  pattern="[0-9]{6}"
                  maxLength={6}
                  value={code}
                  disabled={busy}
                  onChange={(event) => setCode(event.target.value)}
                />
              </label>
            </>
          ) : (
            <p>{work.fanEnrollment}</p>
          )}
          {error && <p role="alert">{error}</p>}
          <button type="submit" className="pill-btn green full" disabled={busy}>
            {challenge ? work.signIn : work.requestCode}
          </button>
          {challenge && (
            <button
              type="button"
              className="pill-btn white sm"
              disabled={busy}
              onClick={() => {
                setCode("");
                setError("");
                setChallenge(undefined);
              }}
            >
              {work.newCode}
            </button>
          )}
        </form>
        <div className="account-row">
          <a className="pill-btn navy sm" href="/organizer">
            {t.admin}
          </a>
          <a className="pill-btn white sm" href="/staff">
            {t.opsTabScanner}
          </a>
        </div>
      </div>
    </div>
  );
}
