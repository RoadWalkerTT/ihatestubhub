import { describe, expect, it } from "vitest";
import {
  assertResalePriceAllowed,
  calculateResaleBreakdown,
  POLICY_PRESETS,
  selectSettlementRoute,
  validatePolicyForJurisdiction
} from "../index.js";

describe("Policy Engine & Jurisdiction Compliance", () => {
  it("flags illegal non-transferability in US mandatory transfer states (NY, CO, IL, VA, CT, UT)", () => {
    const illegalNy = validatePolicyForJurisdiction({
      ...POLICY_PRESETS.STRICT_FACE_VALUE,
      jurisdictionCode: "US-NY",
      transferMode: "EXCHANGE_POOL_ONLY"
    });
    expect(illegalNy.compliant).toBe(false);
    expect(illegalNy.errors[0]).toContain("US-NY");

    const legalNy = validatePolicyForJurisdiction(POLICY_PRESETS.US_TRANSFER_COMPLIANT);
    expect(legalNy.compliant).toBe(true);
    expect(legalNy.errors).toHaveLength(0);
  });

  it("permits strict closed-loop exchange in US-GA and TW", () => {
    expect(validatePolicyForJurisdiction(POLICY_PRESETS.STRICT_FACE_VALUE).compliant).toBe(true);
    expect(validatePolicyForJurisdiction(POLICY_PRESETS.TW_REAL_NAME_STRICT).compliant).toBe(true);
  });

  it("mathematically blocks any resale markup above face value", () => {
    expect(() =>
      assertResalePriceAllowed(5000, 5001, POLICY_PRESETS.STRICT_FACE_VALUE)
    ).toThrow(/Anti-scalping violation/);

    expect(() =>
      assertResalePriceAllowed(5000, 5000, POLICY_PRESETS.STRICT_FACE_VALUE)
    ).not.toThrow();
  });

  it("computes exact integer-cent breakdowns across all three fee policies with zero platform profit", () => {
    const organizerAbsorbs = calculateResaleBreakdown(5000, "ORGANIZER_ABSORBS");
    expect(organizerAbsorbs.buyerPaysCents).toBe(5000);
    expect(organizerAbsorbs.sellerReceivesCents).toBe(5000);
    expect(organizerAbsorbs.platformProfitCents).toBe(0);
    // 2.9% of 5000 = 145 + 30 = 175 cents per leg -> 350 cents total subsidy
    expect(organizerAbsorbs.organizerNetSubsidyCents).toBe(350);

    const passthrough = calculateResaleBreakdown(5000, "AT_COST_PASSTHROUGH");
    expect(passthrough.buyerPaysCents).toBe(5175);
    expect(passthrough.sellerReceivesCents).toBe(5000);
    expect(passthrough.platformProfitCents).toBe(0);

    const split = calculateResaleBreakdown(5000, "SPLIT_AT_COST");
    expect(split.buyerPaysCents).toBe(5175);
    expect(split.sellerReceivesCents).toBe(4825);
    expect(split.organizerNetSubsidyCents).toBe(0);
    expect(split.platformProfitCents).toBe(0);
  });

  it("routes settlements around the 180-day card refund cliff", () => {
    const now = new Date("2026-12-20T00:00:00Z");
    const recentPurchase = new Date("2026-10-01T00:00:00Z");
    const oldSeasonPurchase = new Date("2026-06-01T00:00:00Z"); // > 170 days

    expect(selectSettlementRoute(recentPurchase, now, 170)).toBe("NATIVE_REFUND");
    expect(selectSettlementRoute(oldSeasonPurchase, now, 170)).toBe("FALLBACK_PAYOUT_OR_CREDIT");
  });
});
