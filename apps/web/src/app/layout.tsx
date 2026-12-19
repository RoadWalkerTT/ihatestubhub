import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "IHATESTUBHUB // Open-Source Fair-Value Ticketing & Anti-Scalping Engine",
  description:
    "Closed-loop verified lottery, zero-escrow atomic Refund-and-Reissue face-value ticket exchange, and Open FairPass Ed25519 offline gate verification."
};

export default function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-Hant">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&family=Noto+Sans+JP:wght@400;500;700&family=Noto+Sans+TC:wght@400;500;700&family=Syne:wght@600;700;800&display=swap"
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
