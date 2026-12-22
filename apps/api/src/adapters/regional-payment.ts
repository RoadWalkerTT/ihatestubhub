import { getCurrencySpec } from "@ihatestubhub/core";

// The display formatter can fall back to USD. A provider request cannot.
export function regionalAmount(amount: number, currency: string) {
  const spec = getCurrencySpec(currency);
  if (!Number.isSafeInteger(amount) || amount <= 0 || spec.code !== currency.toUpperCase())
    throw new Error("Invalid payment amount or currency.");
  return spec;
}

export async function requestPayment<T>(
  provider: "Adyen" | "TapPay",
  transport: typeof fetch,
  url: string,
  init: RequestInit
): Promise<T> {
  try {
    const response = await transport(url, {
      ...init, redirect: "error", signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error();
    const value = await response.json();
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value as T;
  } catch {
    // A timeout can follow a successful mutation. Do not retry with a new key.
    throw new Error(provider + " result unavailable. Reconcile the original request.");
  }
}
