import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "FairFirst Tickets — Open-Source Face-Value Ticketing (ihatestubhub)",
  description:
    "The safest way to buy, hold, transfer, and resell tickets at 100% face value. Powered by ihatestubhub open-source anti-scalping infrastructure."
};

export default function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&family=Noto+Sans+JP:wght@400;500;700&family=Noto+Sans+TC:wght@400;500;700&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=Space+Grotesk:wght@600;700&display=swap"
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
