"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { SiteConfig } from "@ihatestubhub/core";

export const SiteContext = createContext<SiteConfig | null>(null);

export function useSite() {
  const config = useContext(SiteContext);
  if (!config) throw new Error("Missing website configuration.");
  return config;
}

export function getInitials(name?: string): string {
  if (!name) return "FF";
  const parts = name.split("(")[0].trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "•";
}

export function SiteFooter() {
  const { footer } = useSite();
  if (!footer.text && !footer.links.length && !footer.social.length) return null;
  return (
    <footer className="site-footer">
      <div>
        {footer.text && <span>{footer.text}</span>}
        {[footer.links, footer.social].map((links, group) => links.length > 0 && (
          <ul key={group}>
            {links.map(({ label, href }, index) => (
              <li key={index}><a href={href} rel="noreferrer">{label}</a></li>
            ))}
          </ul>
        ))}
      </div>
    </footer>
  );
}

export function PosterArt({ slug, children }: { slug: string; children: ReactNode }) {
  const { eventArtwork } = useSite();
  const image = Object.hasOwn(eventArtwork, slug) ? eventArtwork[slug] : undefined;
  return (
    <div className="poster-art-col" style={image ? {
      backgroundImage: `linear-gradient(#0006, #0009), url("${image}")`, color: "white"
    } : undefined}>
      {children}
    </div>
  );
}
