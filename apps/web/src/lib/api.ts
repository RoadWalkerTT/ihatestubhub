import {
  formatMinorUnits,
  getCurrencySpec,
  type PolicyConfig,
  type RevocationListBundle
} from "@ihatestubhub/core";

// Keep the browser on the first-party proxy. The session cookie stays HttpOnly.
export const API_BASE = "/api-proxy";

export class AccessDenied extends Error {}

export function createApi(expectedIdentityId: string | undefined, controller: AbortController) {
  const { signal } = controller;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-session-mode": "cookie"
  };
  // A different tab can change the cookie between rendering and submitting.
  // This is a consistency check only. The server still authenticates the cookie.
  if (expectedIdentityId) headers["x-expected-identity-id"] = expectedIdentityId;

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    signal.throwIfAborted();
    const res = await fetch(API_BASE + path, {
      ...init, headers, signal, credentials: "same-origin", cache: "no-store"
    });
    if (res.status === 401 && expectedIdentityId) controller.abort();
    signal.throwIfAborted();
    if (res.status === 403) throw new AccessDenied("Access denied.");
    const data = (await res.json()) as T & { error?: string; reasonCode?: string; reasonMessage?: string };
    signal.throwIfAborted();
    if (!res.ok) {
      if (data.reasonCode) throw new Error([data.reasonCode, data.reasonMessage].filter(Boolean).join(" · "));
      throw new Error(data.error ?? `Request failed (${res.status})`);
    }
    return data;
  }
  return endpoints(request);
}

export type Api = ReturnType<typeof createApi>;

export interface GateAssignment {
  id: string;
  eventId: string;
  gateId: string;
  status: "PENDING" | "ACTIVE";
  expiresAt: string;
}

export interface StaffAssignment extends Omit<GateAssignment, "status"> {
  email: string;
  status: GateAssignment["status"] | "EXPIRED" | "REVOKED";
}

export interface HealthStatus {
  status: string;
  service: string;
  version: string;
  authMode: string;
  dbDriver?: "postgres" | "pglite";
  coordinator: "redis" | "memory";
  paymentProvider: string;
  hostedCheckout?: boolean;
  defaultCurrency?: string;
  demoSandboxMode?: boolean;
  emailSignInEnabled?: boolean;
  presets: string[];
}

export interface IdentityRecord {
  id: string;
  email: string;
  displayName: string;
  role: "FAN" | "ORGANIZER_ADMIN" | "GATE_STAFF";
  verificationLevel: string;
  passkeyRegistered: boolean;
  storeCreditCents: number;
}

export type DemoPersona = Pick<IdentityRecord, "id" | "email" | "displayName" | "role">;

export interface TicketTierRecord {
  id: string;
  eventId: string;
  name: string;
  faceValueCents: number;
  totalCapacity: number;
  allocatedCount: number;
}

export interface EventDraft {
  priceCents?: number;
  requestId: string;
  name: string;
  venueName: string;
  city: string;
  startsAt: string;
  venueTimeZone: string;
  capacity: number;
  allocationMode: "DIRECT" | "LOTTERY";
}

export interface Checkout {
  id: string;
  eventId: string;
  tierId: string;
  orderId: string | null;
  amountCents: number;
  refundedCents: number;
  canRefund?: boolean;
  currency: string;
  createdAt: string;
  expiresAt: string;
  status: "CREATING" | "OPEN" | "PROCESSING" | "EXPIRED" | "CANCELLED" | "PAID" |
    "REFUND_PENDING" | "REFUNDED" | "DISPUTED" | "LOST" | "REVIEW";
}

interface CheckoutResponse {
  checkout: Checkout;
  url?: string;
}

export interface EventRecord {
  paidAdmission?: boolean;
  freeAdmission: boolean;
  venueTimeZone: string | null;
  publicationStatus: "DRAFT" | "PUBLISHED";
  allocationMode: EventDraft["allocationMode"];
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
  orderId: string | null;
  ownerIdentityId: string;
  seatLabel: string;
  faceValueCents: number;
  status: string;
  credentialVersion: number;
  transferCount: number;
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
}

export interface WaitlistEntryRecord {
  id: string;
  eventId: string;
  tierId: string;
  identityId: string;
  requestedQuantity: number;
  autoBuy: boolean;
  status: string;
  fifoPosition: number;
}

export interface TransferRecord {
  id: string;
  ticketId: string;
  seatLabel: string;
  fromIdentityId: string;
  status: string;
  expiresAt: string;
}

export interface Wallet {
  tickets: TicketRecord[];
  listings: ExchangeListingRecord[];
  transfers: TransferRecord[];
  outgoingTransfers: Pick<TransferRecord, "id" | "ticketId">[];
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

const endpoints = (request: <T>(path: string, init?: RequestInit) => Promise<T>) => ({
  // --- Live Backend Health & Sandbox Reset ---
  getHealth: () => request<HealthStatus>("/health"),
  resetDemoSandbox: () =>
    request<{ reset: boolean; eventsCount: number; message: string }>("/api/demo/reset", {
      method: "POST",
      body: JSON.stringify({})
    }),

  getWallet: () => request<Wallet>("/api/wallet"),
  session: () => request<{ identity: IdentityRecord | null }>("/api/auth/session"),

  // --- Auth ---
  requestOtp: (email: string) =>
    request<{ challengeId: string; expiresAt: string; devPreviewCode?: string }>(
      "/api/auth/otp/request",
      {
        method: "POST",
        body: JSON.stringify({ email })
      }
    ),
  verifyOtp: (challengeId: string, code: string) =>
    request<{ expiresAt: string; identity: IdentityRecord }>(
      "/api/auth/otp/verify",
      {
        method: "POST",
        body: JSON.stringify({ challengeId, code })
      }
    ),
  logout: () => request<{ loggedOut: boolean }>("/api/auth/logout", { method: "POST" }),

  myAssignments: () => request<{ assignments: GateAssignment[] }>("/api/staff/me"),
  acceptInvitation: (id: string) =>
    request<{ assignment: GateAssignment }>(`/api/staff/${encodeURIComponent(id)}/accept`, { method: "POST" }),
  listStaff: (eventId: string) =>
    request<{ assignments: StaffAssignment[] }>(`/api/events/${encodeURIComponent(eventId)}/staff`),
  inviteStaff: (eventId: string, email: string, gateId: string) =>
    request<{ assignment: StaffAssignment }>(`/api/events/${encodeURIComponent(eventId)}/staff`, {
      method: "POST", body: JSON.stringify({ email, gateId })
    }),
  revokeStaff: (eventId: string, id: string) =>
    request<{ revoked: true }>(`/api/events/${encodeURIComponent(eventId)}/staff/${encodeURIComponent(id)}/revoke`,
      { method: "POST" }),

  // --- Identities & Events ---
  listIdentities: () => request<{ identities: DemoPersona[] }>("/api/identities"),
  registerIdentity: (payload: {
    email: string;
    displayName: string;
    phoneNumber: string;
    govIdToken?: string;
  }) =>
    request<{ identity: IdentityRecord }>("/api/identities", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  organizerEvents: () => request<{ events: EventRecord[] }>("/api/organizer/events"),
  createEventDraft: (input: EventDraft) =>
    request<{ event: EventRecord }>("/api/organizer/events", { method: "POST", body: JSON.stringify(input) }),
  publishEvent: (eventId: string) =>
    request<{ event: EventRecord }>(`/api/organizer/events/${eventId}/publish`, { method: "POST" }),
  claimDirect: (eventId: string, tierId: string) =>
    request<{ tickets: TicketRecord[] }>(`/api/events/${eventId}/direct-claim`, {
      method: "POST", body: JSON.stringify({ tierId })
    }),
  startCheckout: (input: { requestId: string; eventId: string; tierId: string; lotteryEntryId?: string }) =>
    request<CheckoutResponse>("/api/checkouts", { method: "POST", body: JSON.stringify(input) }),
  payments: (organizer: boolean) =>
    request<{ checkouts: Checkout[] }>(organizer ? "/api/organizer/payments" : "/api/checkouts"),
  updatePayment: (organizer: boolean, id: string, action: "cancel" | "refund" | "sync") =>
    request<CheckoutResponse>(
      (organizer ? "/api/organizer/payments/" : "/api/checkouts/") + encodeURIComponent(id) + "/" + action,
      { method: "POST" }
    ),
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
  claimLotteryWin: (entryId: string) =>
    request<{ tickets: TicketRecord[] }>(`/api/lottery/${entryId}/claim`, {
      method: "POST"
    }),
  listTickets: (eventId?: string) => {
    const params = new URLSearchParams();
    if (eventId) params.set("eventId", eventId);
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
    payload: { tierId: string; requestedQuantity: number; autoBuy: boolean }
  ) =>
    request<{ waitlistEntry: WaitlistEntryRecord; matchOutcome: Record<string, unknown> }>(
      `/api/events/${eventId}/waitlist`,
      {
        method: "POST",
        body: JSON.stringify(payload)
      }
    ),
  claimWaitlistOffer: (entryId: string) =>
    request<{ outcome: Record<string, unknown> }>(`/api/waitlist/${entryId}/claim`, {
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
  cancelTransfer: (transferId: string) =>
    request<{ cancelled: true }>(`/api/transfers/${transferId}/cancel`, { method: "POST" }),
  acceptTransfer: (transferId: string) =>
    request<{ newTicket: TicketRecord }>(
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
    request<OfflineGateBundle>(`/api/events/${eventId}/gate/bundle`),
  gateCheckIn: (eventId: string, token: string, gateId: string) =>
    request<{
      admitted: boolean;
      ticketId?: string;
      seatLabel?: string;
      reasonCode?: string;
      reasonMessage?: string;
      receipt?: { signatureHex: string; checkedInAtUnixSec: number; gateId: string };
    }>(`/api/events/${eventId}/gate/checkin`, {
      method: "POST",
      body: JSON.stringify({ token, gateId })
    }),
  syncOfflineGateBatch: (
    eventId: string,
    scans: Array<{ assignmentId?: string; token: string; gateId: string; scannedAtUnixSec: number }>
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
});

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
