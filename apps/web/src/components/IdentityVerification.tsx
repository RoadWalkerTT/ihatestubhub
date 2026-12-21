import { useEffect, useState } from "react";
import type { IdentityVerificationLevel } from "@ihatestubhub/core";
import { api, type IdentityRecord, type VerificationMethod, type VerificationState } from "@/lib/api";
import { verificationLabel, type UiStrings } from "@/lib/i18n";
import { ShieldIcon } from "./Icons";

export function IdentityVerification({
  identity,
  required,
  t,
  onUpdate
}: {
  identity: IdentityRecord;
  required?: IdentityVerificationLevel;
  t: UiStrings;
  onUpdate: (identity: IdentityRecord) => void;
}) {
  const [state, setState] = useState<VerificationState>();
  const [link, setLink] = useState<string>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);

  // Read provider results only from the authenticated API. A return to this
  // tab, an external link or a query parameter never proves verification.
  useEffect(() => {
    let ignore = false;
    setBusy(true);
    setError(false);
    void api
      .verification()
      .then((next) => {
        if (ignore) return;
        if (next.identity.id !== identity.id) throw new Error();
        setState(next);
        if (next.check?.status !== "pending") setLink(undefined);
        if (next.identity.verificationLevel !== identity.verificationLevel) onUpdate(next.identity);
      })
      .catch(() => {
        if (!ignore) setError(true);
      })
      .finally(() => {
        if (!ignore) setBusy(false);
      });
    return () => {
      ignore = true;
    };
  }, [identity.id, identity.verificationLevel, onUpdate, refresh]);

  async function begin(method: VerificationMethod) {
    if (!state || busy) return;
    setBusy(true);
    setError(false);
    setLink(undefined);
    try {
      const { url, checkId } = await api.startVerification(method);
      const destination = new URL(url);
      if (destination.protocol !== "https:" || destination.username || destination.password)
        throw new Error();
      setLink(destination.href);
      setState({ ...state, check: { checkId, method, status: "pending" } });
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  async function restart() {
    if (!state?.check || busy) return;
    setBusy(true);
    try {
      await api.cancelVerification(state.check.checkId);
      setLink(undefined);
      setRefresh((n) => n + 1);
    } catch {
      setError(true);
      setBusy(false);
    }
  }

  if (!state && !error) return null;
  const methods = state?.methods.filter((method) => required !== "GOV_ID_KYC" || method === "kyc");
  const pending = state?.check?.status === "pending";
  const label = (method: VerificationMethod) => (method === "sms" ? t.verifyMobile : t.verifyId);
  const current = state?.identity;
  return (
    <section aria-label={t.kycTierLabel} className="navy-cap-card identity-check" aria-busy={busy}>
      <div className="navy-cap-header">
        <span>{t.kycTierLabel}</span>
        <ShieldIcon size={20} />
      </div>
      <div className="card-padded stack-md">
        {error && <p role="alert">{t.verificationUnavailable}</p>}
        {pending && state?.check ? (
          <>
            <strong>{label(state.check.method)}</strong>
            <p role="status">{t.awaitVerification}</p>
            {link && (
              <a href={link} target="_blank" rel="noopener noreferrer" className="pill-btn navy">
                {t.openProvider}
              </a>
            )}
            <button
              type="button"
              className="pill-btn white"
              disabled={busy}
              onClick={() => setRefresh((n) => n + 1)}
            >
              {t.checkVerification}
            </button>
            <button
              type="button"
              className="verification-reset"
              disabled={busy}
              onClick={() => void restart()}
            >
              {t.restartVerification}
            </button>
          </>
        ) : (
          <>
            {state?.check && (
              <p role="status">{state.check.status === "expired" ? t.expired : t.verificationFailed}</p>
            )}
            {current && current.verificationLevel !== "EMAIL_ONLY" && (
              <div role="status" className="stack-sm">
                <strong>{verificationLabel(current.verificationLevel, t)}</strong>
                {current.verificationExpiresAt && (
                  <span>
                    {t.validUntil} {new Date(current.verificationExpiresAt).toLocaleString(t.intlLocale)}
                  </span>
                )}
              </div>
            )}
            {!!methods?.length && <p>{required ? t.eventVerification : t.verificationHint}</p>}
            {required && state && !methods?.length && <p role="status">{t.verificationUnavailable}</p>}
            {methods?.map((method, i) => (
              <button
                type="button"
                key={method}
                className={i === 0 ? "pill-btn navy" : "pill-btn white"}
                disabled={busy}
                onClick={() => void begin(method)}
              >
                {label(method)}
              </button>
            ))}
            {error && (
              <button
                type="button"
                disabled={busy}
                className="pill-btn white"
                onClick={() => setRefresh((n) => n + 1)}
              >
                {t.retry}
              </button>
            )}
          </>
        )}
      </div>
    </section>
  );
}
