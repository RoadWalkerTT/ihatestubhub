import { useEffect, useRef, useState } from "react";
import type { HostingSummary, SiteConfig } from "@ihatestubhub/core";
import { request } from "@/lib/api";
import { useOperations } from "./language";

export type VerifySession = (signal: AbortSignal) => Promise<boolean>;

type Props = { verifySession: VerifySession; disabled: boolean } & (
  | { hosting: true }
  | { hosting?: false; site: SiteConfig | undefined }
);

export function ExportButton(props: Props) {
  const { t } = useOperations();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), [props.verifySession]);

  async function download() {
    if (pending.current || props.disabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    setBusy(true);
    setError("");
    let failure = t.sessionError;
    try {
      // The page can outlive a role change, revocation or sign-in in another tab.
      if (!(await props.verifySession(signal))) return;
      let filename: string;
      let data: HostingSummary | SiteConfig;
      if (props.hosting) {
        failure = t.hostingUnavailable;
        const { hosting } = await request<{ hosting: HostingSummary | null }>("/api/organizer/hosting", { signal });
        if (!hosting) throw new Error();
        data = hosting;
        filename = "hosting-" + hosting.period + ".json";
      } else {
        // Keep valid local edits, even when a newer draft has been saved elsewhere.
        if (!props.site) return;
        data = props.site;
        filename = "site.local.json";
      }
      if (signal.aborted) return;
      const link = document.createElement("a");
      const file = new Blob([JSON.stringify(data, null, 2) + "\n"], { type: "application/json" });
      link.href = URL.createObjectURL(file);
      link.download = filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 2000);
    } catch {
      if (!signal.aborted) setError(failure);
    } finally {
      pending.current = null;
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" disabled={props.disabled || busy} onClick={download}>
        {t.exportAction}
      </button>
      {error && <span role="alert" className="work-error">{error}</span>}
    </>
  );
}
