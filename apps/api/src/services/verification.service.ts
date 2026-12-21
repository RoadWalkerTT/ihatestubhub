import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray, ne } from "drizzle-orm";
import { z } from "zod";
import { meetsVerificationLevel } from "@ihatestubhub/core";
import { effectiveVerificationLevel } from "../adapters/identity.js";
import {
  verificationMethod,
  type VerificationConfig,
  type VerificationMethod
} from "../adapters/hosted-identity.js";
import { databaseCompany, type AppDb } from "../db/client.js";
import { identities, identityChecks } from "../db/schema.js";

const levels = { sms: "SMS_CARRIER_VERIFIED", kyc: "GOV_ID_KYC" } as const;
const binding = { checkId: z.uuid(), method: verificationMethod };
export const verificationResult = z.discriminatedUnion("status", [
  z.strictObject({
    ...binding,
    status: z.literal("verified"),
    subject: z.string().regex(/^[a-zA-Z0-9_-]{16,256}$/),
    validUntil: z.iso.datetime()
  }),
  z.strictObject({ ...binding, status: z.enum(["failed", "revoked"]) })
]);

type Fan = typeof identities.$inferSelect;
const digest = (token: string) => createHash("sha256").update(token).digest("hex");
const invalid = () => new Error("Invalid or inactive verification check.");

export class VerificationService {
  constructor(
    private readonly db: AppDb,
    private readonly config?: VerificationConfig
  ) {}

  methods(fan: Fan) {
    return verificationMethod.options.filter(
      (method) =>
        this.config?.providers[method] &&
        !meetsVerificationLevel(effectiveVerificationLevel(fan), levels[method])
    );
  }

  async status(fan: Fan) {
    const [check] = await this.db
      .select({
        checkId: identityChecks.id,
        status: identityChecks.status,
        method: identityChecks.method,
        expiresAt: identityChecks.expiresAt
      })
      .from(identityChecks)
      .where(
        and(eq(identityChecks.identityId, fan.id), inArray(identityChecks.status, ["pending", "failed"]))
      );
    return {
      methods: this.methods(fan),
      check: check
        ? {
            checkId: check.checkId,
            method: check.method,
            status: check.status === "pending" && check.expiresAt <= new Date() ? "expired" : check.status
          }
        : null
    };
  }

  async start(fan: Fan, method: VerificationMethod) {
    const provider = this.config?.providers[method];
    if (!provider) throw new Error("Verification method is unavailable.");
    const checkId = randomUUID();
    const callbackToken = randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + 15 * 60000);
    // Serialize replacement and callback on the account. Keep an existing
    // verified method valid while a stronger check is in progress.
    await this.db.transaction(async (tx) => {
      const [actor] = await tx.select().from(identities).where(eq(identities.id, fan.id)).for("update");
      if (
        !actor ||
        actor.role !== "FAN" ||
        actor.isBanned ||
        actor.accessRevision !== fan.accessRevision ||
        !this.methods(actor).includes(method)
      )
        throw invalid();
      await tx
        .delete(identityChecks)
        .where(
          and(eq(identityChecks.identityId, fan.id), inArray(identityChecks.status, ["pending", "failed"]))
        );
      await tx.insert(identityChecks).values({
        id: checkId,
        callbackHash: digest(callbackToken),
        identityId: fan.id,
        accessRevision: actor.accessRevision,
        method,
        status: "pending",
        expiresAt
      });
    });
    try {
      const url = await provider.start({ checkId, method, expiresAt, callbackToken });
      const link = URL.parse(url);
      if (
        !link ||
        link.protocol !== "https:" ||
        link.username ||
        link.password ||
        url.includes(callbackToken)
      )
        throw invalid();
      return { checkId, url: link.href, expiresAt };
    } catch {
      await this.db
        .delete(identityChecks)
        .where(and(eq(identityChecks.id, checkId), eq(identityChecks.status, "pending")));
      throw new Error("Could not start verification. Try again later.");
    }
  }

  async cancel(fan: Fan, checkId: string) {
    await this.db
      .delete(identityChecks)
      .where(
        and(
          eq(identityChecks.id, checkId),
          eq(identityChecks.identityId, fan.id),
          eq(identityChecks.status, "pending")
        )
      );
  }

  async receive(token: string, result: z.infer<typeof verificationResult>) {
    // Resolve the owner from the private callback credential, never from
    // submitted identity data. Check the binding again after acquiring the lock.
    const match = and(
      eq(identityChecks.id, result.checkId),
      eq(identityChecks.method, result.method),
      eq(identityChecks.callbackHash, digest(token))
    );
    const [binding] = await this.db
      .select({ owner: identityChecks.identityId })
      .from(identityChecks)
      .where(match);
    if (!binding) throw invalid();
    await this.db
      .transaction(async (tx) => {
        const [actor] = await tx
          .select()
          .from(identities)
          .where(eq(identities.id, binding.owner))
          .for("update");
        const [check] = await tx.select().from(identityChecks).where(match).for("update");
        if (
          !check ||
          !actor ||
          actor.role !== "FAN" ||
          actor.isBanned ||
          actor.accessRevision !== check.accessRevision
        )
          throw invalid();

        if (check.status === "verified" && result.status === "revoked") {
          await tx
            .update(identities)
            .set({ verificationLevel: "EMAIL_ONLY", verificationExpiresAt: null })
            .where(eq(identities.id, actor.id));
          await tx.update(identityChecks).set({ status: "revoked" }).where(eq(identityChecks.id, check.id));
          return;
        }
        // A delayed or duplicate notification can never extend a grant or undo a failure.
        if (check.status !== "pending") return;
        if (check.expiresAt <= new Date()) throw invalid();
        if (result.status !== "verified") {
          await tx.update(identityChecks).set({ status: "failed" }).where(eq(identityChecks.id, check.id));
          return;
        }
        const until = new Date(result.validUntil);
        if (!this.config || !this.methods(actor).includes(result.method) || until <= new Date())
          throw invalid();
        const fingerprint = createHmac("sha256", this.config.pepper)
          .update(JSON.stringify([databaseCompany(this.db) ?? "", result.method, result.subject]))
          .digest("hex");
        // The existing unique indexes prevent simultaneous claims of a single
        // mobile number or ID. No provider subject or document is stored.
        await tx
          .update(identities)
          .set({
            ...(result.method === "sms" ? { phoneHash: fingerprint } : { identityDedupHash: fingerprint }),
            verificationLevel: levels[result.method],
            verificationExpiresAt: until
          })
          .where(eq(identities.id, actor.id));
        await tx
          .delete(identityChecks)
          .where(and(eq(identityChecks.identityId, actor.id), ne(identityChecks.id, check.id)));
        await tx
          .update(identityChecks)
          .set({ status: "verified", expiresAt: until })
          .where(eq(identityChecks.id, check.id));
      })
      .catch(async (error: unknown) => {
        // A concurrent account may already own this provider subject. Keep the
        // unique index authoritative and let the customer retry another check.
        if (
          !(
            error instanceof Error &&
            error.cause &&
            typeof error.cause === "object" &&
            "code" in error.cause &&
            error.cause.code === "23505"
          )
        )
          throw error;
        await this.db
          .update(identityChecks)
          .set({ status: "failed" })
          .where(and(match, eq(identityChecks.status, "pending")));
        throw invalid();
      });
  }
}
