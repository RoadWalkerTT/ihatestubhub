import { describe, expect, it } from "vitest";
import {
  assertResalePriceAllowed,
  calculateResaleBreakdown,
  exchangeCloseTimeMs,
  formatMinorUnits,
  isExchangeWindowOpen,
  POLICY_PRESETS,
  selectSettlementRoute,
  validatePolicyForJurisdiction
} from "../index.js";

describe("Policy Engine, Multi-Currency, & Global Jurisdiction Compliance", () => {
  it.each([0, 30])("opens exchange inclusively and closes exactly %i minutes after start", minutes => {
    const policy = { exchangeOpenDaysBeforeStart: 1, exchangeCloseMinutesAfterStart: minutes };
    const start = new Date("2090-04-07T16:00:00Z");
    const open = start.getTime() - 86_400_000;
    const close = start.getTime() + minutes * 60_000;
    expect(exchangeCloseTimeMs(start, policy)).toBe(close);
    const available = (at: number) => isExchangeWindowOpen(start, policy, new Date(at));
    expect([open - 1, open, close - 1, close, close + 1].map(available))
      .toEqual([false, true, true, false, false]);
  });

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

  it("enforces US FTC All-In Pricing, EU/UK GDPR+SCA, and Japan statutory notice rules", () => {
    // US FTC 16 C.F.R. Part 464 violation
    const badUs = validatePolicyForJurisdiction({
      ...POLICY_PRESETS.STRICT_FACE_VALUE,
      requireAllInUpfrontPricing: false
    });
    expect(badUs.compliant).toBe(false);
    expect(badUs.errors[0]).toContain("FTC");

    // EU/UK GDPR + PSD2 SCA violation
    const badEu = validatePolicyForJurisdiction({
      ...POLICY_PRESETS.EU_FRANCE_STRICT,
      gdprErasureEnabled: false,
      requireStrongCustomerAuth: false
    });
    expect(badEu.compliant).toBe(false);
    expect(badEu.errors).toHaveLength(2);

    // Japan Ticket Resale Prohibition Act missing notice violation
    const badJp = validatePolicyForJurisdiction({
      ...POLICY_PRESETS.JP_ANTI_SCALP_ACT,
      mandatoryAntiScalpNotice: ""
    });
    expect(badJp.compliant).toBe(false);
    expect(badJp.errors[0]).toContain("JP");

    // All official regional presets must pass cleanly
    for (const preset of Object.values(POLICY_PRESETS)) {
      expect(validatePolicyForJurisdiction(preset).compliant).toBe(true);
    }
  });

  it("formats both 2-decimal (USD/EUR/GBP) and 0-decimal (TWD/JPY) currencies accurately", () => {
    expect(formatMinorUnits(4500, "USD", "en-US")).toBe("$45.00");
    expect(formatMinorUnits(5500, "EUR", "en-IE")).toBe("€55.00");
    expect(formatMinorUnits(4800, "GBP", "en-GB")).toBe("£48.00");
    expect(formatMinorUnits(2800, "TWD", "zh-TW")).toContain("2,800");
    expect(formatMinorUnits(8800, "JPY", "ja-JP")).toContain("8,800");
  });

  it("mathematically blocks any resale markup above face value", () => {
    expect(() =>
      assertResalePriceAllowed(5000, 5001, POLICY_PRESETS.STRICT_FACE_VALUE)
    ).toThrow(/Anti-scalping violation/);

    expect(() =>
      assertResalePriceAllowed(5000, 5000, POLICY_PRESETS.STRICT_FACE_VALUE)
    ).not.toThrow();
  });

  it("computes exact integer minor-unit breakdowns across USD, EUR, and TWD with zero platform profit", () => {
    const organizerAbsorbs = calculateResaleBreakdown(5000, "ORGANIZER_ABSORBS", undefined, undefined, "USD");
    expect(organizerAbsorbs.buyerPaysCents).toBe(5000);
    expect(organizerAbsorbs.sellerReceivesCents).toBe(5000);
    expect(organizerAbsorbs.platformProfitCents).toBe(0);
    // 2.9% of 5000 = 145 + 30 = 175 cents per leg -> 350 cents total subsidy
    expect(organizerAbsorbs.organizerNetSubsidyCents).toBe(350);

    // EUR uses lower EEA acquiring fee (1.5% + €0.25)
    const euBreakdown = calculateResaleBreakdown(5000, "ORGANIZER_ABSORBS", undefined, undefined, "EUR");
    expect(euBreakdown.organizerNetSubsidyCents).toBe(200); // (75 + 25) * 2 = 200 cents

    // TWD is 0-decimal (NT$2,800 -> 2.2% = NT$62 per leg)
    const twBreakdown = calculateResaleBreakdown(2800, "AT_COST_PASSTHROUGH", undefined, undefined, "TWD");
    expect(twBreakdown.buyerPaysCents).toBe(2862);
    expect(twBreakdown.sellerReceivesCents).toBe(2800);
    expect(twBreakdown.platformProfitCents).toBe(0);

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
