import { z } from "zod";

export const verificationMethod = z.enum(["sms", "kyc"]);
export type VerificationMethod = z.infer<typeof verificationMethod>;

export interface HostedVerification {
  method: VerificationMethod;
  checkId: string;
  expiresAt: Date;
  callbackToken: string;
}

export interface HostedIdentityProvider {
  start(input: HostedVerification): Promise<string>;
}

export interface VerificationConfig {
  providers: Partial<Record<VerificationMethod, HostedIdentityProvider>>;
  pepper: string;
}

// An organizer can bridge a vendor's hosted flow to this small delivery contract.
// Only the relay gets the callback credential. Browser links stay on its origin.
export function httpsIdentityProvider(endpoint: string, token: string): HostedIdentityProvider {
  const url = URL.parse(endpoint);
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !token.trim()
  )
    throw new Error("Identity providers need a private token and a clean HTTPS endpoint.");
  return {
    async start(input) {
      const response = await fetch(url, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(8000),
        headers: { "content-type": "application/json", authorization: "Bearer " + token },
        body: JSON.stringify(input)
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("Identity provider unavailable.");
      }
      const result = z
        .strictObject({ checkId: z.literal(input.checkId), url: z.string().max(4096) })
        .parse(await response.json());
      const link = URL.parse(result.url);
      if (
        !link ||
        link.origin !== url.origin ||
        link.protocol !== "https:" ||
        link.username ||
        link.password ||
        result.url.includes(input.callbackToken) ||
        result.url.includes(token)
      )
        throw new Error("Invalid identity provider link.");
      return link.href;
    }
  };
}

export function verificationFromEnvironment(
  env: Record<string, string | undefined> = process.env
): VerificationConfig | undefined {
  const providers: VerificationConfig["providers"] = {};
  for (const method of verificationMethod.options) {
    const prefix = "IDENTITY_" + method.toUpperCase();
    const url = env[prefix + "_URL"]?.trim();
    const token = env[prefix + "_TOKEN"]?.trim();
    if (!url && !token) continue;
    if (!url || !token) throw new Error("Supply both identity provider settings for " + method + ".");
    providers[method] = httpsIdentityProvider(url, token);
  }
  if (!Object.keys(providers).length) return;
  const pepper = env.IDENTITY_PEPPER?.trim();
  if (!pepper) throw new Error("Hosted verification requires a stable IDENTITY_PEPPER.");
  return { providers, pepper };
}
