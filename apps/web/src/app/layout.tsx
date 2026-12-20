import type { Metadata } from "next";
import { getSiteConfig } from "@/lib/site";
import { themeStyles } from "@/lib/theme";
import "./globals.css";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const { site, home } = await getSiteConfig();
  const title = site.title ?? "FairFirst Tickets — Open-Source Face-Value Ticketing (ihatestubhub)";
  const description = site.description ?? (site.title
    ? home.subtitle ?? site.title
    : "The safest way to buy, hold, transfer, and resell tickets at 100% face value. Powered by ihatestubhub open-source anti-scalping infrastructure.");
  const image = home.banner ?? site.logo;
  return {
    title, description,
    icons: site.favicon ? { icon: site.favicon } : undefined,
    ...(site.url && { metadataBase: new URL(site.url), alternates: { canonical: site.url } }),
    openGraph: {
      title, description, url: site.url, type: "website",
      ...(image && (site.url || image.startsWith("https://")) && { images: [image] })
    }
  };
}

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const { site, theme } = await getSiteConfig();
  return (
    <html lang={site.locale} style={themeStyles(theme)}>
      <head>
        {theme.fontUrl ? (
          <style>{`@font-face{font-family:SiteFont;src:url("${theme.fontUrl}") format("woff2");font-display:swap}`}</style>
        ) : theme.font === "default" && (
          <>
            <link rel="preconnect" href="https://fonts.googleapis.com" />
            <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
            <link
              rel="stylesheet"
              href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&family=Noto+Sans+JP:wght@400;500;700&family=Noto+Sans+TC:wght@400;500;700&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=Space+Grotesk:wght@600;700&display=swap"
            />
          </>
        )}
      </head>
      <body>{children}</body>
    </html>
  );
}
