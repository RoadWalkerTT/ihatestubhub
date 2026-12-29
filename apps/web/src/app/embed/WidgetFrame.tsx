"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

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

export function EventDate({ startsAt, locale, venueTimeZone }: { startsAt: string; locale: string; venueTimeZone?: string }) {
  // The static fallback is unambiguous. After hydration match the visitor's
  // local time in the full marketplace, including dates crossing midnight.
  const [local, setLocal] = useState(false);
  useEffect(() => setLocal(true), []);
  const date = new Date(startsAt);
  const timeZone = venueTimeZone ?? (local ? undefined : "UTC");
  return (
    <time dateTime={startsAt}>
      <span>{date.toLocaleString(locale, { month: "short", timeZone })}</span>
      <strong>{date.toLocaleString(locale, { day: "numeric", timeZone })}</strong>
      <span>{date.toLocaleString(locale, { year: "numeric", timeZone })}</span>
    </time>
  );
}
