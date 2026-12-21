import crypto from "node:crypto";
import { meetsVerificationLevel, type IdentityVerificationLevel } from "@ihatestubhub/core";

export interface VerifiedIdentityInput {
  email: string;
  displayName: string;
  phoneNumber: string;
  govIdToken?: string;
  passkeyRegistered?: boolean;
}

export interface VerifiedIdentityOutput {
  phoneHash: string;
  identityDedupHash: string;
  verificationLevel: IdentityVerificationLevel;
}

export interface IdentityVerificationAdapter {
  verifyAndHash(input: VerifiedIdentityInput): Promise<VerifiedIdentityOutput>;
}

const VOIP_BLOCKLIST_PREFIXES = ["+1555", "+1999", "+886900000"];

/**
 * Development and seed data only. Format checks do not prove ownership.
 * Private customer upgrades use the hosted provider and its callback.
 */
export class DefaultIdentityAdapter implements IdentityVerificationAdapter {
  private readonly pepper: string;

  constructor(pepper?: string) {
    const resolved = pepper ?? process.env.IDENTITY_PEPPER?.trim();
    if (!resolved) {
      if (process.env.NODE_ENV === "production") {
        throw new Error("IDENTITY_PEPPER environment variable is required in production.");
      }
      // Ephemeral per-process random pepper for local dev (no hardcoded literal in source)
      this.pepper = crypto.randomBytes(32).toString("hex");
    } else {
      this.pepper = resolved;
    }
  }

  async verifyAndHash(input: VerifiedIdentityInput): Promise<VerifiedIdentityOutput> {
    const normalizedPhone = input.phoneNumber.replace(/[\s\-()]/g, "");
    if (!/^\+[1-9]\d{6,14}$/.test(normalizedPhone)) {
      throw new Error("Phone number must follow E.164 format (e.g., +14155552671 or +886912345678).");
    }

    if (VOIP_BLOCKLIST_PREFIXES.some((prefix) => normalizedPhone.startsWith(prefix))) {
      throw new Error("Virtual/VoIP burner phone numbers are blocked by anti-scalping policy.");
    }

    const phoneHash = crypto
      .createHash("sha256")
      .update(`${this.pepper}:phone:${normalizedPhone}`)
      .digest("hex");

    const govIdPart = input.govIdToken?.trim();
    const verificationLevel: IdentityVerificationLevel = govIdPart
      ? "GOV_ID_KYC"
      : "SMS_CARRIER_VERIFIED";

    const dedupSource = govIdPart
      ? `${this.pepper}:gov:${govIdPart.toLowerCase()}`
      : `${this.pepper}:phone:${normalizedPhone}`;

    const identityDedupHash = crypto.createHash("sha256").update(dedupSource).digest("hex");

    return {
      phoneHash,
      identityDedupHash,
      verificationLevel
    };
  }
}

type Verification = { verificationLevel: string; verificationExpiresAt: Date | null };

export function effectiveVerificationLevel(account: Verification): IdentityVerificationLevel {
  if (account.verificationExpiresAt && account.verificationExpiresAt.getTime() <= Date.now()) return "EMAIL_ONLY";
  return account.verificationLevel as IdentityVerificationLevel;
}

export function isVerifiedFan(
  account: (Verification & { role: string; isBanned: boolean }) | undefined,
  required: IdentityVerificationLevel
) {
  return (
    account?.role === "FAN" &&
    !account.isBanned &&
    meetsVerificationLevel(effectiveVerificationLevel(account), required)
  );
}
