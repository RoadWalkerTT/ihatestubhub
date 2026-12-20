import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseSiteConfig } from "../site-config.js";

describe("public website configuration", () => {
  it("preserves the stock app and fills in omitted settings", () => {
    const defaults = parseSiteConfig();
    expect(parseSiteConfig("   ")).toEqual(defaults);
    expect(defaults).toMatchObject({
      site: { locale: "en", currency: "USD" },
      theme: { font: "default" },
      features: { wallet: true, venueOps: true, marketplace: true, lottery: true }
    });
    expect(parseSiteConfig('{"features":{"venueOps":false}}').features)
      .toEqual({ ...defaults.features, venueOps: false });
  });

  it("accepts the distributed example and validated public assets", () => {
    const example = readFileSync(new URL("../../../../site.example.json", import.meta.url), "utf8");
    expect(parseSiteConfig(example).site.title).toBe("Harbor Stage");
    const custom = {
      site: { url: "https://tickets.example.invalid", locale: "zh-TW", currency: "TWD", logo: "/brand/logo.svg" },
      theme: { borderRadius: 0, fontUrl: "https://assets.example.invalid/font.woff2" },
      navigation: ["home", { label: "Help", href: "/help" }],
      eventArtwork: { "show-1": "/brand/poster.jpg" }
    };
    expect(parseSiteConfig(JSON.stringify(custom))).toMatchObject(custom);
  });

  it.each([
    { site: { url: "http://example.invalid" } },
    { site: { url: "https://example.invalid/other" } },
    { site: { logo: "//example.invalid/logo" } },
    { home: { banner: "https://example.invalid/photo?signature=private" } },
    { site: { currency: "invalid" } },
    { site: { locale: "invalid" } },
    { theme: { primary: "red; display:none" } },
    { theme: { fontUrl: '/x")}</style><script>.woff2' } },
    { theme: { fontUrl: "/brand/font.ttf" } },
    { theme: { borderRadius: 33 } },
    { eventArtwork: { event: 'x");color:red' } },
    { navigation: ["tickets"] },
    { navigation: ["home", "home"] },
    { footer: { links: [{ label: "Help", href: "javascript:alert(1)" }] } },
    { features: { marketplace: "false" } }
  ])("rejects unsupported or unsafe settings %#", input => {
    expect(() => parseSiteConfig(JSON.stringify(input))).toThrow(/Invalid SITE_CONFIG_JSON/);
  });

  it("rejects embedded credentials on public URLs", () => {
    const url = new URL("https://example.invalid/icon.png");
    url.username = "fixture";
    expect(() => parseSiteConfig(JSON.stringify({ site: { favicon: url.href } }))).toThrow(/Invalid SITE_CONFIG_JSON/);
  });

  it("rejects unexpected fields and never prints values or unknown field names", () => {
    for (const raw of ['{"private":"private"}', '{"site":{"private":"private"}}', '{"private":']) {
      expect(() => parseSiteConfig(raw)).toThrow(/^(?!.*private).*SITE_CONFIG_JSON/);
    }
  });
});
