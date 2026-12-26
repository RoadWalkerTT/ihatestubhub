import { getCurrencySpec } from "./currency.js";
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

/**
 * European & UK jurisdictions governed by GDPR (Art. 17 erasure) and PSD2 SCA.
 */
export const GDPR_SCA_JURISDICTION_PREFIXES = ["EU-", "UK"] as const;

export const POLICY_PRESETS = {
  /** US Closed-Loop (Savannah Bananas mode) + FTC 16 C.F.R. Part 464 All-In Pricing */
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
    estimatedSecondaryMarkupMultiplierBps: 45000,
    requireAllInUpfrontPricing: true,
    requireStrongCustomerAuth: true,
    gdprErasureEnabled: false,
    mandatoryAntiScalpNotice: "All-in face-value price. Zero hidden junk fees (FTC 16 C.F.R. Part 464)."
  }),

  /** US Mandatory-Transfer States (NY, CO, IL, VA, CT, UT) + FTC All-In Pricing */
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
    estimatedSecondaryMarkupMultiplierBps: 45000,
    requireAllInUpfrontPricing: true,
    requireStrongCustomerAuth: true,
    gdprErasureEnabled: false,
    mandatoryAntiScalpNotice:
      "State transferability protected. Official zero-fee face-value exchange available."
  }),

  /** France (Penal Code Art. 313-6-2) + EU PSD2 SCA + GDPR Art. 17 */
  EU_FRANCE_STRICT: PolicyConfigSchema.parse({
    jurisdictionCode: "EU-FR",
    transferMode: "EXCHANGE_POOL_ONLY",
    resalePriceCapBps: 10000,
    feeAbsorptionPolicy: "ORGANIZER_ABSORBS",
    identityVerificationLevel: "SMS_CARRIER_VERIFIED",
    maxTicketsPerIdentity: 4,
    maxTransferHops: 0,
    credentialRevealHoursBeforeStart: 4,
    credentialTokenTtlSeconds: 300,
    exchangeOpenDaysBeforeStart: 14,
    exchangeCloseMinutesAfterStart: 30,
    nativeRefundWindowDays: 170,
    delaySellerRefundUntilEventComplete: false,
    estimatedSecondaryMarkupMultiplierBps: 38000,
    requireAllInUpfrontPricing: true,
    requireStrongCustomerAuth: true,
    gdprErasureEnabled: true,
    mandatoryAntiScalpNotice:
      "Revente non autorisée interdite (Code pénal art. 313-6-2). Échange officiel au prix facial uniquement."
  }),

  /** Germany (Ticketschutzgesetz / ATGB face-value strict) + EU PSD2 SCA + GDPR */
  EU_GERMANY_FAIR: PolicyConfigSchema.parse({
    jurisdictionCode: "EU-DE",
    transferMode: "EXCHANGE_POOL_ONLY",
    resalePriceCapBps: 10000,
    feeAbsorptionPolicy: "AT_COST_PASSTHROUGH",
    identityVerificationLevel: "SMS_CARRIER_VERIFIED",
    maxTicketsPerIdentity: 4,
    maxTransferHops: 0,
    credentialRevealHoursBeforeStart: 4,
    credentialTokenTtlSeconds: 300,
    exchangeOpenDaysBeforeStart: 14,
    exchangeCloseMinutesAfterStart: 30,
    nativeRefundWindowDays: 170,
    delaySellerRefundUntilEventComplete: false,
    estimatedSecondaryMarkupMultiplierBps: 35000,
    requireAllInUpfrontPricing: true,
    requireStrongCustomerAuth: true,
    gdprErasureEnabled: true,
    mandatoryAntiScalpNotice:
      "Offizieller Zweitmarkt zum Originalpreis (0% Aufschlag). DSGVO-konforme Pseudonymisierung aktiv."
  }),

  /** Italy (AGCOM Nominativo Real-Name Mandate) + EU PSD2 SCA + GDPR */
  EU_ITALY_NOMINATIVO: PolicyConfigSchema.parse({
    jurisdictionCode: "EU-IT",
    transferMode: "EXCHANGE_POOL_ONLY",
    resalePriceCapBps: 10000,
    feeAbsorptionPolicy: "AT_COST_PASSTHROUGH",
    identityVerificationLevel: "GOV_ID_KYC",
    maxTicketsPerIdentity: 4,
    maxTransferHops: 0,
    credentialRevealHoursBeforeStart: 3,
    credentialTokenTtlSeconds: 180,
    exchangeOpenDaysBeforeStart: 14,
    exchangeCloseMinutesAfterStart: 30,
    nativeRefundWindowDays: 170,
    delaySellerRefundUntilEventComplete: false,
    estimatedSecondaryMarkupMultiplierBps: 40000,
    requireAllInUpfrontPricing: true,
    requireStrongCustomerAuth: true,
    gdprErasureEnabled: true,
    mandatoryAntiScalpNotice:
      "Biglietto nominativo (AGCOM). Rivendita consentita esclusivamente al valore nominale."
  }),

  /** Ireland (Sale of Tickets Act 2021) + EU PSD2 SCA + GDPR */
  EU_IRELAND_STRICT: PolicyConfigSchema.parse({
    jurisdictionCode: "EU-IE",
    transferMode: "EXCHANGE_POOL_ONLY",
    resalePriceCapBps: 10000,
    feeAbsorptionPolicy: "ORGANIZER_ABSORBS",
    identityVerificationLevel: "SMS_CARRIER_VERIFIED",
    maxTicketsPerIdentity: 4,
    maxTransferHops: 0,
    credentialRevealHoursBeforeStart: 4,
    credentialTokenTtlSeconds: 300,
    exchangeOpenDaysBeforeStart: 14,
    exchangeCloseMinutesAfterStart: 30,
    nativeRefundWindowDays: 170,
    delaySellerRefundUntilEventComplete: false,
    estimatedSecondaryMarkupMultiplierBps: 40000,
    requireAllInUpfrontPricing: true,
    requireStrongCustomerAuth: true,
    gdprErasureEnabled: true,
    mandatoryAntiScalpNotice:
      "Resale above face value is unlawful under Ireland's Sale of Tickets Act 2021."
  }),

  /** United Kingdom (Face-Value Resale Cap / CMA Enforcement) + UK GDPR + SCA */
  UK_FACE_VALUE_CAP: PolicyConfigSchema.parse({
    jurisdictionCode: "UK",
    transferMode: "EXCHANGE_POOL_ONLY",
    resalePriceCapBps: 10000,
    feeAbsorptionPolicy: "ORGANIZER_ABSORBS",
    identityVerificationLevel: "SMS_CARRIER_VERIFIED",
    maxTicketsPerIdentity: 4,
    maxTransferHops: 0,
    credentialRevealHoursBeforeStart: 4,
    credentialTokenTtlSeconds: 300,
    exchangeOpenDaysBeforeStart: 14,
    exchangeCloseMinutesAfterStart: 30,
    nativeRefundWindowDays: 170,
    delaySellerRefundUntilEventComplete: false,
    estimatedSecondaryMarkupMultiplierBps: 42000,
    requireAllInUpfrontPricing: true,
    requireStrongCustomerAuth: true,
    gdprErasureEnabled: true,
    mandatoryAntiScalpNotice:
      "UK Face-Value Cap enforced: resale strictly limited to original face value with zero platform profit."
  }),

  /** Japan (Act on Prohibiting Unauthorized Resale of Specified Tickets / チケット不正転売禁止法) */
  JP_ANTI_SCALP_ACT: PolicyConfigSchema.parse({
    jurisdictionCode: "JP",
    transferMode: "EXCHANGE_POOL_ONLY",
    resalePriceCapBps: 10000,
    feeAbsorptionPolicy: "AT_COST_PASSTHROUGH",
    identityVerificationLevel: "SMS_CARRIER_VERIFIED",
    maxTicketsPerIdentity: 4,
    maxTransferHops: 0,
    credentialRevealHoursBeforeStart: 3,
    credentialTokenTtlSeconds: 180,
    exchangeOpenDaysBeforeStart: 14,
    exchangeCloseMinutesAfterStart: 15,
    nativeRefundWindowDays: 170,
    delaySellerRefundUntilEventComplete: false,
    estimatedSecondaryMarkupMultiplierBps: 45000,
    requireAllInUpfrontPricing: true,
    requireStrongCustomerAuth: true,
    gdprErasureEnabled: false,
    mandatoryAntiScalpNotice:
      "特定興行入場券：興行主の同意のない有償譲渡は禁止されています（チケット不正転売禁止法対象）。"
  }),

  /** Taiwan real-name strict preset (文化創意產業發展法 §10-1 零黃牛溢價) */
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
    estimatedSecondaryMarkupMultiplierBps: 50000,
    requireAllInUpfrontPricing: true,
    requireStrongCustomerAuth: true,
    gdprErasureEnabled: false,
    mandatoryAntiScalpNotice:
      "依文化創意產業發展法第 10-1 條，嚴禁加價轉售；本場次僅限官方實名原價交換池。"
  })
} as const;

export interface JurisdictionComplianceResult {
  compliant: boolean;
  warnings: string[];
  errors: string[];
}

export function isGdprScaJurisdiction(jurisdictionCode: string): boolean {
  const upper = jurisdictionCode.toUpperCase();
  return GDPR_SCA_JURISDICTION_PREFIXES.some((prefix) => upper.startsWith(prefix));
}

export function validatePolicyForJurisdiction(
  rawPolicy: PolicyConfig
): JurisdictionComplianceResult {
  const policy = PolicyConfigSchema.parse(rawPolicy);
  const warnings: string[] = [];
  const errors: string[] = [];
  const code = policy.jurisdictionCode.toUpperCase();

  const isMandatoryTransferState = (
    US_MANDATORY_TRANSFER_STATES as readonly string[]
  ).includes(code);

  if (isMandatoryTransferState && policy.transferMode !== "DIRECT_TRANSFER_ALLOWED") {
    errors.push(
      `Jurisdiction ${policy.jurisdictionCode} protects consumer ticket transferability; transferMode must be DIRECT_TRANSFER_ALLOWED instead of ${policy.transferMode}.`
    );
  }

  if (code.startsWith("US-") && !policy.requireAllInUpfrontPricing) {
    errors.push(
      `Jurisdiction ${policy.jurisdictionCode} requires all-in upfront pricing under US FTC 16 C.F.R. Part 464.`
    );
  }

  if (isGdprScaJurisdiction(code)) {
    if (!policy.gdprErasureEnabled) {
      errors.push(
        `Jurisdiction ${policy.jurisdictionCode} requires GDPR Article 17 erasure support (gdprErasureEnabled must be true).`
      );
    }
    if (!policy.requireStrongCustomerAuth) {
      errors.push(
        `Jurisdiction ${policy.jurisdictionCode} requires PSD2/UK Strong Customer Authentication (requireStrongCustomerAuth must be true).`
      );
    }
  }

  if (code === "JP" && !policy.mandatoryAntiScalpNotice?.trim()) {
    errors.push(
      "Jurisdiction JP requires mandatoryAntiScalpNotice on the ticket to qualify under Japan's Ticket Resale Prohibition Act."
    );
  }

  if (code === "EU-IT" && policy.identityVerificationLevel !== "GOV_ID_KYC") {
    warnings.push(
      "Italy (EU-IT) AGCOM nominativo rules typically mandate GOV_ID_KYC identity verification for venues over 5,000 seats."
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
      `Anti-scalping violation: requested resale price (${requestedPriceCents} minor units) exceeds face-value cap (${maxAllowed} minor units).`
    );
  }
}

/**
 * Estimates single-leg card processing fee in integer minor units.
 */
export function estimateGatewayFeeCents(
  amountMinorUnits: number,
  gatewayRateBps = 290,
  gatewayFixedMinor = 30
): number {
  if (amountMinorUnits <= 0) return 0;
  return Math.round((amountMinorUnits * gatewayRateBps) / 10000) + gatewayFixedMinor;
}

/**
 * Calculates exact integer minor-unit breakdown for an atomic Refund-and-Reissue exchange cycle.
 * Supports regional currency fee profiles (USD, EUR, GBP, TWD, JPY, AUD).
 */
export function calculateResaleBreakdown(
  faceValueCents: number,
  feePolicy: FeeAbsorptionPolicy,
  gatewayRateBps?: number,
  gatewayFixedCents?: number,
  currency = "USD"
): ResalePriceBreakdown {
  if (!Number.isInteger(faceValueCents) || faceValueCents <= 0) {
    throw new Error("faceValueCents must be a positive integer.");
  }

  const currencySpec = getCurrencySpec(currency);
  const rateBps = gatewayRateBps ?? currencySpec.defaultGatewayRateBps;
  const fixedMinor = gatewayFixedCents ?? currencySpec.defaultGatewayFixedMinor;

  const originalUnreturnedFee = estimateGatewayFeeCents(faceValueCents, rateBps, fixedMinor);

  if (feePolicy === "ORGANIZER_ABSORBS") {
    const newLegFee = estimateGatewayFeeCents(faceValueCents, rateBps, fixedMinor);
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
    const newLegFee = estimateGatewayFeeCents(faceValueCents, rateBps, fixedMinor);
    const buyerPaysCents = faceValueCents + newLegFee;
    const actualNewLegFee = estimateGatewayFeeCents(buyerPaysCents, rateBps, fixedMinor);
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

  const newLegFee = estimateGatewayFeeCents(faceValueCents, rateBps, fixedMinor);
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

export function exchangeCloseTimeMs(
  eventStartsAt: Date,
  policy: Pick<PolicyConfig, "exchangeCloseMinutesAfterStart">
): number {
  return eventStartsAt.getTime() + policy.exchangeCloseMinutesAfterStart * 60_000;
}

export function isExchangeWindowOpen(
  eventStartsAt: Date,
  policy: Pick<PolicyConfig, "exchangeOpenDaysBeforeStart" | "exchangeCloseMinutesAfterStart">,
  now: Date
): boolean {
  const openAtMs =
    eventStartsAt.getTime() - policy.exchangeOpenDaysBeforeStart * 24 * 60 * 60 * 1000;
  const nowMs = now.getTime();
  return nowMs >= openAtMs && nowMs < exchangeCloseTimeMs(eventStartsAt, policy);
}
