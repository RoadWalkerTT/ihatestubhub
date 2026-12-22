import { z } from "zod";
import { SUPPORTED_CURRENCIES } from "./currency.js";

// The parsed result crosses the server/client boundary. Never spread process.env into it.
const text = (max: number) => z.string().trim().min(1).max(max);
const color = z.string().regex(/^#[\da-f]{6}$/i);
const origin = z.string().max(255).refine(value => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === value.replace(/\/$/, "");
  } catch {
    return false;
  }
});

// Restrict public assets and links to root-relative paths or HTTPS. No credentials,
// signed query strings, protocol-relative URLs or CSS delimiters.
const publicUrl = z.string().max(1024).regex(/^(?:\/(?!\/)|https:\/\/[a-z0-9])[\w./~-]*$/i)
  .refine(value => {
    try {
      const url = new URL(value, "https://example.invalid");
      return url.protocol === "https:" && !url.pathname.startsWith("//");
    } catch {
      return false;
    }
  });
const link = z.strictObject({ label: text(40), href: publicUrl });
const view = z.enum(["home", "tickets", "marketplace", "account", "ops"]);
const navigation = z.array(z.union([view, link])).min(1).max(6).refine(items => {
  const keys = items.map(item => typeof item === "string" ? item : item.href);
  return keys.includes("home") && new Set(keys).size === keys.length;
});

// Package and extension versions are independent of application releases.
// Full-site configurations predate packages and can omit theme.version.
export const SITE_THEME_VERSION = 1;
export const SITE_EXTENSION_VERSION = 1;

export const SiteThemeSchema = z.strictObject({
  version: z.literal(SITE_THEME_VERSION),
  primary: color.optional(),
  accent: color.optional(),
  font: z.enum(["default", "system", "serif", "rounded"]).default("default"),
  fontUrl: publicUrl.refine(url => url.endsWith(".woff2")).optional(),
  borderRadius: z.number().int().min(0).max(32).optional()
});

const extensionFields = {
  version: z.literal(SITE_EXTENSION_VERSION),
  id: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
  slot: z.enum(["home.top", "home.bottom"]),
  title: text(80)
};

// Only built-in renderers may consume public extension data.
export const SiteExtensionSchema = z.discriminatedUnion("type", [
  z.strictObject({
    ...extensionFields,
    type: z.literal("notice"),
    body: text(320),
    link: link.optional()
  }),
  z.strictObject({
    ...extensionFields,
    type: z.literal("faq"),
    items: z.array(z.strictObject({ question: text(120), answer: text(400) })).min(1).max(6)
  })
]);

const extensions = z.array(SiteExtensionSchema).max(6)
  .refine(items => new Set(items.map(item => item.id)).size === items.length);

export const SiteThemePackageSchema = z.strictObject({
  theme: SiteThemeSchema,
  extensions: extensions.optional()
});

export type SiteTheme = z.output<typeof SiteThemeSchema>;
export type SiteExtension = z.output<typeof SiteExtensionSchema>;
export type SiteThemePackage = z.output<typeof SiteThemePackageSchema>;

export const SiteConfigSchema = z.strictObject({
  site: z.strictObject({
    title: text(55).optional(),
    description: text(240).optional(),
    url: origin.optional(),
    logo: publicUrl.optional(),
    favicon: publicUrl.optional(),
    locale: z.enum(["en", "zh-TW", "fr", "de", "ja"]).default("en"),
    currency: z.enum(SUPPORTED_CURRENCIES).default("USD")
  }).prefault({}),
  theme: SiteThemeSchema.partial({ version: true }).prefault({}),
  extensions: extensions.optional(),
  home: z.strictObject({
    sections: z.array(z.enum(["hero", "trust", "events"])).length(3)
      .refine(items => new Set(items).size === 3).optional(),
    banner: publicUrl.optional(),
    kicker: text(65).optional(),
    heading: text(90).optional(),
    highlight: text(55).optional(),
    subtitle: text(320).optional()
  }).prefault({}),
  eventArtwork: z.record(z.string().regex(/^[a-z0-9][a-z0-9_-]{0,119}$/i), publicUrl).default({}),
  navigation: navigation.optional(),
  footer: z.strictObject({
    text: text(180).optional(),
    links: z.array(link).max(8).default([]),
    social: z.array(link).max(6).default([])
  }).prefault({}),
  features: z.strictObject({
    wallet: z.boolean().default(true),
    marketplace: z.boolean().default(true),
    lottery: z.boolean().default(true),
    venueOps: z.boolean().default(true)
  }).prefault({})
});

export type SiteConfig = z.output<typeof SiteConfigSchema>;
export type SiteView = z.output<typeof view>;

// Apply only an explicitly versioned package. Never import a site's locale,
// feature flags, images, or navigation through the theme picker.
export function applySiteTheme(config: SiteConfig, raw: string): SiteConfig {
  try {
    const themePackage = SiteThemePackageSchema.parse(JSON.parse(raw));
    return SiteConfigSchema.parse({ ...config, ...themePackage });
  } catch {
    throw new Error("Invalid theme package or site settings. See docs/CUSTOMIZATION.md.");
  }
}

export function parseSiteConfig(raw?: string): SiteConfig {
  let input: unknown;
  try {
    input = raw?.trim() ? JSON.parse(raw) : {};
  } catch {
    throw new Error("SITE_CONFIG_JSON must contain valid JSON.");
  }
  const parsed = SiteConfigSchema.safeParse(input);
  if (!parsed.success) {
    // Even malformed input may contain a private value. Report only known fields.
    const field = parsed.error.issues[0]?.path[0];
    const section = typeof field === "string" && Object.hasOwn(SiteConfigSchema.shape, field) ? field : "root";
    throw new Error(`Invalid SITE_CONFIG_JSON (${section}). See docs/CUSTOMIZATION.md.`);
  }
  return parsed.data;
}
