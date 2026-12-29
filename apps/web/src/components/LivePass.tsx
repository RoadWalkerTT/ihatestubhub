"use client";

import { useEffect, useState } from "react";
import QRCode from "qrcode";
import type { Api, EventRecord, TicketRecord } from "@/lib/api";
import type { UiStrings } from "@/lib/i18n";
import { CheckCircleIcon, WalletIcon } from "./Icons";

interface Pass {
  url: string;
  expires: number;
}

// A portable copy can be opened from Downloads even if the app cannot be loaded.
// Build text nodes for event and seat data. The downloaded file has no network dependencies.
function download(pass: Pass, event: EventRecord, ticket: TicketRecord, t: UiStrings) {
  if (Date.now() >= pass.expires) return;
  const doc = document.implementation.createHTMLDocument("FairPass");
  doc.documentElement.lang = t.intlLocale;
  const charset = doc.createElement("meta");
  charset.setAttribute("charset", "utf-8");
  const viewport = doc.createElement("meta");
  viewport.name = "viewport";
  viewport.content = "width=device-width, initial-scale=1";
  doc.head.prepend(charset, viewport);
  doc.body.style.cssText = "text-align:center;font:18px system-ui;color:#0f1d4a";
  const heading = doc.createElement("h2");
  heading.textContent = event.name;
  const image = doc.createElement("img");
  image.src = pass.url;
  image.alt = t.modeGamedayPass;
  image.hidden = true;
  image.style.maxWidth = "100%";
  const date = doc.createElement("p");
  date.textContent = t.expires + " " + new Date(pass.expires).toLocaleString(t.intlLocale);
  const expired = doc.createElement("p");
  expired.textContent = t.passExpired;
  const script = doc.createElement("script");
  script.textContent = `function update() {
    const expired = Date.now() >= ${pass.expires};
    document.images[0].hidden = expired;
    document.querySelector("p:last-of-type").hidden = !expired;
  }
  update();
  setInterval(update, 500);
  document.addEventListener("visibilitychange", update);`;
  doc.body.append(heading, ticket.seatLabel, date, image, expired, script);
  const file = new Blob(["<!doctype html>", doc.documentElement.outerHTML], { type: "text/html" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = "FairPass-" + ticket.id + ".html";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

export function LivePass({ t, ticket, event, demo, issueFairPass, onIssued, onSell }: {
  t: UiStrings;
  ticket: TicketRecord;
  event: EventRecord;
  demo: boolean;
  issueFairPass: Api["issueFairPass"];
  onIssued: (token: string, eventId: string) => void;
  onSell: (() => void) | undefined;
}) {
  const [now, setNow] = useState(Date.now);
  const [preview, setPreview] = useState(demo);
  const [pass, setPass] = useState<Pass | null>(null);
  const [failed, setFailed] = useState(false);
  const [saved, setSaved] = useState<number>();
  const ttl = event.policyConfig.credentialTokenTtlSeconds;
  const unlockAt = Date.parse(event.startsAt) - event.policyConfig.credentialRevealHoursBeforeStart * 3600000;
  const bypass = demo && preview;
  const unlocked = !!event.freeAdmission || !!event.paidAdmission || bypass || now >= unlockAt;

  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);

  useEffect(() => {
    if (!unlocked) {
      setPass(null);
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function issue() {
      try {
        const result = await issueFairPass(ticket.id, bypass);
        if (cancelled) return;
        const url = await QRCode.toDataURL(result.token, { width: 320, margin: 2 });
        if (cancelled) return;
        const expires = Number(result.payload.exp) * 1000;
        if (!Number.isFinite(expires) || expires <= Date.now()) throw new Error();
        setPass({ url, expires });
        setFailed(false);
        setNow(Date.now());
        onIssued(result.token, event.id);
        const lead = Math.min(30000, ttl * 100);
        timer = setTimeout(issue, Math.max(1000, expires - Date.now() - lead));
      } catch {
        if (cancelled) return;
        setFailed(true);
        timer = setTimeout(issue, 5000);
      }
    }
    void issue();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [unlocked, ticket.id, ticket.credentialVersion, event.id, bypass, ttl, issueFairPass, onIssued]);

  const seconds = pass ? Math.max(0, Math.ceil((pass.expires - now) / 1000)) : 0;
  const active = unlocked && pass && seconds > 0 ? pass : null;
  return (
    <div className="gameday-qr-zone">
      {active ? (
        <>
          <div className="tag-pill green">
            <CheckCircleIcon size={13} />
            <span>{t.qrLiveReadyLabel} · {seconds}s</span>
          </div>
          <div className="qr-security-box">
            <img src={active.url} alt={t.modeGamedayPass} width={206} height={206} />
            <span className="qr-scan-beam" aria-hidden="true" />
          </div>
          <div className="ttl-progress-bar">
            <div className="ttl-progress-fill" style={{ width: Math.min(100, seconds / ttl * 100) + "%" }} />
          </div>
        </>
      ) : (
        <p role="status" style={{ padding: 28 }}>
          {!unlocked ? t.qrUnlocksInPrefix + " " + new Date(unlockAt).toLocaleString(t.intlLocale)
            : failed || pass ? t.passUnavailable : t.generating}
        </p>
      )}
      <p style={{ fontSize: 13 }}>{t.screenshotsNotValid}</p>
      {demo && <label>
        <input type="checkbox" checked={preview} onChange={(e) => setPreview(e.target.checked)} />
        {t.previewUnlockedToggle}
      </label>}
      <div className="stack-sm" style={{ marginTop: 16 }}>
        <button type="button" className="pill-btn black full sm" disabled={!active}
          onClick={() => {
            if (!active || active.expires <= Date.now()) return;
            download(active, event, ticket, t);
            setSaved(active.expires);
          }}>
          <WalletIcon size={16} />
          <span>{t.addToWalletBtn}</span>
        </button>
        {saved && <small>{t.walletAddedNote} {new Date(saved).toLocaleTimeString(t.intlLocale)}</small>}
        {onSell && <button type="button" className="pill-btn navy full sm" onClick={onSell}>{t.sellMarketplaceBtn}</button>}
      </div>
    </div>
  );
}
