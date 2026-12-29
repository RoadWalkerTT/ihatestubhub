import { createHash, randomInt, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createLocalTestDatabase } from "./local-database.js";
import { createMailDelivery, type MailDelivery } from "../adapters/mail.js";
import { createDatabase, type DatabaseHandle } from "../db/client.js";
import { authChallenges, authSessions, identities } from "../db/schema.js";
import { AuthService } from "../services/auth.service.js";
import { PrivacyService } from "../services/privacy.service.js";

let handle: DatabaseHandle;
beforeAll(async () => { handle = await createLocalTestDatabase(); });
afterAll(async () => { await handle?.close(); });
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function fixture() {
  const id = randomUUID();
  const email = `${id}@example.invalid`;
  await handle.db.insert(identities).values({
    id, email, displayName: "Test fan", phoneHash: randomUUID(), identityDedupHash: randomUUID(),
    verificationLevel: "EMAIL_ONLY"
  });
  const inbox: string[] = [];
  const mail: MailDelivery = {
    async sendCode(input) {
      if (input.to !== email) throw new Error("Unexpected destination.");
      inbox.push(input.code);
    },
    async sendInvitation() { throw new Error("Unexpected invitation."); }
  };
  const auth = new AuthService(handle.db, { mail });
  const request = (at: Date) => auth.requestOtp(email.toUpperCase(), at);
  const challenge = async (challengeId: string) => {
    const [row] = await handle.db.select().from(authChallenges).where(eq(authChallenges.id, challengeId));
    return row;
  };
  const ready = (challengeId: string) => vi.waitFor(async () => {
    const row = await challenge(challengeId);
    expect(!!row && /^[a-f0-9]{64}$/.test(row.codeHash)).toBe(true);
  }, { interval: 5 });
  const verify = (challengeId: string, code: string, now?: Date) => auth.verifyOtp({ challengeId, code, now });
  return { id, email, inbox, mail, auth, request, challenge, ready, verify };
}

const start = new Date();
const after = (ms: number) => new Date(start.getTime() + ms);
const publicKeys = (result: unknown) => Object.keys(JSON.parse(JSON.stringify(result))).sort();

describe("Private email sign-in", () => {
  it("exposes the same response shape for known, unknown, unavailable and banned recipients", async () => {
    const f = await fixture();
    const known = await f.request(start);
    const unknown = await f.auth.requestOtp("missing@example.invalid", start);
    const unconfigured = await new AuthService(handle.db).requestOtp(f.email, start);
    await f.ready(known.challengeId);
    await handle.db.update(identities).set({ isBanned: true }).where(eq(identities.id, f.id));
    const banned = await f.request(after(60_000));
    for (const reply of [known, unknown, unconfigured, banned]) {
      expect(publicKeys(reply)).toEqual(["challengeId", "expiresAt"]);
      expect(reply.challengeId.length).toBe(36);
    }
    expect(f.inbox.length).toBe(1);
    await expect(f.verify(known.challengeId, f.inbox[0]!)).rejects.toThrow(/Invalid/);
  });

  it("uses a keyed digest, verifies across replicas and mints only one session on concurrent replay", async () => {
    vi.stubEnv("IDENTITY_PEPPER", randomUUID());
    const f = await fixture();
    const { challengeId, expiresAt } = await f.request(start);
    await f.ready(challengeId);
    const code = f.inbox[0]!;
    expect(/^\d{6}$/.test(code)).toBe(true);
    expect(expiresAt.getTime() - start.getTime()).toBe(600_000);
    const saved = await f.challenge(challengeId);
    expect(saved?.codeHash === createHash("sha256").update(code).digest("hex")).toBe(false);
    const replica = new AuthService(handle.db, { mail: f.mail });
    const attempts = await Promise.allSettled([
      replica.verifyOtp({ challengeId, code }), f.verify(challengeId, code)
    ]);
    expect(attempts.filter(a => a.status === "fulfilled")).toHaveLength(1);
    const sessions = await handle.db.select({ id: authSessions.id }).from(authSessions)
      .where(eq(authSessions.identityId, f.id));
    expect(sessions.length).toBe(1);
    await expect(f.verify(challengeId, code)).rejects.toThrow(/Invalid/);
  });

  it("persists five failed attempts even when guesses race and rejects the correct code afterward", async () => {
    const f = await fixture();
    const { challengeId } = await f.request(start);
    await f.ready(challengeId);
    const code = f.inbox[0]!;
    const wrong = (Number(code[0]) + 1) % 10 + code.slice(1);
    const failed = await Promise.allSettled(Array.from({ length: 6 }, () => f.verify(challengeId, wrong)));
    expect(failed.every(result => result.status === "rejected")).toBe(true);
    const locked = await f.challenge(challengeId);
    expect(locked?.failedAttempts).toBe(5);
    expect(!!locked?.consumedAt).toBe(true);
    await expect(f.verify(challengeId, code)).rejects.toThrow(/Invalid/);
  });

  it("rejects a valid code at its expiry boundary", async () => {
    const f = await fixture();
    const { challengeId, expiresAt } = await f.request(start);
    await f.ready(challengeId);
    await expect(f.verify(challengeId, f.inbox[0]!, expiresAt)).rejects.toThrow(/Invalid/);
  });

  it("serializes account cooldown and invalidates prior codes on resend", async () => {
    vi.stubEnv("IDENTITY_PEPPER", randomUUID());
    const f = await fixture();
    const replica = new AuthService(handle.db, { mail: f.mail });
    const a = await f.request(start);
    await f.ready(a.challengeId);
    const suppressed = await replica.requestOtp(f.email, after(59_999));
    expect(publicKeys(suppressed)).toEqual(publicKeys(a));
    expect(f.inbox.length).toBe(1);
    const next = await Promise.all([f.request(after(60_000)), replica.requestOtp(f.email, after(60_000))]);
    expect(f.inbox.length).toBe(2);
    await expect(f.verify(a.challengeId, f.inbox[0]!, after(60_001))).rejects.toThrow(/Invalid/);
    const [first, second] = next;
    const active = await f.challenge(first.challengeId) ? first : second;
    await f.ready(active.challengeId);
    const result = await f.verify(active.challengeId, f.inbox[1]!, after(60_001));
    expect(result.identity.id === f.id).toBe(true);
  });

  it("never activates a failed delivery and allows a fresh code after cooldown", async () => {
    const f = await fixture();
    const send = f.mail.sendCode;
    f.mail.sendCode = async input => {
      await send(input);
      throw new Error("Unconfirmed delivery.");
    };
    const failed = await f.request(start);
    expect(publicKeys(failed)).toEqual(["challengeId", "expiresAt"]);
    await expect(f.verify(failed.challengeId, f.inbox[0]!)).rejects.toThrow(/Invalid/);
    f.mail.sendCode = send;
    const fresh = await f.request(after(60_000));
    await f.ready(fresh.challengeId);
    expect((await f.verify(fresh.challengeId, f.inbox[1]!, after(60_001))).identity.id === f.id).toBe(true);
  });

  it.each(["resend", "erasure"])("keeps late mail unusable after %s", async transition => {
    const f = await fixture();
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const send = f.mail.sendCode;
    f.mail.sendCode = async input => {
      await send(input);
      await pending;
    };
    const old = await f.request(start);
    await expect(f.verify(old.challengeId, f.inbox[0]!)).rejects.toThrow(/Invalid/);
    if (transition === "resend") {
      f.mail.sendCode = send;
      const replacement = await f.request(after(60_000));
      await f.ready(replacement.challengeId);
    } else {
      await new PrivacyService(handle.db).eraseIdentityGdpr({ identityId: f.id });
    }
    finish();
    await new Promise(resolve => setImmediate(resolve));
    const oldRow = await f.challenge(old.challengeId);
    expect(!!oldRow?.consumedAt).toBe(true);
    await expect(f.verify(old.challengeId, f.inbox[0]!, after(60_001))).rejects.toThrow(/Invalid/);
  });

  it("never invokes a mail provider for a disposable demo", async () => {
    const demo = await createDatabase({ sandbox: true });
    try {
      const f = await fixture();
      const [fan] = await handle.db.select().from(identities).where(eq(identities.id, f.id));
      await demo.db.insert(identities).values(fan!);
      const auth = new AuthService(demo.db, { mail: f.mail, allowSandboxOtpPreview: true });
      const issued = await auth.requestOtp(f.email);
      expect(Boolean(issued.devPreviewCode)).toBe(true);
      expect(f.inbox.length).toBe(0);
    } finally {
      await demo.close();
    }
  });
});

describe("Resend mail transport with a synthetic fetch implementation", () => {
  const settings = () => ({
    RESEND_API_KEY: ["re", randomUUID()].join("_"),
    MAIL_FROM: "tickets@example.invalid", PUBLIC_WEB_URL: "https://venue.example.invalid"
  });

  it("requires complete configuration and rejects non-origin links and sender control characters", () => {
    expect(createMailDelivery({})).toBeUndefined();
    expect(createMailDelivery({ ...settings(), DEMO_SANDBOX_MODE: "true" })).toBeUndefined();
    for (const change of [
      { RESEND_API_KEY: "" }, { MAIL_FROM: "" }, { PUBLIC_WEB_URL: "" },
      { MAIL_FROM: "tickets@example.invalid\r\nBcc: another@example.invalid" },
      { PUBLIC_WEB_URL: "https://user@venue.example.invalid" },
      { PUBLIC_WEB_URL: "https://venue.example.invalid/?code=sample" },
      { PUBLIC_WEB_URL: "http://venue.example.invalid" }
    ]) {
      expect(() => createMailDelivery({ ...settings(), ...change })).toThrow(/Mail requires/);
    }
  });

  it("sends to one address without a credential in the subject or an invitation token in the URL", async () => {
    const env = settings();
    const code = String(randomInt(100000, 1000000));
    const to = "fan@example.invalid";
    const observations: boolean[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      observations.push(
        url === "https://api.resend.com/emails" && init.method === "POST" && init.redirect === "error" &&
        init.signal instanceof AbortSignal && new Headers(init.headers).get("authorization") === "Bearer " + env.RESEND_API_KEY &&
        body.from === env.MAIL_FROM && body.to.length === 1 && body.to[0] === to &&
        !body.subject.includes(code) && !body.text.includes(env.RESEND_API_KEY) &&
        body.text.includes(env.PUBLIC_WEB_URL) &&
        (observations.length === 0 ? body.text.includes(code) : !body.text.includes("?") && !body.text.includes("hidden"))
      );
      return Response.json({ id: randomUUID() });
    });
    const mail = createMailDelivery(env)!;
    await mail.sendCode({ to, code });
    await mail.sendInvitation({ to, eventName: "hidden", gateId: "hidden", expiresAt: after(600_000) });
    expect(observations).toEqual([true, true]);
  });

  it("rejects missing provider receipts, HTTP errors and unsafe diagnostics", async () => {
    const mail = createMailDelivery(settings())!;
    const recipient = { to: "fan@example.invalid", code: String(randomInt(100000, 1000000)) };
    for (const result of [Response.json({}), new Response(null, { status: 429 }), new Error("private upstream error")]) {
      vi.stubGlobal("fetch", async () => {
        if (result instanceof Error) throw result;
        return result;
      });
      await expect(mail.sendCode(recipient)).rejects.toThrow(/^Mail delivery could not be confirmed\.$/);
    }
  });
});
