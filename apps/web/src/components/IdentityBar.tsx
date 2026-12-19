"use client";

import { useState } from "react";
import { formatCents, type EventRecord, type IdentityRecord } from "@/lib/api";
import type { UiStrings } from "@/lib/i18n";

interface IdentityBarProps {
  t: UiStrings;
  identities: IdentityRecord[];
  sessionIdentity: IdentityRecord | null;
  selectedEvent: EventRecord | null;
  busy: boolean;
  onSwitchIdentity: (email: string) => void;
  onRegisterFan: (payload: {
    displayName: string;
    email: string;
    phoneNumber: string;
    govIdToken?: string;
  }) => Promise<boolean>;
  onGdprErase: () => void;
}

function shortPersonaLabel(identity: IdentityRecord): string {
  const firstPart = identity.displayName.split("(")[0]?.trim() ?? identity.displayName;
  const words = firstPart.split(/\s+/);
  return words.slice(0, 2).join(" ");
}

function shortRoleTag(role: IdentityRecord["role"]): string {
  if (role === "ORGANIZER_ADMIN") return "ADMIN";
  if (role === "GATE_STAFF") return "STAFF";
  return "FAN";
}

export function IdentityBar({
  t,
  identities,
  sessionIdentity,
  selectedEvent,
  busy,
  onSwitchIdentity,
  onRegisterFan,
  onGdprErase
}: IdentityBarProps) {
  const [showRegister, setShowRegister] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("+14158829901");
  const [govId, setGovId] = useState("");

  // Order personas intuitively: Fans first, then Gate Staff, then Organizer Admin
  const sortedIdentities = [...identities]
    .filter((i) => !i.email.endsWith("@anonymized.invalid"))
    .sort((a, b) => {
      const rank = (r: IdentityRecord["role"]) =>
        r === "FAN" ? 0 : r === "GATE_STAFF" ? 1 : 2;
      return rank(a.role) - rank(b.role);
    });

  async function handleSubmit() {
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
  }

  return (
    <header className="masthead">
      <div>
        <span className="brand-kicker">{t.kickerText}</span>
        <h1 className="display brand-title">IHATESTUBHUB</h1>
        <p className="brand-sub">{t.subtitle}</p>
      </div>

      <div className="identity-box">
        <div className="row-gap" style={{ justifyContent: "space-between" }}>
          <span className="label-xs" style={{ marginBottom: 0 }}>
            {t.actingIdentity}
          </span>
          <div className="row-gap">
            {sessionIdentity && (
              <span
                className={`badge ${
                  sessionIdentity.role === "ORGANIZER_ADMIN"
                    ? "marigold"
                    : sessionIdentity.role === "GATE_STAFF"
                      ? "emerald"
                      : "ink"
                }`}
              >
                {sessionIdentity.role}
              </span>
            )}
            <button
              className="btn secondary sm"
              type="button"
              onClick={() => setShowRegister((v) => !v)}
            >
              {showRegister ? t.closeBtn : t.registerBtn}
            </button>
          </div>
        </div>

        <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 4 }}>
          {t.quickPersonaHint}
        </div>

        <div className="persona-pills" role="group" aria-label="Quick OTP Role Switcher">
          {sortedIdentities.map((id) => {
            const isActive = sessionIdentity?.id === id.id;
            return (
              <button
                key={id.id}
                type="button"
                className={`persona-pill ${isActive ? "active" : ""}`}
                disabled={busy}
                onClick={() => onSwitchIdentity(id.email)}
              >
                <span className="persona-role-tag">{shortRoleTag(id.role)}</span>
                <span>{shortPersonaLabel(id)}</span>
              </button>
            );
          })}
        </div>

        {sessionIdentity && (
          <div className="identity-meta">
            <span>
              {sessionIdentity.email} · {t.kycLabel}: {sessionIdentity.verificationLevel} ·{" "}
              {t.creditLabel}:{" "}
              {formatCents(
                sessionIdentity.storeCreditCents,
                selectedEvent?.currency ?? "USD",
                t.intlLocale
              )}
            </span>
            {selectedEvent?.policyConfig.gdprErasureEnabled && sessionIdentity.role === "FAN" && (
              <button
                type="button"
                className="badge crimson"
                style={{ cursor: "pointer" }}
                disabled={busy}
                onClick={onGdprErase}
              >
                {t.gdprEraseBtn}
              </button>
            )}
          </div>
        )}

        {showRegister && (
          <div
            className="stack-sm"
            style={{ marginTop: 12, paddingTop: 12, borderTop: "1.5px dashed var(--ink)" }}
          >
            <input
              className="input"
              placeholder={t.registerNamePlaceholder}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <input
              className="input"
              placeholder={t.registerEmailPlaceholder}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <input
              className="input"
              placeholder={t.registerPhonePlaceholder}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
            <input
              className="input"
              placeholder={t.registerGovPlaceholder}
              value={govId}
              onChange={(e) => setGovId(e.target.value)}
            />
            <button className="btn" type="button" disabled={busy} onClick={() => void handleSubmit()}>
              {t.registerSubmitBtn}
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
