"use client";

import { EmailSignIn, requestEmailCode, type EmailChallenge } from "./EmailSignIn";
import type { PaymentControls } from "@/lib/usePayments";
import { Payments } from "./Payments";
import { FreeEvents } from "./FreeEvents";
import { MyAssignments, StaffManager } from "./StaffAccess";
import { getInitials, useSite } from "./Site";
import { useState } from "react";
import { API_BASE, formatCents, type Api, type EventRecord, type GateAssignment, type DemoPersona, type HealthStatus, type IdentityRecord } from "@/lib/api";
import { verificationLabel, type UiStrings } from "@/lib/i18n";
import { CheckCircleIcon, CloseIcon, ShieldIcon, WalletIcon } from "./Icons";

interface AccountViewProps {
  t: UiStrings;
  health: HealthStatus | null;
  payments: PaymentControls | null;
  api: Api;
  events: EventRecord[];
  assignments: GateAssignment[];
  onEventsChanged: () => Promise<void>;
  refreshAssignments: () => Promise<void>;
  assignmentError: boolean;
  onSignIn: (identity: IdentityRecord) => void;
  identities: DemoPersona[];
  sessionIdentity: IdentityRecord | null;
  busy: boolean;
  retrySignOut: boolean;
  onSignOut: () => void;
  onSwitchIdentity: (email: string) => void;
  onRegisterFan: (payload: {
    displayName: string;
    email: string;
    phoneNumber: string;
    govIdToken?: string;
  }) => Promise<boolean>;
  onGdprErase: () => void;
  onResetSandbox: () => void;
}

export function AccountView({
  t,
  health,
  payments,
  api,
  events,
  assignments,
  onEventsChanged,
  refreshAssignments,
  assignmentError,
  onSignIn,
  identities,
  sessionIdentity,
  busy: sessionBusy,
  retrySignOut,
  onSignOut,
  onSwitchIdentity,
  onRegisterFan,
  onGdprErase,
  onResetSandbox
}: AccountViewProps) {
  const { site, features } = useSite();
  const [challenge, setChallenge] = useState<EmailChallenge | null>(null);
  const [registering, setRegistering] = useState(false);
  const [registerError, setRegisterError] = useState("");
  const busy = sessionBusy || registering;
  const [demoEmail, setDemoEmail] = useState("");
  const [showRegister, setShowRegister] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [govId, setGovId] = useState("");

  const visibleIdentities = identities.filter((i) => !i.email.endsWith("@anonymized.invalid"));

  const demo = !!health?.demoSandboxMode || visibleIdentities.length > 0;
  const guest = !demo && !sessionIdentity && !retrySignOut;
  const manual = guest && health?.emailSignInEnabled === true;
  const access = { t, api, events, busy, refresh: refreshAssignments };

  function closeRegistration() {
    setShowRegister(false);
    setName("");
    setEmail("");
    setPhone("");
    setGovId("");
    setRegisterError("");
  }

  async function register() {
    const payload = { displayName: name, email: email.trim(), phoneNumber: phone, govIdToken: govId || undefined };
    if (demo) {
      if (await onRegisterFan(payload)) closeRegistration();
      return;
    }
    if (busy || !manual) return;
    setRegistering(true);
    setRegisterError("");
    try {
      const { identity } = await api.registerIdentity(payload);
      setChallenge(await requestEmailCode(api, identity.email));
      closeRegistration();
    } catch {
      setRegisterError(t.actionFailed);
    } finally {
      setRegistering(false);
    }
  }

  return (
    <div className="page-container">
      <div className={manual ? "email-entry" : "account-grid"}>
        {/* CARD 1: PROFILE INFO (Matches Fans First Screenshot #6 Top Card!) */}
        <div className="navy-cap-card">
          <div className="profile-hero-cap">
            <div className="profile-avatar-lg">
              {getInitials(sessionIdentity?.displayName ?? site.title)}
            </div>
            <div>
              <div className="display" style={{ fontSize: 20, fontWeight: 800 }}>
                {sessionIdentity?.displayName.split("(")[0]?.trim() ?? (retrySignOut ? t.sessionUnknown : manual ? t.emailSignIn : t.guest)}
              </div>
              {sessionIdentity && <div style={{ fontSize: 12.5, opacity: 0.82, marginTop: 2 }}>
                {t.memberIdPrefix} #{sessionIdentity.id.slice(-8)} ·{" "}
                <strong style={{ color: "var(--gold-400)" }}>{sessionIdentity.role === "ORGANIZER_ADMIN" ? t.admin : sessionIdentity.role === "GATE_STAFF" ? t.staff : t.fan}</strong>
              </div>}
            </div>
          </div>

          <div>
            {sessionIdentity && <div>
              <div className="account-row">
                <div>
                  <div style={{ fontSize: 11.5, color: "var(--text-muted)", fontWeight: 700 }}>
                    {t.emailLabel}
                  </div>
                  <div style={{ fontWeight: 600, marginTop: 2 }}>
                    {sessionIdentity.email}
                  </div>
                </div>
                <span className="verified-check">
                  <CheckCircleIcon size={16} />
                  <span>{t.verifiedLabel}</span>
                </span>
              </div>

              {sessionIdentity.verificationLevel !== "EMAIL_ONLY" && <div className="account-row">
                <div>
                  <div style={{ fontSize: 11.5, color: "var(--text-muted)", fontWeight: 700 }}>
                    {t.phoneLabel}
                  </div>
                  <div style={{ fontWeight: 600, marginTop: 2 }}>{t.carrier}</div>
                </div>
                <span className="verified-check">
                  <CheckCircleIcon size={16} />
                  <span>{t.verifiedLabel}</span>
                </span>
              </div>}

              <div className="account-row">
                <span style={{ color: "var(--text-secondary)", fontWeight: 600 }}>{t.kycTierLabel}</span>
                <span className="tag-pill navy">{verificationLabel(sessionIdentity.verificationLevel, t)}</span>
              </div>

              <div className="account-row">
                <span style={{ color: "var(--text-secondary)", fontWeight: 600 }}>{t.passkeyLabel}</span>
                <span className={`tag-pill ${sessionIdentity.passkeyRegistered ? "green" : "gold"}`}>
                  {sessionIdentity.passkeyRegistered ? `Ed25519 · ${t.verifiedLabel}` : `OTP · ${t.ready}`}
                </span>
              </div>
            </div>}
            <div style={{ padding: "16px 22px 20px" }} className="stack-sm">
              {guest && health && !manual && <p role="status">{t.mailUnavailable}</p>}
              {manual && <EmailSignIn api={api} t={t} busy={busy || showRegister}
                challenge={challenge} onChallenge={setChallenge} onSignIn={onSignIn} />}
              {(sessionIdentity || retrySignOut) && (
                <button type="button" className="pill-btn white full sm" disabled={busy} onClick={onSignOut}>
                  {t.signOut}
                </button>
              )}
              {(demo || (manual && !challenge)) && <button
                type="button"
                className={`pill-btn ${manual ? "white" : "navy"} full sm`}
                disabled={busy}
                onClick={() => setShowRegister(true)}
              >
                {t.registerNewFanBtn}
              </button>}

              {sessionIdentity?.role === "FAN" && (
                <button
                  type="button"
                  className="pill-btn danger-soft full sm"
                  disabled={busy}
                  onClick={onGdprErase}
                >
                  <ShieldIcon size={15} />
                  <span>{t.gdprEraseBtn}</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* CARD 2: MANAGE PAYMENTS (Matches Fans First Screenshot #6 Bottom Card!) */}
        {sessionIdentity?.role === "FAN" && <div className="navy-cap-card">
          <div className="navy-cap-header">
            <span>{t.managePaymentsTitle}</span>
            <WalletIcon size={20} />
          </div>

          <div>
            <div className="account-row">
              <span style={{ color: "var(--text-secondary)", fontWeight: 600 }}>
                {t.pendingRefundLabel}
              </span>
              <strong>{formatCents(0, site.currency, t.intlLocale)}</strong>
            </div>

            <div className="account-row">
              <span style={{ color: "var(--text-secondary)", fontWeight: 600 }}>
                {t.walletCreditLabel}
              </span>
              <strong style={{ color: "var(--green-600)", fontSize: 16 }}>
                {formatCents(sessionIdentity.storeCreditCents, site.currency, t.intlLocale)}
              </strong>
            </div>

            <div className="account-row">
              <div>
                <div style={{ fontWeight: 600 }}>{t.autoBuyMethodLabel}</div>
                <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>
                  {t.autoBuyMethodVal}
                </div>
              </div>
              <span className="tag-pill green">{t.ready}</span>
            </div>

            <div className="account-row">
              <div>
                <div style={{ fontWeight: 600 }}>{t.payoutRouteLabel}</div>
                <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>
                  {t.payoutRouteVal}
                </div>
              </div>
              <span className="tag-pill navy">
                {(health?.paymentProvider ?? "mock").toUpperCase()}
              </span>
            </div>
          </div>
        </div>}
        {features.venueOps && sessionIdentity && sessionIdentity.role !== "ORGANIZER_ADMIN" && (
          <MyAssignments {...access} assignments={assignments} failed={assignmentError} />
        )}
      </div>
      {features.marketplace && features.wallet && sessionIdentity?.role === "ORGANIZER_ADMIN" && (
        <FreeEvents api={api} t={t} busy={busy} onChanged={onEventsChanged}
          currency={health?.hostedCheckout ? health.defaultCurrency : undefined} />
      )}
      {payments && <Payments t={t} payments={payments} events={events} busy={busy} />}
      {features.venueOps && sessionIdentity?.role === "ORGANIZER_ADMIN" && (
        <StaffManager {...access} canInvite={demo || !!health?.emailSignInEnabled} />
      )}

      {/* LIVE DEMO PERSONA & SANDBOX SWITCHER */}
      {(health?.demoSandboxMode || visibleIdentities.length > 0) && <div className="navy-cap-card" style={{ marginTop: 22 }}>
        <div className="navy-cap-header">
          <span>{t.sandboxSwitcherTitle}</span>
          <span className="tag-pill gold">
            DB: {(health?.dbDriver ?? "pglite").toUpperCase()}
          </span>
        </div>

        <div className="card-padded stack-md">
          <p style={{ fontSize: 13.5, color: "var(--text-secondary)" }}>{t.sandboxSwitcherDesc}</p>

          {!sessionIdentity && !retrySignOut && (
            <form className="row-wrap" onSubmit={event => {
              event.preventDefault();
              if (busy || !demoEmail.trim()) return;
              onSwitchIdentity(demoEmail.trim());
              setDemoEmail("");
            }}>
              <input type="email" autoComplete="off" required maxLength={254}
                aria-label={t.registerEmailPlaceholder} placeholder={t.registerEmailPlaceholder}
                className="field-input" style={{ flex: 1, minWidth: 160 }}
                value={demoEmail} disabled={busy} onChange={event => setDemoEmail(event.target.value)} />
              <button type="submit" className="pill-btn navy sm" disabled={busy || !demoEmail.trim()}>
                {t.demoSignIn}
              </button>
            </form>
          )}

          <div className="row-wrap">
            {visibleIdentities.map((id) => {
              const active = sessionIdentity?.id === id.id;
              return (
                <button
                  key={id.id}
                  type="button"
                  className={`pill-btn sm ${active ? "navy" : "white"}`}
                  disabled={busy}
                  onClick={() => onSwitchIdentity(id.email)}
                >
                  <span>{id.displayName.split("(")[0]?.trim()}</span>
                  <span className="tag-pill gold" style={{ fontSize: 10 }}>
                    {id.role === "ORGANIZER_ADMIN"
                      ? t.admin
                      : id.role === "GATE_STAFF"
                        ? t.staff
                        : t.fan}
                  </span>
                </button>
              );
            })}
          </div>

          <div
            className="row-wrap"
            style={{ paddingTop: 12, borderTop: "1px solid var(--border-light)" }}
          >
            {health?.demoSandboxMode && (
              <button
                type="button"
                className="pill-btn gold sm"
                disabled={busy}
                onClick={onResetSandbox}
              >
                {t.resetSandboxBtn}
              </button>
            )}
            <a
              className="pill-btn white sm"
              href={`${API_BASE}/openapi.json`}
              target="_blank"
              rel="noreferrer"
            >
              {t.openApiSpecBtn}
            </a>
          </div>
        </div>
      </div>}

      {/* REGISTER NEW FAN MODAL */}
      {showRegister && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={t.registerModalTitle}>
          <div className="modal-sheet">
            <div className="modal-header">
              <strong className="display" style={{ fontSize: 17 }}>
                {t.registerModalTitle}
              </strong>
              <button
                type="button"
                style={{ background: "transparent", border: "none", color: "#fff", cursor: "pointer" }}
                disabled={registering} aria-label={t.closeBtn} onClick={closeRegistration}
              >
                <CloseIcon size={20} />
              </button>
            </div>
            <div className="modal-body">
              <input
                className="field-input"
                aria-label={t.registerNamePlaceholder} placeholder={t.registerNamePlaceholder}
                autoComplete="name" maxLength={100} disabled={registering}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <input
                className="field-input"
                aria-label={t.registerEmailPlaceholder} placeholder={t.registerEmailPlaceholder}
                autoComplete="email" type="email" maxLength={254} disabled={registering}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              <input
                className="field-input"
                aria-label={t.registerPhonePlaceholder} placeholder={t.registerPhonePlaceholder}
                autoComplete="tel" type="tel" maxLength={32} disabled={registering}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
              />
              <input
                className="field-input"
                aria-label={t.registerGovPlaceholder} placeholder={t.registerGovPlaceholder}
                autoComplete="off" maxLength={256} disabled={registering}
                value={govId}
                onChange={(e) => setGovId(e.target.value)}
              />
              <button
                type="button"
                className="pill-btn green full"
                disabled={busy}
                onClick={() => void register()}
              >
                {demo ? t.registerSubmitBtn : t.sendCode}
              </button>
              {registerError && <p role="alert">{registerError}</p>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
