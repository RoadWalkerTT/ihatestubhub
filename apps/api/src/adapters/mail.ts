import { z } from "zod";

export interface MailDelivery {
  sendCode(input: { to: string; code: string }): Promise<void>;
  sendInvitation(input: { to: string; eventName: string; gateId: string; expiresAt: Date }): Promise<void>;
}

const address = z.string().max(254).email();

function publicOrigin(value: string): string | undefined {
  // Never derive a link from the caller's Host or forwarding headers.
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && (value === url.origin || value === url.origin + "/")) {
      return url.origin;
    }
  } catch {
    // Do not include the supplied URL in diagnostics.
  }
}

/** Opt in with a complete server-side configuration. The disposable demo never sends mail. */
export function createMailDelivery(env: NodeJS.ProcessEnv): MailDelivery | undefined {
  if (env.DEMO_SANDBOX_MODE === "true") return;
  const key = env.RESEND_API_KEY?.trim();
  const from = env.MAIL_FROM?.trim();
  const site = env.PUBLIC_WEB_URL?.trim();
  if (!key && !from && !site) return;
  const origin = publicOrigin(site ?? "");
  if (!key || !/^re_[A-Za-z0-9_-]{8,}$/.test(key) || !address.safeParse(from).success || !origin) {
    throw new Error("Mail requires a Resend key, plain sender address and public HTTPS origin.");
  }

  async function send(to: string, subject: string, text: string) {
    if (!address.safeParse(to).success) throw new Error("Invalid mail recipient.");
    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(8000),
        headers: { authorization: "Bearer " + key, "content-type": "application/json" },
        body: JSON.stringify({ from, to: [to], subject, text })
      });
      if (response.ok) {
        const receipt = await response.json() as { id?: unknown };
        if (typeof receipt?.id === "string" && receipt.id.trim()) return;
      } else {
        await response.body?.cancel();
      }
    } catch {
      // Network and provider diagnostics can contain recipient or credential data.
    }
    throw new Error("Mail delivery could not be confirmed.");
  }

  return {
    async sendCode({ to, code }) {
      if (!/^\d{6}$/.test(code)) throw new Error("Invalid sign-in code format.");
      await send(to, "Your ticket sign-in code", [
        `Enter ${code} at ${origin} to sign in.`,
        "The code expires in 10 minutes. Do not share it.",
        "If you did not request this code, ignore this message."
      ].join("\n\n"));
    },
    async sendInvitation({ to, expiresAt }) {
      // Show the event and gate in the signed-in account only. Email contains no bearer link.
      await send(to, "Invitation to join the gate team", [
        `Sign in at ${origin} with this address to review your gate invitation.`,
        `The invitation expires at ${expiresAt.toUTCString()}.`,
        "If you do not recognize this invitation, ignore this message."
      ].join("\n\n"));
    }
  };
}
