export type DeliverCode = (address: string, code: string, expiresAt: Date) => Promise<void>;

// Operators configure their own transactional email relay. Credentials stay in
// the API process. Never put a recipient, OTP or provider error in a URL or log.
export function deliveryFromEnvironment(
  env: Record<string, string | undefined> = process.env
): DeliverCode | undefined {
  const endpoint = env.OTP_DELIVERY_URL?.trim();
  const token = env.OTP_DELIVERY_TOKEN?.trim();
  if (!endpoint && !token) return;
  if (!endpoint || !token) throw new Error("Configure both OTP delivery settings.");
  const url = new URL(endpoint);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("OTP delivery requires an HTTPS endpoint without credentials or query parameters.");
  }
  return async (email, code, expiresAt) => {
    const response = await fetch(url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      headers: { "content-type": "application/json", authorization: "Bearer " + token },
      body: JSON.stringify({ email, code, expiresAt })
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error("Unable to deliver code.");
  };
}
