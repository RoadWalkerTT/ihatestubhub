import {
  formatMinorUnits,
  getCurrencySpec,
  type GateCheckInReceipt,
  type PolicyConfig,
  type UserRole,
  type RevocationListBundle
} from "@ihatestubhub/core";

export const API_BASE =
  process.env.NEXT_PUBLIC_API_BASE_URL?.trim() || "/api-proxy";

let activeSessionToken: string | null = null;

export function setSessionToken(token: string | null) {
  activeSessionToken = token;
}

export function getSessionToken(): string | null {
  return activeSessionToken;
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly reasonCode?: string) {
    super(message);
  }
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...((init?.headers as Record<string, string>) ?? {})
  };
  if (activeSessionToken) {
    headers.authorization = `Bearer ${activeSessionToken}`;
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers,
    credentials: "include",
    cache: "no-store"
  });
  const data = (await res.json()) as T & { error?: string; reasonCode?: string; reasonMessage?: string };
  if (!res.ok) {
    const message = data.reasonCode
      ? [data.reasonCode, data.reasonMessage].filter(Boolean).join(" · ")
      : data.error ?? `Request failed (${res.status})`;
    throw new ApiError(res.status, message, data.reasonCode);
  }
  return data;
}

// A phone can stay attached to Wi-Fi without a route to the venue server.
// Bound both the request and the response body. Never retry a write here.
async function gateRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    return await request<T>(path, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export interface CheckoutStatus {
  checkoutId: string;
  status: "PENDING" | "PAID" | "EXPIRED" | "FAILED" | "READY" | "CANCELLED" | "REFUND_PENDING" | "REFUND_REVIEW" | "REFUNDED";
  orderId?: string | null;
  kind?: "SETUP" | "AUTO" | "MANUAL";
  checkoutUrl?: string;
}

export interface HealthStatus {
  status: string;
  service: string;
  version: string;
  authMode: string;
  dbDriver?: "postgres" | "pglite";
  coordinator: "redis" | "memory";
  paymentProvider: string;
  demoSandboxMode?: boolean;
  hostedVerification?: boolean;
  presets: string[];
}

export interface IdentityRecord {
  id: string;
  email: string;
  displayName: string;
  role: UserRole;
  verificationLevel: string;
  verificationExpiresAt?: string | null;
  passkeyRegistered: boolean;
  storeCreditCents: number;
  riskScore?: number;
}

export type VerificationMethod = "sms" | "kyc";
export interface VerificationState {
  identity: IdentityRecord;
  methods: VerificationMethod[];
  check: { checkId: string; method: VerificationMethod; status: "pending" | "expired" | "failed" } | null;
}

export interface TicketTierRecord {
  id: string;
  eventId: string;
  name: string;
  faceValueCents: number;
  totalCapacity: number;
  allocatedCount: number;
  heldCount?: number;
}

export interface EventRecord {
  id: string;
  slug: string;
  name: string;
  venueName: string;
  city: string;
  startsAt: string;
  currency: string;
  policyConfig: PolicyConfig;
  ed25519PublicKeyHex: string;
  lotteryCommitmentHash: string;
  allocation?: "LOTTERY" | "DIRECT";
  timeZone?: string | null;
  lotteryStatus: "OPEN" | "DRAWN";
  lotteryBeacon: string | null;
  revealedSeedHex: string | null;
  tiers: TicketTierRecord[];
  lotteryEntryCount: number;
}

export interface LotteryEntryRecord {
  id: string;
  eventId: string;
  tierId: string;
  identityId: string;
  requestedQuantity: number;
  allocatedQuantity: number;
  status: string;
}

export interface TicketRecord {
  id: string;
  eventId: string;
  tierId: string;
  orderId: string;
  ownerIdentityId: string;
  seatLabel: string;
  faceValueCents: number;
  status: string;
  credentialVersion: number;
  transferCount: number;
  parentTicketId: string | null;
}

export interface ExchangeListingRecord {
  id: string;
  ticketId: string;
  eventId: string;
  tierId: string;
  sellerIdentityId: string;
  listedPriceCents: number;
  status: string;
  settlementRoute: string | null;
  settlementRefId: string | null;
}

export interface WaitlistEntryRecord {
  id: string;
  eventId: string;
  tierId: string;
  identityId: string;
  requestedQuantity: number;
  autoBuySetupIntentId: string | null;
  status: string;
  fifoPosition: number;
}

export interface TransferRecord {
  id: string;
  ticketId: string;
  seatLabel: string;
  fromIdentityId: string;
  toEmail: string;
  status: string;
  expiresAt: string;
}

export interface Wallet {
  direct?: {
    id: string;
    eventId: string;
    tierId: string;
    quantity: number;
    amountCents: number;
    currency: string;
    status: Exclude<CheckoutStatus["status"], "READY">;
    expiresAt: string;
    orderId: string | null;
  }[];
  exchange?: {
    id: string;
    kind: "SETUP" | "MANUAL" | "AUTO";
    status: string;
    eventId: string;
    tierId: string;
    waitlistId: string;
    amount: number;
    currency: string;
  }[];
  refunds?: {
    id: string;
    eventId: string;
    amount: number;
    currency: string;
    status: string;
    route: string;
  }[];
  tickets: TicketRecord[];
  listings: ExchangeListingRecord[];
  transfers: TransferRecord[];
  entries: LotteryEntryRecord[];
  offers: { id: string; eventId: string; tierId: string; expiresAt: string; price: number }[];
}

export interface OfflineGateBundle {
  eventId: string;
  eventName: string;
  eventPublicKeyHex: string;
  revocationList: RevocationListBundle;
  checkedInTicketIds: string[];
}

export interface TelemetryResponse {
  eventId: string;
  eventName: string;
  currency: string;
  policyConfig: PolicyConfig;
  metrics: {
    totalActiveOrCheckedInTickets: number;
    totalCheckedIn: number;
    attendanceRatePct: number;
    faceValueResalesCompleted: number;
    openPoolListings: number;
    activeWaitlistCount: number;
    resaleFanSpendCents: number;
    estimatedScalperMarketCents: number;
    estimatedFanSavingsCents: number;
    organizerNetSubsidyCents: number;
    platformProfitCents: number;
  };
  recentAuditTrail: Array<{
    id: string;
    ticketId: string | null;
    action: string;
    actorIdentityId: string | null;
    metadata: Record<string, unknown>;
    createdAt: string;
  }>;
}

export const api = {
  // --- Live Backend Health & Sandbox Reset ---
  getHealth: () => request<HealthStatus>("/health"),
  resetDemoSandbox: () =>
    request<{ reset: boolean; eventsCount: number; message: string }>("/api/demo/reset", {
      method: "POST",
      body: JSON.stringify({})
    }),

  getWallet: () => request<Wallet>("/api/wallet"),
  session: (signal?: AbortSignal) => request<{ identity: IdentityRecord | null }>("/api/auth/session", { signal }),

  // --- Auth ---
  verification: () => request<VerificationState>("/api/auth/verification"),
  cancelVerification: (checkId: string) =>
    request<{ received: true }>("/api/auth/verification/cancel", {
      method: "POST", body: JSON.stringify({ checkId })
    }),
  startVerification: (method: VerificationMethod) =>
    request<{ checkId: string; url: string; expiresAt: string }>("/api/auth/verification", {
      method: "POST", body: JSON.stringify({ method })
    }),
  requestFanCode: (email: string) =>
    request<{ challengeId: string; expiresAt: string; devPreviewCode?: string }>(
      "/api/auth/fan/request", { method: "POST", body: JSON.stringify({ email }) }
    ),
  requestOtp: (email: string) =>
    request<{ challengeId: string; expiresAt: string; devPreviewCode?: string }>(
      "/api/auth/otp/request",
      {
        method: "POST",
        body: JSON.stringify({ email })
      }
    ),
  verifyOtp: (challengeId: string, code: string) =>
    request<{ sessionToken: string; expiresAt: string; identity: IdentityRecord }>(
      "/api/auth/otp/verify",
      {
        method: "POST",
        body: JSON.stringify({ challengeId, code })
      }
    ),
  logout: () => request<{ loggedOut: boolean }>("/api/auth/logout", { method: "POST" }),

  // --- Identities & Events ---
  listIdentities: () => request<{ identities: IdentityRecord[] }>("/api/identities"),
  registerIdentity: (payload: {
    email: string;
    displayName: string;
    phoneNumber: string;
    govIdToken?: string;
    passkeyRegistered?: boolean;
  }) =>
    request<{ identity: IdentityRecord }>("/api/identities", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  listEvents: () => request<{ events: EventRecord[] }>("/api/events"),
  listLotteryEntries: (eventId: string) =>
    request<{ entries: LotteryEntryRecord[] }>(`/api/events/${eventId}/lottery`),
  enterLottery: (eventId: string, payload: { tierId: string; requestedQuantity: number }) =>
    request<{ entry: LotteryEntryRecord }>(`/api/events/${eventId}/lottery/entries`, {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  drawLottery: (eventId: string, publicBeacon: string) =>
    request<{ commitmentHash: string; revealedSeedHex: string }>(
      `/api/events/${eventId}/lottery/draw`,
      {
        method: "POST",
        body: JSON.stringify({ publicBeacon })
      }
    ),
  purchase: (eventId: string, selection: {
    tierId: string; quantity: number; amountCents: number; currency: string; requestId: string
  }) => request<CheckoutStatus>(`/api/events/${encodeURIComponent(eventId)}/purchase`, {
    method: "POST", body: JSON.stringify(selection)
  }),
  cancelPurchase: (id: string) =>
    request<CheckoutStatus>(`/api/checkout/${encodeURIComponent(id)}/cancel`, { method: "POST" }),
  checkoutStatus: (checkoutId: string) =>
    request<CheckoutStatus>(`/api/checkout/${encodeURIComponent(checkoutId)}/status`, { method: "POST" }),
  claimLotteryWin: (entryId: string) =>
    request<{ tickets: TicketRecord[] } | CheckoutStatus>(`/api/lottery/${entryId}/claim`, {
      method: "POST"
    }),
  listTickets: (eventId?: string, ownerIdentityId?: string) => {
    const params = new URLSearchParams();
    if (eventId) params.set("eventId", eventId);
    if (ownerIdentityId) params.set("ownerIdentityId", ownerIdentityId);
    const qs = params.toString();
    return request<{ tickets: TicketRecord[] }>(`/api/tickets${qs ? `?${qs}` : ""}`);
  },
  getExchangeState: (eventId: string) =>
    request<{ listings: ExchangeListingRecord[]; waitlist: WaitlistEntryRecord[] }>(
      `/api/events/${eventId}/exchange`
    ),
  listTicketInPool: (payload: { ticketId: string; requestedPriceCents?: number }) =>
    request<{ listing: ExchangeListingRecord; matchOutcome: Record<string, unknown> }>(
      "/api/exchange/listings",
      {
        method: "POST",
        body: JSON.stringify(payload)
      }
    ),
  withdrawListing: (listingId: string) =>
    request<{ withdrawn: boolean }>(`/api/exchange/listings/${listingId}/withdraw`, {
      method: "POST",
      body: JSON.stringify({})
    }),
  joinWaitlist: (
    eventId: string,
    payload: { tierId: string; requestedQuantity: number; autoBuy: boolean; autoBuyMaxCents?: number }
  ) =>
    request<CheckoutStatus | { waitlistEntry: WaitlistEntryRecord; matchOutcome: Record<string, unknown> }>(
      `/api/events/${eventId}/waitlist`,
      {
        method: "POST",
        body: JSON.stringify(payload)
      }
    ),
  cancelWaitlist: (entryId: string) =>
    request<{ cancelled: boolean }>(`/api/waitlist/${entryId}/cancel`, { method: "POST" }),
  claimWaitlistOffer: (entryId: string) =>
    request<CheckoutStatus | { outcome: Record<string, unknown> }>(`/api/waitlist/${entryId}/claim`, {
      method: "POST",
      body: JSON.stringify({})
    }),

  // --- Controlled Direct Transfers (US-NY Compliance) ---
  listTransfers: (eventId: string) =>
    request<{ transfers: TransferRecord[] }>(`/api/events/${eventId}/transfers`),
  initiateTransfer: (ticketId: string, toEmail: string) =>
    request<{ transfer: TransferRecord }>("/api/transfers", {
      method: "POST",
      body: JSON.stringify({ ticketId, toEmail })
    }),
  acceptTransfer: (transferId: string) =>
    request<{ revokedTicketId: string; newTicket: TicketRecord }>(
      `/api/transfers/${transferId}/accept`,
      {
        method: "POST",
        body: JSON.stringify({})
      }
    ),

  // --- Open FairPass & Offline Gate ---
  issueFairPass: (ticketId: string, bypassDelayForDemo: boolean) =>
    request<{
      token: string;
      payload: Record<string, unknown>;
      eventPublicKeyHex: string;
      delayedRevealBypassed: boolean;
    }>(`/api/tickets/${ticketId}/fairpass`, {
      method: "POST",
      body: JSON.stringify({ bypassDelayForDemo })
    }),
  getGateBundle: (eventId: string) =>
    gateRequest<OfflineGateBundle>(`/api/events/${eventId}/gate/bundle`),
  gateCheckIn: (eventId: string, token: string, gateId: string) =>
    gateRequest<{
      admitted: boolean;
      ticketId?: string;
      seatLabel?: string;
      reasonCode?: string;
      reasonMessage?: string;
      receipt?: GateCheckInReceipt;
    }>(`/api/events/${eventId}/gate/checkin`, {
      method: "POST",
      body: JSON.stringify({ token, gateId })
    }),
  syncOfflineGateBatch: (
    eventId: string,
    scans: Array<{ token: string; gateId: string; scannedAtUnixSec: number; scanId?: string }>
  ) =>
    request<{
      syncedCount: number;
      conflictCount: number;
      rejectedCount: number;
      results: Array<{ gateId: string; status: string; ticketId?: string; reasonCode?: string }>;
    }>(`/api/events/${eventId}/gate/sync-batch`, {
      method: "POST",
      body: JSON.stringify({ scans })
    }),

  // --- Privacy (EU/UK GDPR Art. 17) ---
  gdprEraseMe: () =>
    request<{ erased: boolean; identityId: string; legalBasis: string }>(
      "/api/privacy/gdpr-erase",
      { method: "POST" }
    ),

  // --- Admin Maintenance & Telemetry ---
  runExpireOffersJob: () =>
    request<{ expiredCount: number; rematchedCount: number }>("/api/admin/jobs/expire-offers", {
      method: "POST"
    }),
  runReleaseSettlementsJob: () =>
    request<{ releasedCount: number }>("/api/admin/jobs/release-settlements", {
      method: "POST"
    }),
  getTelemetry: (eventId: string) =>
    request<TelemetryResponse>(`/api/events/${eventId}/telemetry`)
};

export function formatCents(
  amountMinorUnits: number,
  currency = "USD",
  locale?: string
): string {
  return formatMinorUnits(amountMinorUnits, currency, locale);
}

export function minorUnitsToMajorString(amountMinorUnits: number, currency = "USD"): string {
  const spec = getCurrencySpec(currency);
  if (spec.decimals === 0) return String(amountMinorUnits);
  return (amountMinorUnits / 10 ** spec.decimals).toFixed(spec.decimals);
}

export function parseMajorInputToMinorUnits(raw: string, currency = "USD"): number | undefined {
  const spec = getCurrencySpec(currency);
  const cleaned = raw.trim().replace(",", ".");
  const pattern = spec.decimals === 0 ? /^\d+$/ : /^\d+(?:\.\d{1,2})?$/;
  if (!pattern.test(cleaned)) return undefined;
  const minor = Math.round(Number(cleaned) * 10 ** spec.decimals);
  return Number.isSafeInteger(minor) && minor > 0 ? minor : undefined;
}
