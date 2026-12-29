import crypto from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { ed25519 } from "@noble/curves/ed25519";
import { hexToBytes } from "@noble/hashes/utils";
import type { MailDelivery } from "../adapters/mail.js";
import { isSandboxDatabase, type AppDb } from "../db/client.js";
import { authChallenges, authSessions, identities } from "../db/schema.js";

export type UserRole = "FAN" | "ORGANIZER_ADMIN" | "GATE_STAFF";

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

const OTP_ATTEMPTS = 5;
const OTP_COOLDOWN_MS = 60_000;
const OTP_PENDING = "pending";

export class AuthService {
  private readonly allowSandboxOtpPreview: boolean;

  private readonly mail?: MailDelivery;
  private readonly otpKey: string | Buffer;

  constructor(
    private readonly db: AppDb,
    options?: { allowSandboxOtpPreview?: boolean; mail?: MailDelivery }
  ) {
    const sandbox = isSandboxDatabase(db);
    this.allowSandboxOtpPreview = options?.allowSandboxOtpPreview === true && sandbox;
    this.mail = sandbox ? undefined : options?.mail;
    const pepper = process.env.IDENTITY_PEPPER?.trim();
    if (this.mail && process.env.NODE_ENV === "production" && !pepper) {
      throw new Error("IDENTITY_PEPPER is required for email sign-in.");
    }
    this.otpKey = pepper || crypto.randomBytes(32);
  }

  private otpHash(id: string, code: string) {
    return crypto.createHmac("sha256", this.otpKey).update(`ticket-otp-v1:${id}:${code}`).digest("hex");
  }

  async requestOtp(email: string, now = new Date()) {
    const normalized = email.trim().toLowerCase();
    const challengeId = "chl_" + crypto.randomBytes(16).toString("hex");
    const expiresAt = new Date(now.getTime() + 10 * 60_000);
    const response = { challengeId, expiresAt, devPreviewCode: undefined as string | undefined };
    if (!this.allowSandboxOtpPreview && !this.mail) return response;

    const code = String(crypto.randomInt(100000, 1000000));
    const codeHash = this.otpHash(challengeId, code);
    const issued = await this.db.transaction(async tx => {
      // Serialize requests across processes, taking the identity lock before any
      // challenge lock, in the same order as account erasure and verification.
      const [ident] = await tx.select({ id: identities.id }).from(identities)
        .where(and(eq(identities.email, normalized), eq(identities.isBanned, false))).for("update");
      if (!ident) return false;
      const forAccount = and(eq(authChallenges.identityId, ident.id), eq(authChallenges.kind, "OTP"));
      if (!this.allowSandboxOtpPreview) {
        const [recent] = await tx.select({ id: authChallenges.id }).from(authChallenges)
          .where(and(forAccount, gt(authChallenges.createdAt, new Date(now.getTime() - OTP_COOLDOWN_MS))))
          .limit(1);
        if (recent) return false;
      }
      await tx.update(authChallenges).set({ consumedAt: now })
        .where(and(forAccount, isNull(authChallenges.consumedAt)));
      await tx.insert(authChallenges).values({
        id: challengeId, identityId: ident.id, kind: "OTP", expiresAt, createdAt: now,
        codeHash: this.allowSandboxOtpPreview ? codeHash : OTP_PENDING
      });
      return true;
    });

    if (issued && this.allowSandboxOtpPreview) response.devPreviewCode = code;
    if (issued && this.mail) {
      // SMTP/provider response time must not reveal which accounts exist.
      // A failed or interrupted delivery leaves an unusable challenge.
      void this.deliverCode(this.mail, normalized, challengeId, code, codeHash);
    }
    return response;
  }

  private async deliverCode(mail: MailDelivery, to: string, id: string, code: string, codeHash: string) {
    try {
      await mail.sendCode({ to, code });
      // A delayed delivery cannot re-enable a replaced or erased challenge.
      await this.db.update(authChallenges).set({ codeHash }).where(and(
        eq(authChallenges.id, id), eq(authChallenges.codeHash, OTP_PENDING), isNull(authChallenges.consumedAt)
      ));
    } catch {
      // Keep mail failures private. The normal resend cooldown still applies.
    }
  }

  async verifyOtp(input: { challengeId: string; code: string; now?: Date; replaceToken?: string }) {
    const session = await this.db.transaction(async tx => {
      const [owner] = await tx.select({ id: identities.id }).from(identities)
        .innerJoin(authChallenges, eq(authChallenges.identityId, identities.id))
        .where(and(eq(authChallenges.id, input.challengeId), eq(authChallenges.kind, "OTP"),
          eq(identities.isBanned, false))).for("update", { of: identities });
      if (!owner) return null;

      const [challenge] = await tx.select().from(authChallenges).where(and(
        eq(authChallenges.id, input.challengeId), eq(authChallenges.identityId, owner.id),
        isNull(authChallenges.consumedAt)
      )).for("update");
      const now = input.now ?? new Date();
      if (!challenge || challenge.codeHash === OTP_PENDING || challenge.failedAttempts >= OTP_ATTEMPTS ||
          challenge.expiresAt <= now) return null;

      if (!timingSafeEqualHex(challenge.codeHash, this.otpHash(challenge.id, input.code.trim()))) {
        const failedAttempts = challenge.failedAttempts + 1;
        await tx.update(authChallenges)
          .set({ failedAttempts, consumedAt: failedAttempts === OTP_ATTEMPTS ? now : null })
          .where(eq(authChallenges.id, challenge.id));
        return null;
      }
      return this.completeLogin(tx, challenge.id, now, input.replaceToken);
    });

    // Throw outside the transaction so wrong guesses count even on an HTTP error.
    if (!session) throw new Error("Invalid or expired sign-in code.");
    return session;
  }

  async registerPasskey(input: { identityId: string; publicKeyHex: string }) {
    if (!/^[0-9a-fA-F]{64}$/.test(input.publicKeyHex)) {
      throw new Error("Passkey publicKeyHex must be a valid 32-byte (64-hex-char) Ed25519 key.");
    }
    const [updated] = await this.db
      .update(identities)
      .set({
        passkeyRegistered: true,
        passkeyPublicKeyHex: input.publicKeyHex.toLowerCase()
      })
      .where(eq(identities.id, input.identityId))
      .returning();
    if (!updated) throw new Error("Identity not found.");
    return updated;
  }

  async requestPasskeyChallenge(email: string, now = new Date()) {
    const normalized = email.trim().toLowerCase();
    const [ident] = await this.db.select().from(identities).where(eq(identities.email, normalized));
    const nonceHex = crypto.randomBytes(32).toString("hex");
    const challengeId = uid("pkc");
    const expiresAt = new Date(now.getTime() + 5 * 60 * 1000);

    if (!ident?.passkeyPublicKeyHex || ident.isBanned) {
      return { challengeId, challengeHex: nonceHex, expiresAt };
    }

    await this.db.insert(authChallenges).values({
      id: challengeId,
      identityId: ident.id,
      kind: "PASSKEY",
      codeHash: nonceHex,
      expiresAt
    });

    return { challengeId, challengeHex: nonceHex, expiresAt };
  }

  async verifyPasskeyLogin(input: { challengeId: string; signatureHex: string; now?: Date; replaceToken?: string }) {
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

    if (!challenge) throw new Error("Invalid or already used Passkey challenge.");
    if (challenge.expiresAt.getTime() <= now.getTime()) {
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

    return this.db.transaction(tx => this.completeLogin(tx, challenge.id, now, input.replaceToken));
  }

  // Consume once, retire the previous browser session and mint its replacement together.
  // A concurrent logout, account switch or replay must not set another session cookie.
  private async completeLogin(tx: AppDb, challengeId: string, now: Date, replaceToken?: string) {
    const [challenge] = await tx.update(authChallenges).set({ consumedAt: now })
      .where(and(eq(authChallenges.id, challengeId), isNull(authChallenges.consumedAt),
        gt(authChallenges.expiresAt, now))).returning();
    if (!challenge) throw new Error("Challenge expired or already used.");

    if (replaceToken) {
      const [previous] = await tx.update(authSessions).set({ revokedAt: now })
        .where(and(eq(authSessions.tokenHash, sha256Hex(replaceToken)), isNull(authSessions.revokedAt),
          gt(authSessions.expiresAt, now))).returning();
      if (!previous) throw new Error("Session changed. Sign in again.");
    }

    return new AuthService(tx).mintSession(challenge.identityId, now);
  }

  async mintSession(identityId: string, now = new Date()) {
    const [ident] = await this.db.select().from(identities).where(eq(identities.id, identityId));
    if (!ident) throw new Error("Identity not found.");
    if (ident.isBanned) throw new Error("Identity is banned.");

    const rawToken = `fth_${crypto.randomBytes(32).toString("hex")}`;
    const sessionId = uid("ses");
    const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

    await this.db.insert(authSessions).values({
      id: sessionId,
      identityId: ident.id,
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
    const [session] = await this.db
      .select({ sessionId: authSessions.id, identity: identities })
      .from(authSessions)
      .innerJoin(identities, eq(identities.id, authSessions.identityId))
      .where(and(eq(authSessions.tokenHash, sha256Hex(rawToken)), isNull(authSessions.revokedAt),
        gt(authSessions.expiresAt, now), eq(identities.isBanned, false)));
    return session ?? null;
  }

  async revokeSession(rawToken: string, now = new Date()) {
    const tokenHash = sha256Hex(rawToken);
    await this.db
      .update(authSessions)
      .set({ revokedAt: now })
      .where(eq(authSessions.tokenHash, tokenHash));
  }
}
