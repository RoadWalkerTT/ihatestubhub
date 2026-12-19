import type { PolicyConfig, RevocationListBundle } from "@ihatestubhub/core";

export const API_BASE =
  process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init?.headers ?? {})
    },
    cache: "no-store"
  });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error ?? `Request failed (${res.status})`);
  }
  return data;
}

export interface IdentityRecord {
  id: string;
  email: string;
  displayName: string;
  verificationLevel: string;
  passkeyRegistered: boolean;
  storeCreditCents: number;
}

export interface TicketTierRecord {
  id: string;
  eventId: string;
  name: string;
  faceValueCents: number;
  totalCapacity: number;
  allocatedCount: number;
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
  enterLottery: (
    eventId: string,
    payload: { tierId: string; identityId: string; requestedQuantity: number }
  ) =>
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
  listTickets: (eventId: string) =>
    request<{ tickets: TicketRecord[] }>(`/api/tickets?eventId=${encodeURIComponent(eventId)}`),
  getExchangeState: (eventId: string) =>
    request<{ listings: ExchangeListingRecord[]; waitlist: WaitlistEntryRecord[] }>(
      `/api/events/${eventId}/exchange`
    ),
  listTicketInPool: (payload: {
    ticketId: string;
    sellerIdentityId: string;
    requestedPriceCents?: number;
  }) =>
    request<{ listing: ExchangeListingRecord; matchOutcome: Record<string, unknown> }>(
      "/api/exchange/listings",
      {
        method: "POST",
        body: JSON.stringify(payload)
      }
    ),
  withdrawListing: (listingId: string, sellerIdentityId: string) =>
    request<{ withdrawn: boolean }>(`/api/exchange/listings/${listingId}/withdraw`, {
      method: "POST",
      body: JSON.stringify({ sellerIdentityId })
    }),
  joinWaitlist: (
    eventId: string,
    payload: { tierId: string; identityId: string; requestedQuantity: number; autoBuy: boolean }
  ) =>
    request<{ waitlistEntry: WaitlistEntryRecord; matchOutcome: Record<string, unknown> }>(
      `/api/events/${eventId}/waitlist`,
      {
        method: "POST",
        body: JSON.stringify(payload)
      }
    ),
  claimWaitlistOffer: (entryId: string, buyerIdentityId: string) =>
    request<{ outcome: Record<string, unknown> }>(`/api/waitlist/${entryId}/claim`, {
      method: "POST",
      body: JSON.stringify({ buyerIdentityId })
    }),
  issueFairPass: (ticketId: string, ownerIdentityId: string, bypassDelayForDemo: boolean) =>
    request<{
      token: string;
      payload: Record<string, unknown>;
      eventPublicKeyHex: string;
      delayedRevealBypassed: boolean;
    }>(`/api/tickets/${ticketId}/fairpass`, {
      method: "POST",
      body: JSON.stringify({ ownerIdentityId, bypassDelayForDemo })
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
  getTelemetry: (eventId: string) =>
    request<TelemetryResponse>(`/api/events/${eventId}/telemetry`)
};

export function formatCents(cents: number, currency = "USD"): string {
  const value = (cents / 100).toFixed(2);
  return `${currency} ${value}`;
}
