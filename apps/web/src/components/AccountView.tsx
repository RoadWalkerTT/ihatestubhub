"use client";

import { getInitials, useSite } from "./Site";
import { useState } from "react";
import { IdentityVerification } from "./IdentityVerification";
import { FanSignIn } from "./FanSignIn";
import { API_BASE, formatCents, type HealthStatus, type IdentityRecord } from "@/lib/api";
import { messagesFor } from "@/lib/operations-messages";
import { verificationLabel, type LocaleKey, type UiStrings } from "@/lib/i18n";
import { CheckCircleIcon, CloseIcon, ShieldIcon, WalletIcon } from "./Icons";

interface AccountViewProps {
  t: UiStrings;
  locale: LocaleKey;
  health: HealthStatus | null;
  identities: IdentityRecord[];
  sessionIdentity: IdentityRecord | null;
  busy: boolean;
  resetting: boolean;
  onSessionChange: (identity: IdentityRecord) => void;
  onLogout: () => void;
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
  locale,
  health,
  identities,
  sessionIdentity,
  busy,
  resetting,
  onSessionChange,
  onLogout,
  onSwitchIdentity,
  onRegisterFan,
  onGdprErase,
  onResetSandbox
}: AccountViewProps) {
  const { site } = useSite();
  const [showRegister, setShowRegister] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("+14158829901");
  const [govId, setGovId] = useState("");

  const work = messagesFor(locale);
  if (health && !health.demoSandboxMode && !sessionIdentity) {
    return <FanSignIn t={t} work={work} onSessionChange={onSessionChange} />;
  }
  function roleLabel(role?: IdentityRecord["role"]) {
    if (!role || role === "FAN") return t.fan;
    if (role === "GATE_STAFF") return t.staff;
    if (role === "ORGANIZER_ADMIN") return t.admin;
    return work[role];
  }

  const visibleIdentities = identities.filter((i) => !i.email.endsWith("@anonymized.invalid"));

  return (
    <div className="page-container">
      <div className="account-grid">
        {/* CARD 1: PROFILE INFO (Matches Fans First Screenshot #6 Top Card!) */}
        <div className="navy-cap-card">
          <div className="profile-hero-cap">
            <div className="profile-avatar-lg">
              {getInitials(sessionIdentity?.displayName ?? site.title)}
            </div>
            <div>
              <div className="display" style={{ fontSize: 20, fontWeight: 800 }}>
                {sessionIdentity?.displayName.split("(")[0]?.trim() ?? t.guest}
              </div>
              <div style={{ fontSize: 12.5, opacity: 0.82, marginTop: 2 }}>
                {t.memberIdPrefix} #{sessionIdentity?.id.slice(-8) ?? "--------"} ·{" "}
                <strong style={{ color: "var(--gold-400)" }}>{roleLabel(sessionIdentity?.role)}</strong>
              </div>
            </div>
          </div>

          <div>
            <div className="account-row">
              <a className="pill-btn navy sm" href="/organizer">{t.admin}</a>
              <a className="pill-btn white sm" href="/staff">{t.opsTabScanner}</a>
            </div>
            <div className="account-row">
              <div>
                <div style={{ fontSize: 11.5, color: "var(--text-muted)", fontWeight: 700 }}>
                  {t.emailLabel}
                </div>
                <div style={{ fontWeight: 600, marginTop: 2, overflowWrap: "anywhere" }}>
                  {sessionIdentity?.email ?? "—"}
                </div>
              </div>
              <span className="verified-check">
                <CheckCircleIcon size={16} />
                <span>{t.verifiedLabel}</span>
              </span>
            </div>

            {health?.demoSandboxMode && sessionIdentity?.verificationLevel !== "EMAIL_ONLY" && <div className="account-row">
              <div>
                <div style={{ fontSize: 11.5, color: "var(--text-muted)", fontWeight: 700 }}>
                  {t.phoneLabel}
                </div>
                <div style={{ fontWeight: 600, marginTop: 2 }}>{sessionIdentity ? t.carrier : "—"}</div>
              </div>
              <span className="verified-check">
                <CheckCircleIcon size={16} />
                <span>{t.verifiedLabel}</span>
              </span>
            </div>}

            <div className="account-row">
              <span style={{ color: "var(--text-secondary)", fontWeight: 600 }}>{t.kycTierLabel}</span>
              <span className="tag-pill navy">{verificationLabel(sessionIdentity?.verificationLevel, t)}</span>
            </div>

            <div className="account-row">
              <span style={{ color: "var(--text-secondary)", fontWeight: 600 }}>{t.passkeyLabel}</span>
              <span className={`tag-pill ${sessionIdentity?.passkeyRegistered ? "green" : "gold"}`}>
                {sessionIdentity?.passkeyRegistered ? `Ed25519 · ${t.verifiedLabel}` : `OTP · ${t.ready}`}
              </span>
            </div>

            <div style={{ padding: "16px 22px 20px" }} className="stack-sm">
              <button
                type="button"
                className="pill-btn navy full sm"
                disabled={busy || !health}
                onClick={health?.demoSandboxMode ? () => setShowRegister(true) : onLogout}
              >
                {health?.demoSandboxMode ? t.registerNewFanBtn : work.signOut}
              </button>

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

        {health?.hostedVerification && sessionIdentity?.role === "FAN" && (
          <IdentityVerification key={sessionIdentity.id} identity={sessionIdentity} t={t} onUpdate={onSessionChange} />
        )}

        {health?.demoSandboxMode && <div className="navy-cap-card">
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
                {formatCents(sessionIdentity?.storeCreditCents ?? 0, site.currency, t.intlLocale)}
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
      </div>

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
                    {roleLabel(id.role)}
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
                disabled={busy || resetting}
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
      {health?.demoSandboxMode && showRegister && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={t.registerModalTitle}>
          <div className="modal-sheet">
            <div className="modal-header">
              <strong className="display" style={{ fontSize: 17 }}>
                {t.registerModalTitle}
              </strong>
              <button
                type="button"
                style={{ background: "transparent", border: "none", color: "#fff", cursor: "pointer" }}
                onClick={() => setShowRegister(false)}
              >
                <CloseIcon size={20} />
              </button>
            </div>
            <div className="modal-body">
              <input
                className="field-input"
                placeholder={t.registerNamePlaceholder}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <input
                className="field-input"
                placeholder={t.registerEmailPlaceholder}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              <input
                className="field-input"
                placeholder={t.registerPhonePlaceholder}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
              />
              <input
                className="field-input"
                placeholder={t.registerGovPlaceholder}
                value={govId}
                onChange={(e) => setGovId(e.target.value)}
              />
              <button
                type="button"
                className="pill-btn green full"
                disabled={busy}
                onClick={async () => {
                  const ok = await onRegisterFan({
                    displayName: name,
                    email,
                    phoneNumber: phone,
                    govIdToken: govId || undefined
                  });
                  if (ok) {
                    setShowRegister(false);
                    setName("");
                    setEmail("");
                    setGovId("");
                  }
                }}
              >
                {t.registerSubmitBtn}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
