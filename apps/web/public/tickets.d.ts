export type Locale = "en" | "zh-TW" | "fr" | "de" | "ja";

export interface CatalogOptions {
  event?: string;
  limit?: number;
  offset?: number;
  locale?: Locale;
}

export interface PublicEvent {
  slug: string;
  name: string;
  venueName: string;
  city: string;
  startsAt: string;
  currency: string;
  priceFromMinor: number;
  decimals: number;
  entry: "lottery" | "waitlist" | "direct";
  artwork: string | null;
  url: string;
}

export type WidgetOptions = CatalogOptions & { title?: string } & (
  { layout?: undefined } | { layout: "button"; event: string }
);

export interface FairTicketsSDK {
  listEvents(options?: CatalogOptions): Promise<PublicEvent[]>;
  eventUrl(slug: string, locale?: Locale): string;
  mount(target: string | HTMLElement, options?: WidgetOptions): {
    frame: HTMLIFrameElement;
    destroy(): void;
  };
}

declare global {
  interface Window {
    FairTickets: FairTicketsSDK;
  }
}
