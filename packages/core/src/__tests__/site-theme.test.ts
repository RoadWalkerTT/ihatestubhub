import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  SITE_EXTENSION_VERSION,
  SITE_THEME_VERSION,
  SiteExtensionSchema,
  SiteThemePackageSchema,
  SiteThemeSchema,
  applySiteTheme,
  parseSiteConfig
} from "../index.js";

const example = readFileSync(new URL("../../../../examples/themes/matchday.json", import.meta.url), "utf8");
const theme = { version: SITE_THEME_VERSION, primary: "#123B36" };
const notice = {
  version: SITE_EXTENSION_VERSION, type: "notice", id: "gate", slot: "home.top",
  title: "Arrivals", body: "Bring your pass.", link: { label: "Home", href: "/" }
};
const faq = {
  version: SITE_EXTENSION_VERSION, type: "faq", id: "faq", slot: "home.bottom",
  title: "At the gate", items: [{ question: "What time?", answer: "Check your ticket." }]
};
const source = parseSiteConfig(JSON.stringify({
  site: { title: "Town Stadium", locale: "zh-TW", currency: "TWD", logo: "/badge.png" },
  theme: { font: "serif", fontUrl: "/custom.woff2", borderRadius: 0 },
  home: { heading: "Match day", sections: ["events", "hero", "trust"] },
  features: { venueOps: false }, navigation: ["home", "account"], footer: { text: "Stadium" },
  eventArtwork: { match: "/pitch.png" }
}));

describe("versioned website themes", () => {
  it("keeps unversioned website defaults and exports compatible", () => {
    expect(parseSiteConfig().theme).toEqual({ font: "default" });
    expect(source).not.toHaveProperty("extensions");
    expect(parseSiteConfig(JSON.stringify(source))).toEqual(source);
    expect(SiteThemeSchema.safeParse(source.theme).success).toBe(false);
    expect(SiteThemeSchema.parse(theme)).toEqual({ ...theme, font: "default" });
    expect(SiteExtensionSchema.parse(notice)).toEqual(notice);
  });

  it("uses the example as a standalone config or a package without replacing company settings", () => {
    const pkg = SiteThemePackageSchema.parse(JSON.parse(example));
    expect(parseSiteConfig(example)).toMatchObject(pkg);
    const applied = applySiteTheme(source, example);
    expect(applied).toEqual({ ...source, ...pkg });
    expect(applied.theme.fontUrl).toBeUndefined();
    expect(applied.extensions?.map(entry => entry.type)).toEqual(["notice", "faq"]);
    expect(parseSiteConfig(JSON.stringify(applied))).toEqual(applied);
    expect(applySiteTheme(applied, example)).toEqual(applied);
    expect(source.theme.fontUrl).toEqual("/custom.woff2");
    expect(source).not.toHaveProperty("extensions");
  });

  it("retains, replaces or removes extensions explicitly and preserves their order", () => {
    const initial = applySiteTheme(source, example);
    const retained = applySiteTheme(initial, JSON.stringify({ theme }));
    expect(retained.extensions).toEqual(initial.extensions);
    const changed = applySiteTheme(retained, JSON.stringify({ theme, extensions: [faq, notice] }));
    expect(changed.extensions).toEqual([faq, notice]);
    expect(applySiteTheme(changed, JSON.stringify({ theme, extensions: [] })).extensions).toEqual([]);
  });

  it("rejects whole-site overrides and unversioned packages without reflecting file contents", () => {
    for (const raw of [
      '{"private":', JSON.stringify({ ...source, theme }), JSON.stringify({ theme: source.theme }),
      JSON.stringify({ theme, features: { wallet: false } }), JSON.stringify({ theme, private: "private" }),
      JSON.stringify({ extensions: [faq] })
    ]) {
      expect(() => applySiteTheme(source, raw)).toThrow(/^Invalid theme package or site settings\. See docs\/CUSTOMIZATION\.md\.$/);
    }
  });

  it.each([
    { theme: { ...theme, version: 2 } }, { theme: { ...theme, version: "1" } },
    { theme: { ...theme, css: "body {}" } }, { theme: { ...theme, fontUrl: "//example.invalid/font.woff2" } },
    { extensions: [{ ...notice, version: undefined }] }, { extensions: [{ ...notice, version: 0 }] },
    { extensions: [{ ...faq, version: 2 }] }, { extensions: [{ ...notice, slot: "checkout" }] },
    { extensions: [{ ...notice, type: "script" }] }, { extensions: [{ ...notice, src: "/extension.js" }] },
    { extensions: [{ ...notice, link: { label: "Details", href: "javascript:alert(1)" } }] },
    { extensions: [{ ...notice, link: { label: "Details", href: "https://example.invalid/?value=private" } }] },
    { extensions: [{ ...faq, items: [] }] }, { extensions: [{ ...faq, items: Array(7).fill(faq.items[0]) }] },
    { extensions: [notice, { ...faq, id: notice.id }] },
    { extensions: Array.from({ length: 7 }, (_, index) => ({ ...notice, id: "notice-" + index })) }
  ])("rejects invalid or unsupported data through both import paths %#", fields => {
    const raw = JSON.stringify({ theme, ...fields });
    expect(() => applySiteTheme(source, raw)).toThrow(/Invalid theme package/);
    expect(() => parseSiteConfig(raw)).toThrow(/Invalid SITE_CONFIG_JSON/);
  });
});
