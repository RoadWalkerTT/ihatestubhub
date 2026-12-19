export const SUPPORTED_CURRENCIES = ["USD", "EUR", "GBP", "TWD", "JPY", "AUD"] as const;

export type SupportedCurrency = (typeof SUPPORTED_CURRENCIES)[number];

export interface CurrencySpec {
  code: SupportedCurrency;
  /** Number of decimal digits (2 for USD/EUR/GBP/AUD, 0 for TWD/JPY) */
  decimals: 0 | 2;
  defaultLocale: string;
  /** Default regional acquiring percentage rate in basis points */
  defaultGatewayRateBps: number;
  /** Default regional acquiring fixed fee in minor units (cents or whole Yen/TWD) */
  defaultGatewayFixedMinor: number;
}

export const CURRENCY_SPECS: Record<SupportedCurrency, CurrencySpec> = {
  USD: {
    code: "USD",
    decimals: 2,
    defaultLocale: "en-US",
    defaultGatewayRateBps: 290,
    defaultGatewayFixedMinor: 30
  },
  EUR: {
    code: "EUR",
    decimals: 2,
    defaultLocale: "de-DE",
    defaultGatewayRateBps: 150,
    defaultGatewayFixedMinor: 25
  },
  GBP: {
    code: "GBP",
    decimals: 2,
    defaultLocale: "en-GB",
    defaultGatewayRateBps: 150,
    defaultGatewayFixedMinor: 20
  },
  TWD: {
    code: "TWD",
    decimals: 0,
    defaultLocale: "zh-TW",
    defaultGatewayRateBps: 220,
    defaultGatewayFixedMinor: 0
  },
  JPY: {
    code: "JPY",
    decimals: 0,
    defaultLocale: "ja-JP",
    defaultGatewayRateBps: 360,
    defaultGatewayFixedMinor: 0
  },
  AUD: {
    code: "AUD",
    decimals: 2,
    defaultLocale: "en-AU",
    defaultGatewayRateBps: 175,
    defaultGatewayFixedMinor: 30
  }
};

export function getCurrencySpec(currency: string): CurrencySpec {
  const upper = currency.toUpperCase() as SupportedCurrency;
  return CURRENCY_SPECS[upper] ?? CURRENCY_SPECS.USD;
}

/**
 * Formats integer minor-unit monetary values accurately across both 2-decimal
 * (USD, EUR, GBP, AUD) and 0-decimal (TWD, JPY) ISO-4217 currencies.
 */
export function formatMinorUnits(
  amountMinorUnits: number,
  currency: string,
  locale?: string
): string {
  const spec = getCurrencySpec(currency);
  const divisor = spec.decimals === 2 ? 100 : 1;
  const majorValue = amountMinorUnits / divisor;

  return new Intl.NumberFormat(locale ?? spec.defaultLocale, {
    style: "currency",
    currency: spec.code,
    minimumFractionDigits: spec.decimals,
    maximumFractionDigits: spec.decimals
  }).format(majorValue);
}
