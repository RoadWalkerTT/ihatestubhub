import type { Metadata } from "next";
import { IBM_Plex_Mono, Noto_Sans_TC, Syne } from "next/font/google";
import "./globals.css";

const syne = Syne({
  subsets: ["latin"],
  weight: ["600", "700", "800"],
  variable: "--font-display"
});

const mono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-mono"
});

const notoTc = Noto_Sans_TC({
  subsets: ["latin"],
  weight: ["400", "500", "700"],
  variable: "--font-body"
});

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
    <html lang="zh-Hant" className={`${syne.variable} ${mono.variable} ${notoTc.variable}`}>
      <body>{children}</body>
    </html>
  );
}
