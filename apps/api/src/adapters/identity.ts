import crypto from "node:crypto";
import type { IdentityVerificationLevel } from "@ihatestubhub/core";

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
 * Privacy-preserving identity verifier:
 * - Rejects known virtual/VoIP burner phone prefixes
 * - Stores ONLY irreversible salted SHA-256 hashes (raw phone/ID never hits DB)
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

const LEVEL_RANK: Record<IdentityVerificationLevel, number> = {
  EMAIL_ONLY: 0,
  SMS_CARRIER_VERIFIED: 1,
  GOV_ID_KYC: 2
};

export function meetsVerificationLevel(
  actual: IdentityVerificationLevel,
  required: IdentityVerificationLevel
): boolean {
  return LEVEL_RANK[actual] >= LEVEL_RANK[required];
}

export function isVerifiedFan(
  account: { role: string; isBanned: boolean; verificationLevel: string } | undefined,
  required: IdentityVerificationLevel
) {
  return (
    account?.role === "FAN" &&
    !account.isBanned &&
    meetsVerificationLevel(account.verificationLevel as IdentityVerificationLevel, required)
  );
}
