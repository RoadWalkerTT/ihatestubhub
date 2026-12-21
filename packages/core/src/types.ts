import { z } from "zod";

export const TICKET_STATUSES = [
  "RESERVED",
  "ACTIVE",
  "LISTED_IN_POOL",
  "MATCHING_LOCKED",
  "TRANSFER_PENDING",
  "TRANSFERRED_OUT",
  "CHECKED_IN",
  "REVOKED",
  "EXPIRED"
] as const;

export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const TRANSFER_MODES = [
  "DISABLED",
  "EXCHANGE_POOL_ONLY",
  "DIRECT_TRANSFER_ALLOWED"
] as const;

export type TransferMode = (typeof TRANSFER_MODES)[number];

export const FEE_ABSORPTION_POLICIES = [
  "ORGANIZER_ABSORBS",
  "AT_COST_PASSTHROUGH",
  "SPLIT_AT_COST"
] as const;

export type FeeAbsorptionPolicy = (typeof FEE_ABSORPTION_POLICIES)[number];

export const IDENTITY_VERIFICATION_LEVELS = [
  "EMAIL_ONLY",
  "SMS_CARRIER_VERIFIED",
  "GOV_ID_KYC"
] as const;

export type IdentityVerificationLevel = (typeof IDENTITY_VERIFICATION_LEVELS)[number];

/** Levels are ordered from email-only access to government ID. */
export function meetsVerificationLevel(actual: string, required: IdentityVerificationLevel): boolean {
  const rank = IDENTITY_VERIFICATION_LEVELS.indexOf(required);
  return rank >= 0 && IDENTITY_VERIFICATION_LEVELS.findIndex((level) => level === actual) >= rank;
}

export const SETTLEMENT_ROUTES = [
  "NATIVE_REFUND",
  "FALLBACK_PAYOUT_OR_CREDIT"
] as const;

export type SettlementRoute = (typeof SETTLEMENT_ROUTES)[number];

export const PolicyConfigSchema = z.object({
  jurisdictionCode: z.string().min(2).max(16).default("US-GA"),
  transferMode: z.enum(TRANSFER_MODES).default("EXCHANGE_POOL_ONLY"),
  resalePriceCapBps: z.number().int().min(1000).max(10000).default(10000),
  feeAbsorptionPolicy: z.enum(FEE_ABSORPTION_POLICIES).default("ORGANIZER_ABSORBS"),
  identityVerificationLevel: z
    .enum(IDENTITY_VERIFICATION_LEVELS)
    .default("SMS_CARRIER_VERIFIED"),
  maxTicketsPerIdentity: z.number().int().min(1).max(20).default(5),
  maxTransferHops: z.number().int().min(0).max(5).default(1),
  transferClaimWindowHours: z.number().int().min(1).max(168).default(48),
  credentialRevealHoursBeforeStart: z.number().int().min(0).max(720).default(4),
  credentialTokenTtlSeconds: z.number().int().min(30).max(3600).default(300),
  exchangeOpenDaysBeforeStart: z.number().int().min(0).max(365).default(14),
  exchangeCloseMinutesAfterStart: z.number().int().min(0).max(240).default(30),
  nativeRefundWindowDays: z.number().int().min(30).max(175).default(170),
  delaySellerRefundUntilEventComplete: z.boolean().default(false),
  estimatedSecondaryMarkupMultiplierBps: z.number().int().min(10000).max(200000).default(45000),
  /** US FTC 16 C.F.R. Part 464 & UK CMA upfront all-in total price disclosure */
  requireAllInUpfrontPricing: z.boolean().default(true),
  /** EU PSD2 / UK Strong Customer Authentication (3DS2) requirement */
  requireStrongCustomerAuth: z.boolean().default(true),
  /** EU / UK GDPR Art. 17 right-to-erasure pseudonymization enabled */
  gdprErasureEnabled: z.boolean().default(false),
  /** Statutory legal notice displayed on ticket stub (e.g. Japan Ticket Resale Prohibition Act) */
  mandatoryAntiScalpNotice: z.string().max(280).optional()
});

export type PolicyConfig = z.infer<typeof PolicyConfigSchema>;

export interface ResalePriceBreakdown {
  faceValueCents: number;
  buyerPaysCents: number;
  buyerServiceFeeCents: number;
  sellerReceivesCents: number;
  sellerDeductionCents: number;
  estimatedGatewayCostCents: number;
  organizerNetSubsidyCents: number;
  platformProfitCents: 0;
}

export interface FairPassPayload {
  v: 1;
  tid: string;
  eid: string;
  cv: number;
  oh: string;
  iat: number;
  exp: number;
  nonce: string;
}

export interface RevocationListBundle {
  eventId: string;
  generatedAtUnixSec: number;
  revokedTicketIds: string[];
  minValidVersionByTicketId: Record<string, number>;
}
