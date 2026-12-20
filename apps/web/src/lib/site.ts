import { cache, type CSSProperties } from "react";
import { parseSiteConfig, type SiteConfig } from "@ihatestubhub/core";

// Share one validated snapshot between metadata, layout and page per request.
export const getSiteConfig = cache(() => parseSiteConfig(process.env.SITE_CONFIG_JSON));

const fonts = {
  default: "",
  system: "system-ui, sans-serif",
  rounded: "ui-rounded, system-ui, sans-serif",
  serif: "Georgia, 'Times New Roman', serif"
};

export function themeStyles(theme: SiteConfig["theme"]): CSSProperties {
  const { primary, accent, borderRadius, font, fontUrl } = theme;
  const face = fontUrl ? "SiteFont, system-ui, sans-serif" : fonts[font];
  const styles: Record<string, string> = {};
  if (face) {
    styles["--font-display"] = face;
    styles["--font-sans"] = font === "serif" && !fontUrl ? fonts.system : face;
  }
  if (primary) {
    styles["--navy-900"] = primary;
    styles["--navy-950"] = "color-mix(in srgb, var(--navy-900) 72%, black)";
    for (const [level, weight] of [[800, 90], [700, 80], [100, 10], [50, 5]]) {
      styles[`--navy-${level}`] = `color-mix(in srgb, var(--navy-900) ${weight}%, white)`;
    }
    styles["--hero-glow"] = "var(--navy-800)";
    styles["--market-gradient"] = "linear-gradient(135deg, var(--navy-950), var(--navy-800), var(--navy-900))";
  }
  if (accent) {
    styles["--gold-500"] = accent;
    styles["--gold-400"] = "color-mix(in srgb, var(--gold-500) 85%, white)";
    styles["--gold-100"] = "color-mix(in srgb, var(--gold-500) 18%, white)";
  }
  if (borderRadius !== undefined) {
    styles["--radius-sm"] = Math.round(borderRadius * 0.65) + "px";
    styles["--radius-md"] = styles["--radius-pill"] = borderRadius + "px";
    styles["--radius-lg"] = Math.round(borderRadius * 1.4) + "px";
  }
  return styles as CSSProperties;
}
