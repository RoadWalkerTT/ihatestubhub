"use client";

import { useEffect, useRef, type ReactNode } from "react";

export function WidgetFrame({ children, locale, className }: {
  children: ReactNode;
  locale: string;
  className: string;
}) {
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    if (window.parent === window || !root.current) return;
    const observer = new ResizeObserver(([entry]) => {
      // The parent can be on any origin. Send only the widget's height.
      window.parent.postMessage({
        type: "fairtickets:resize",
        height: Math.ceil(entry.target.getBoundingClientRect().height)
      }, "*");
    });
    observer.observe(root.current);
    return () => observer.disconnect();
  }, []);
  return <main ref={root} className={className} lang={locale}>{children}</main>;
}

export function Retry({ label }: { label: string }) {
  return <button type="button" onClick={() => window.location.reload()}>{label}</button>;
}
