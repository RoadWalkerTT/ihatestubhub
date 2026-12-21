import { createContext, useContext, useMemo } from "react";
import type { LocaleKey } from "@/lib/i18n";
import { messagesFor, type OperationsText } from "@/lib/operations-messages";

export const WorkspaceLocale = createContext<LocaleKey>("en");

export function useOperations() {
  const locale = useContext(WorkspaceLocale);
  const t = useMemo(() => messagesFor(locale), [locale]);
  return { locale, t };
}

export function displayError(t: OperationsText, e: unknown, fallback = t.failed) {
  const msg = e instanceof Error ? e.message : "";
  if (Object.values(t).includes(msg)) return msg;
  const reason = msg.split(" · ")[0];
  if (/^[A-Z]+(?:_[A-Z]+)+$/.test(reason)) {
    return `[${reason}] ${reason === "DUPLICATE_SCAN" ? t.blocked : t.invalidPass}`;
  }
  if (/OTP challenge|OTP verification code/.test(msg)) return t.invalidCode;
  if (/code delivery|Identity not found|identity is suspended/i.test(msg)) return t.deliveryFailed;
  if (/Rate limit/.test(msg)) return t.slowDown;
  if (/session token|Authentication required/.test(msg)) return t.sessionExpired;
  if (msg === "Hosting account unavailable.") return t.hostingUnavailable;
  if (msg === "Hosting plan requires attention.") return t.hostingBlocked;
  if (msg === "Monthly hosting event limit reached.") return t.hostingLimit;
  if (msg.startsWith("Member changed")) return t.memberConflict;
  if (msg.startsWith("Another organizer")) return t.conflict;
  if (msg.startsWith("This staff member already")) return t.duplicate;
  if (msg.startsWith("Use a separate work")) return t.separate;
  if (msg.startsWith("Invitation expired")) return t.unavailable;
  if (/active assignment|assignment has been revoked|Assignment unavailable/.test(msg)) return t.noAccess;
  if (msg.startsWith("Sync and report an empty queue")) return t.retirePending;
  if (msg.startsWith("This report changed")) return t.changedReport;
  if (msg.includes("SITE_CONFIG_JSON")) return t.invalidFile;
  if (e instanceof TypeError) return t.failed;
  return fallback;
}
