import crypto from "node:crypto";
import { and, eq, gte, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import { ed25519 } from "@noble/curves/ed25519";
import { hexToBytes } from "@noble/hashes/utils";
import type { DeliverCode } from "../adapters/code-delivery.js";
import type { AppDb } from "../db/client.js";
import { authChallenges, authSessions, identities } from "../db/schema.js";

export type { UserRole } from "@ihatestubhub/core";

function uid(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function timingSafeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "hex");
  const bufB = Buffer.from(b, "hex");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export class InvalidSessionError extends Error {
  constructor() {
    super("Invalid or expired session token.");
  }
}

// Use this predicate on the identities/auth_sessions join for standalone
// authentication and for writes that authenticate in the same statement.
export function activeSession(rawToken: string, now = new Date()) {
  return and(
    eq(authSessions.tokenHash, sha256Hex(rawToken)),
    isNull(authSessions.revokedAt),
    gte(authSessions.expiresAt, now),
    eq(authSessions.accessRevision, identities.accessRevision),
    eq(identities.isBanned, false),
    ne(identities.role, "INACTIVE")
  );
}

export class AuthService {
  private readonly isProduction: boolean;
  private readonly allowSandboxOtpPreview: boolean;

  constructor(
    private readonly db: AppDb,
    private readonly options?: { isProduction?: boolean; allowSandboxOtpPreview?: boolean; deliverCode?: DeliverCode }
  ) {
    this.isProduction = options?.isProduction ?? process.env.NODE_ENV === "production";
    this.allowSandboxOtpPreview =
      options?.allowSandboxOtpPreview ?? process.env.DEMO_SANDBOX_MODE === "true";
  }

  async requestFanCode(email: string, now = new Date()) {
    const normalized = email.trim().toLowerCase();
    await this.db.delete(authChallenges).where(and(
      eq(authChallenges.kind, "FAN_SIGNUP"), lt(authChallenges.expiresAt, now)
    ));
    const [ident] = await this.db.select().from(identities).where(eq(identities.email, normalized));
    if (ident && ident.role !== "FAN") throw new Error("Use the work sign-in page for this account.");
    return this.sendCode(normalized, now, ident);
  }

  async requestOtp(email: string, now = new Date()) {
    const normalized = email.trim().toLowerCase();
    const [ident] = await this.db.select().from(identities).where(eq(identities.email, normalized));
    if (!ident) {
      throw new Error("Identity not found for this email. Register a verified identity first.");
    }
    return this.sendCode(normalized, now, ident);
  }

  private async sendCode(normalized: string, now: Date, ident?: typeof identities.$inferSelect) {
    if (ident?.role === "INACTIVE") throw new Error("Identity not found for this email.");
    if (ident?.isBanned) {
      throw new Error("Identity is suspended by anti-scalping risk controls.");
    }

    const otpCode = String(crypto.randomInt(100000, 999999));
    const challengeId = uid("chl");
    const expiresAt = new Date(now.getTime() + 10 * 60 * 1000);

    await this.db.insert(authChallenges).values({
      id: challengeId,
      identityId: ident?.id,
      signupEmail: ident ? null : normalized,
      accessRevision: ident?.accessRevision ?? 0,
      kind: ident ? "OTP" : "FAN_SIGNUP",
      codeHash: sha256Hex(otpCode),
      expiresAt
    });

    if (this.isProduction && !this.allowSandboxOtpPreview) {
      try {
        if (!this.options?.deliverCode) throw new Error();
        await this.options.deliverCode(normalized, otpCode, expiresAt);
      } catch {
        await this.db.delete(authChallenges).where(eq(authChallenges.id, challengeId));
        throw new Error("Sign-in code delivery is unavailable. Contact the organizer.");
      }
    }

    return {
      challengeId,
      expiresAt,
      // Expose OTP preview ONLY in non-production dev/test OR explicit DEMO_SANDBOX_MODE=true
      devPreviewCode: !this.isProduction || this.allowSandboxOtpPreview ? otpCode : undefined
    };
  }

  async verifyOtp(input: { challengeId: string; code: string; now?: Date }) {
    const now = input.now ?? new Date();
    const [challenge] = await this.db.update(authChallenges)
      .set({ attempts: sql`${authChallenges.attempts} + 1` })
      .where(and(eq(authChallenges.id, input.challengeId), inArray(authChallenges.kind, ["OTP", "FAN_SIGNUP"]),
        isNull(authChallenges.consumedAt), lt(authChallenges.attempts, 5))).returning();
    if (!challenge) throw new Error("Invalid or already consumed OTP challenge.");
    if (challenge.expiresAt.getTime() <= now.getTime()) throw new Error("OTP challenge has expired.");
    if (!timingSafeEqualHex(challenge.codeHash, sha256Hex(input.code.trim()))) {
      throw new Error("Invalid OTP verification code.");
    }
    const [consumed] = await this.db.update(authChallenges).set({ consumedAt: now, signupEmail: null })
      .where(and(eq(authChallenges.id, challenge.id), isNull(authChallenges.consumedAt)))
      .returning();
    if (!consumed) throw new Error("Invalid or already consumed OTP challenge.");
    if (challenge.kind === "FAN_SIGNUP" && challenge.signupEmail) {
      // A staff invitation or another signup might have claimed the address.
      // Never reuse a signup code to enter an existing account.
      const id = uid("ident");
      const [fan] = await this.db.insert(identities).values({
        id, email: challenge.signupEmail, role: "FAN", displayName: "Fan",
        phoneHash: `none-${id}`, identityDedupHash: `email-${id}`,
        verificationLevel: "EMAIL_ONLY"
      }).onConflictDoNothing().returning();
      if (!fan) throw new Error("Account changed. Request another sign-in code.");
      return this.mintSession(fan.id, now, fan.accessRevision);
    }
    if (!challenge.identityId) throw new Error("Invalid OTP challenge.");
    return this.mintSession(challenge.identityId, now, challenge.accessRevision);
  }

  async registerPasskey(input: { identityId: string; publicKeyHex: string; accessRevision?: number }) {
    if (!/^[0-9a-fA-F]{64}$/.test(input.publicKeyHex)) {
      throw new Error("Passkey publicKeyHex must be a valid 32-byte (64-hex-char) Ed25519 key.");
    }
    const [updated] = await this.db
      .update(identities)
      .set({
        passkeyRegistered: true,
        passkeyPublicKeyHex: input.publicKeyHex.toLowerCase()
      })
      .where(and(eq(identities.id, input.identityId), eq(identities.accessRevision, input.accessRevision ?? 0)))
      .returning();
    if (!updated) throw new Error("Identity not found.");
    return updated;
  }

  async requestPasskeyChallenge(email: string, now = new Date()) {
    const normalized = email.trim().toLowerCase();
    const [ident] = await this.db.select().from(identities).where(eq(identities.email, normalized));
    if (!ident || !ident.passkeyPublicKeyHex) {
      throw new Error("No registered Passkey found for this email.");
    }
    if (ident.isBanned || ident.role === "INACTIVE") throw new Error("Identity is banned.");

    const nonceHex = crypto.randomBytes(32).toString("hex");
    const challengeId = uid("pkc");
    const expiresAt = new Date(now.getTime() + 5 * 60 * 1000);

    await this.db.insert(authChallenges).values({
      id: challengeId,
      identityId: ident.id,
      accessRevision: ident.accessRevision,
      kind: "PASSKEY",
      codeHash: nonceHex,
      expiresAt
    });

    return { challengeId, challengeHex: nonceHex, expiresAt };
  }

  async verifyPasskeyLogin(input: { challengeId: string; signatureHex: string; now?: Date }) {
    const now = input.now ?? new Date();
    const [challenge] = await this.db
      .select()
      .from(authChallenges)
      .where(
        and(
          eq(authChallenges.id, input.challengeId),
          eq(authChallenges.kind, "PASSKEY"),
          isNull(authChallenges.consumedAt)
        )
      );

    if (!challenge?.identityId) throw new Error("Invalid or already used Passkey challenge.");
    if (challenge.expiresAt.getTime() < now.getTime()) {
      throw new Error("Passkey challenge expired.");
    }

    const [ident] = await this.db
      .select()
      .from(identities)
      .where(eq(identities.id, challenge.identityId));
    if (!ident || !ident.passkeyPublicKeyHex) {
      throw new Error("Registered Passkey not found.");
    }

    let valid = false;
    try {
      valid = ed25519.verify(
        hexToBytes(input.signatureHex),
        hexToBytes(challenge.codeHash),
        hexToBytes(ident.passkeyPublicKeyHex)
      );
    } catch {
      valid = false;
    }

    if (!valid) throw new Error("Passkey cryptographic signature verification failed.");

    await this.db
      .update(authChallenges)
      .set({ consumedAt: now })
      .where(eq(authChallenges.id, challenge.id));

    return this.mintSession(ident.id, now, challenge.accessRevision);
  }

  async mintSession(identityId: string, now = new Date(), expectedRevision?: number) {
    const [ident] = await this.db.select().from(identities).where(eq(identities.id, identityId));
    if (!ident) throw new Error("Identity not found.");
    if (ident.isBanned || ident.role === "INACTIVE") throw new Error("Identity is banned.");

    // A role change can race a successful sign-in. Never mint a session for
    // the new role from a challenge issued under an earlier grant.
    if (expectedRevision !== undefined && ident.accessRevision !== expectedRevision) {
      throw new Error("Access changed. Sign in again.");
    }
    const rawToken = `fth_${crypto.randomBytes(32).toString("hex")}`;
    const sessionId = uid("ses");
    const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

    await this.db.insert(authSessions).values({
      id: sessionId,
      identityId: ident.id,
      accessRevision: ident.accessRevision,
      tokenHash: sha256Hex(rawToken),
      expiresAt
    });

    return {
      sessionId,
      sessionToken: rawToken,
      expiresAt,
      identity: ident
    };
  }

  async resolveSession(rawToken: string, now = new Date()) {
    // Check the session and its current role revision in one database snapshot.
    const [row] = await this.db
      .select({ sessionId: authSessions.id, identity: identities })
      .from(authSessions)
      .innerJoin(identities, eq(identities.id, authSessions.identityId))
      .where(activeSession(rawToken, now));
    return row ?? null;
  }

  async revokeSession(rawToken: string, now = new Date()) {
    const tokenHash = sha256Hex(rawToken);
    await this.db
      .update(authSessions)
      .set({ revokedAt: now })
      .where(eq(authSessions.tokenHash, tokenHash));
  }
}
