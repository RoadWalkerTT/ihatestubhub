import {
  PolicyConfigSchema,
  type FeeAbsorptionPolicy,
  type PolicyConfig,
  type ResalePriceBreakdown,
  type SettlementRoute
} from "./types.js";

/**
 * US states with statutory consumer transferability protections where blanket
 * non-transferability restrictions conflict with state law.
 */
export const US_MANDATORY_TRANSFER_STATES = [
  "US-NY",
  "US-CO",
  "US-IL",
  "US-VA",
  "US-CT",
  "US-UT"
] as const;

export const POLICY_PRESETS = {
  /** Savannah Bananas / Taiwan Cultural Creative Act §10-1 style strict closed-loop */
  STRICT_FACE_VALUE: PolicyConfigSchema.parse({
    jurisdictionCode: "US-GA",
    transferMode: "EXCHANGE_POOL_ONLY",
    resalePriceCapBps: 10000,
    feeAbsorptionPolicy: "ORGANIZER_ABSORBS",
    identityVerificationLevel: "SMS_CARRIER_VERIFIED",
    maxTicketsPerIdentity: 5,
    maxTransferHops: 0,
    credentialRevealHoursBeforeStart: 4,
    credentialTokenTtlSeconds: 300,
    exchangeOpenDaysBeforeStart: 14,
    exchangeCloseMinutesAfterStart: 30,
    nativeRefundWindowDays: 170,
    delaySellerRefundUntilEventComplete: false,
    estimatedSecondaryMarkupMultiplierBps: 45000
  }),

  /** Compliant preset for NY / CO / IL / VA / CT / UT where transfers must remain permitted */
  US_TRANSFER_COMPLIANT: PolicyConfigSchema.parse({
    jurisdictionCode: "US-NY",
    transferMode: "DIRECT_TRANSFER_ALLOWED",
    resalePriceCapBps: 10000,
    feeAbsorptionPolicy: "ORGANIZER_ABSORBS",
    identityVerificationLevel: "SMS_CARRIER_VERIFIED",
    maxTicketsPerIdentity: 4,
    maxTransferHops: 2,
    transferClaimWindowHours: 48,
    credentialRevealHoursBeforeStart: 4,
    credentialTokenTtlSeconds: 300,
    exchangeOpenDaysBeforeStart: 14,
    exchangeCloseMinutesAfterStart: 30,
    nativeRefundWindowDays: 170,
    delaySellerRefundUntilEventComplete: false,
    estimatedSecondaryMarkupMultiplierBps: 45000
  }),

  /** Taiwan real-name strict preset (文創法 §10-1 零黃牛溢價) */
  TW_REAL_NAME_STRICT: PolicyConfigSchema.parse({
    jurisdictionCode: "TW",
    transferMode: "EXCHANGE_POOL_ONLY",
    resalePriceCapBps: 10000,
    feeAbsorptionPolicy: "AT_COST_PASSTHROUGH",
    identityVerificationLevel: "GOV_ID_KYC",
    maxTicketsPerIdentity: 4,
    maxTransferHops: 0,
    credentialRevealHoursBeforeStart: 3,
    credentialTokenTtlSeconds: 180,
    exchangeOpenDaysBeforeStart: 14,
    exchangeCloseMinutesAfterStart: 15,
    nativeRefundWindowDays: 170,
    delaySellerRefundUntilEventComplete: false,
    estimatedSecondaryMarkupMultiplierBps: 50000
  })
} as const;

export interface JurisdictionComplianceResult {
  compliant: boolean;
  warnings: string[];
  errors: string[];
}

export function validatePolicyForJurisdiction(
  rawPolicy: PolicyConfig
): JurisdictionComplianceResult {
  const policy = PolicyConfigSchema.parse(rawPolicy);
  const warnings: string[] = [];
  const errors: string[] = [];

  const isMandatoryTransferState = (
    US_MANDATORY_TRANSFER_STATES as readonly string[]
  ).includes(policy.jurisdictionCode.toUpperCase());

  if (isMandatoryTransferState && policy.transferMode !== "DIRECT_TRANSFER_ALLOWED") {
    errors.push(
      `Jurisdiction ${policy.jurisdictionCode} protects consumer ticket transferability; transferMode must be DIRECT_TRANSFER_ALLOWED instead of ${policy.transferMode}.`
    );
  }

  if (policy.resalePriceCapBps > 10000) {
    errors.push("resalePriceCapBps cannot exceed 10000 (100% of original face value).");
  }

  if (policy.nativeRefundWindowDays > 175) {
    warnings.push(
      "nativeRefundWindowDays above 175 leaves minimal buffer before the 180-day card refund cutoff."
    );
  }

  if (policy.transferMode === "DIRECT_TRANSFER_ALLOWED" && policy.maxTransferHops === 0) {
    warnings.push("DIRECT_TRANSFER_ALLOWED is set with maxTransferHops=0, effectively blocking transfers.");
  }

  return {
    compliant: errors.length === 0,
    warnings,
    errors
  };
}

export function computeMaxAllowedResaleCents(
  faceValueCents: number,
  policy: Pick<PolicyConfig, "resalePriceCapBps">
): number {
  if (!Number.isInteger(faceValueCents) || faceValueCents < 0) {
    throw new Error("faceValueCents must be a non-negative integer.");
  }
  return Math.floor((faceValueCents * policy.resalePriceCapBps) / 10000);
}

export function assertResalePriceAllowed(
  faceValueCents: number,
  requestedPriceCents: number,
  policy: Pick<PolicyConfig, "resalePriceCapBps">
): void {
  if (!Number.isInteger(requestedPriceCents) || requestedPriceCents <= 0) {
    throw new Error("requestedPriceCents must be a positive integer.");
  }
  const maxAllowed = computeMaxAllowedResaleCents(faceValueCents, policy);
  if (requestedPriceCents > maxAllowed) {
    throw new Error(
      `Anti-scalping violation: requested resale price (${requestedPriceCents} cents) exceeds face-value cap (${maxAllowed} cents).`
    );
  }
}

/**
 * Estimates single-leg card processing fee in integer cents (default Stripe US: 2.9% + $0.30).
 */
export function estimateGatewayFeeCents(
  amountCents: number,
  gatewayRateBps = 290,
  gatewayFixedCents = 30
): number {
  if (amountCents <= 0) return 0;
  return Math.round((amountCents * gatewayRateBps) / 10000) + gatewayFixedCents;
}

/**
 * Calculates exact integer-cent breakdown for an atomic Refund-and-Reissue exchange cycle.
 * Remember: payment processors do NOT return original processing fees when refunding the seller,
 * AND they charge a new processing fee on the buyer's checkout.
 */
export function calculateResaleBreakdown(
  faceValueCents: number,
  feePolicy: FeeAbsorptionPolicy,
  gatewayRateBps = 290,
  gatewayFixedCents = 30
): ResalePriceBreakdown {
  if (!Number.isInteger(faceValueCents) || faceValueCents <= 0) {
    throw new Error("faceValueCents must be a positive integer.");
  }

  const originalUnreturnedFee = estimateGatewayFeeCents(
    faceValueCents,
    gatewayRateBps,
    gatewayFixedCents
  );

  if (feePolicy === "ORGANIZER_ABSORBS") {
    const newLegFee = estimateGatewayFeeCents(faceValueCents, gatewayRateBps, gatewayFixedCents);
    const totalGatewayCost = originalUnreturnedFee + newLegFee;
    return {
      faceValueCents,
      buyerPaysCents: faceValueCents,
      buyerServiceFeeCents: 0,
      sellerReceivesCents: faceValueCents,
      sellerDeductionCents: 0,
      estimatedGatewayCostCents: totalGatewayCost,
      organizerNetSubsidyCents: totalGatewayCost,
      platformProfitCents: 0
    };
  }

  if (feePolicy === "AT_COST_PASSTHROUGH") {
    // Buyer pays exact new-leg PSP fee; seller receives 100% face value; organizer absorbs only unreturned original fee
    const newLegFee = estimateGatewayFeeCents(faceValueCents, gatewayRateBps, gatewayFixedCents);
    const buyerPaysCents = faceValueCents + newLegFee;
    const actualNewLegFee = estimateGatewayFeeCents(
      buyerPaysCents,
      gatewayRateBps,
      gatewayFixedCents
    );
    const totalGatewayCost = originalUnreturnedFee + actualNewLegFee;
    return {
      faceValueCents,
      buyerPaysCents,
      buyerServiceFeeCents: newLegFee,
      sellerReceivesCents: faceValueCents,
      sellerDeductionCents: 0,
      estimatedGatewayCostCents: totalGatewayCost,
      organizerNetSubsidyCents: Math.max(0, totalGatewayCost - newLegFee),
      platformProfitCents: 0
    };
  }

  // SPLIT_AT_COST: seller absorbs original non-refundable fee, buyer absorbs new checkout fee
  const newLegFee = estimateGatewayFeeCents(faceValueCents, gatewayRateBps, gatewayFixedCents);
  const buyerPaysCents = faceValueCents + newLegFee;
  const sellerDeductionCents = Math.min(originalUnreturnedFee, faceValueCents);
  const sellerReceivesCents = faceValueCents - sellerDeductionCents;
  const totalGatewayCost = originalUnreturnedFee + newLegFee;

  return {
    faceValueCents,
    buyerPaysCents,
    buyerServiceFeeCents: newLegFee,
    sellerReceivesCents,
    sellerDeductionCents,
    estimatedGatewayCostCents: totalGatewayCost,
    organizerNetSubsidyCents: 0,
    platformProfitCents: 0
  };
}

/**
 * Routes seller settlement around card-network 180-day refund cliffs.
 */
export function selectSettlementRoute(
  originalPaidAt: Date,
  now: Date,
  nativeRefundWindowDays = 170
): SettlementRoute {
  const ageMs = now.getTime() - originalPaidAt.getTime();
  const ageDays = ageMs / (1000 * 60 * 60 * 24);
  if (ageDays < nativeRefundWindowDays) {
    return "NATIVE_REFUND";
  }
  return "FALLBACK_PAYOUT_OR_CREDIT";
}

export function isExchangeWindowOpen(
  eventStartsAt: Date,
  policy: Pick<PolicyConfig, "exchangeOpenDaysBeforeStart" | "exchangeCloseMinutesAfterStart">,
  now: Date
): boolean {
  const openAtMs =
    eventStartsAt.getTime() - policy.exchangeOpenDaysBeforeStart * 24 * 60 * 60 * 1000;
  const closeAtMs =
    eventStartsAt.getTime() + policy.exchangeCloseMinutesAfterStart * 60 * 1000;
  const nowMs = now.getTime();
  return nowMs >= openAtMs && nowMs <= closeAtMs;
}
