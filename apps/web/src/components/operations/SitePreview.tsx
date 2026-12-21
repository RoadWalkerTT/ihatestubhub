import { useOperations } from "./language";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { SiteConfig } from "@ihatestubhub/core";
import { SiteContext, SiteFooter } from "../Site";
import { HomeView } from "../HomeView";
import { AppShellNav } from "../AppShellNav";
import { themeStyles } from "@/lib/theme";
import type { EventRecord } from "@/lib/api";
import { marketEvents } from "@/lib/catalog";
import { messagesFor } from "@/lib/operations-messages";
import { LOCALES } from "@/lib/i18n";

const noop = () => {};
const frameHtml =
  '<!doctype html><html><head><meta name="referrer" content="no-referrer"></head><body><div id="preview" inert></div></body></html>';

export function SitePreview({
  config,
  events,
  mobile
}: {
  config: SiteConfig;
  events: EventRecord[];
  mobile: boolean;
}) {
  const { t: labels } = useOperations();
  const ref = useRef<HTMLDivElement>(null);
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const [bounds, setBounds] = useState({ width: 900, height: 660 });

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setBounds(entry.contentRect);
    });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!target) return;
    const root = target.ownerDocument.documentElement;
    root.lang = config.site.locale;
    root.removeAttribute("style");
    for (const [key, value] of Object.entries(themeStyles(config.theme)))
      root.style.setProperty(key, String(value));
  }, [target, config]);

  const locale = config.site.locale;
  const t = LOCALES[locale];
  const width = mobile ? 390 : 1240;
  const scale = Math.max(0.05, Math.min(1, bounds.width / width, mobile ? bounds.height / 760 : 1));
  const height = mobile
    ? Math.max(760, Math.min(844, bounds.height / scale))
    : Math.max(540, bounds.height / scale);
  return (
    <div className="work-stage" ref={ref}>
      <div
        className={mobile ? "work-screen work-phone" : "work-screen"}
        style={{ width: width * scale, height: height * scale }}
      >
        <iframe
          title={labels.preview}
          width={width}
          height={height}
          sandbox="allow-same-origin"
          srcDoc={frameHtml}
          onLoad={(e) => {
            const doc = e.currentTarget.contentDocument;
            if (!doc) return;
            for (const sheet of document.querySelectorAll('link[rel="stylesheet"], style')) {
              doc.head.appendChild(sheet.cloneNode(true));
            }
            setTarget(doc.getElementById("preview"));
          }}
          style={{ transform: "scale(" + scale + ")" }}
        />
        {target &&
          createPortal(
            <SiteContext.Provider value={config}>
              <AppShellNav
                t={t}
                locale={locale}
                activeView="home"
                sessionIdentity={null}
                activeTicketsCount={0}
                onSelectView={noop}
                onChangeLocale={noop}
              />
              <HomeView
                directSale={messagesFor(locale).directSale}
                t={t}
                events={marketEvents(events, config.features)}
                activeTickets={[]}
                onGoToGamedayPass={noop}
                onGoToMarketplace={noop}
                onGoToOps={noop}
              />
              <SiteFooter />
            </SiteContext.Provider>,
            target
          )}
      </div>
    </div>
  );
}
