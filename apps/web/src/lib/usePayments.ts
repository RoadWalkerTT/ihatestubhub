import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Api, Checkout, EventRecord } from "./api";
import type { UiStrings } from "./i18n";
import { paymentCopy } from "./paymentCopy";

type Action = "sync" | "resume" | "cancel" | "refund";
type Request = { event: EventRecord; lotteryEntryId?: string } | { row: Checkout; action: Action };
interface Snapshot {
  api: Api;
  rows: Checkout[];
  failed: boolean;
}

function redirectToStripe(location: string | undefined) {
  const target = new URL(location ?? "");
  if (target.origin !== "https://checkout.stripe.com" || target.username || target.password) {
    throw new Error();
  }
  window.location.assign(target.href);
}

export function usePayments(
  api: Api, scope: "fan" | "organizer" | null, available: boolean, t: UiStrings,
  runAction: (fn: (isCurrent: () => boolean) => Promise<string>) => Promise<boolean>,
  refreshWallet: () => Promise<void>
) {
  const organizer = scope === "organizer";
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [loading, setLoading] = useState(false);
  const version = useRef(0);
  const requests = useRef(new Map<string, string>());
  const labels = paymentCopy(t);
  const refresh = useCallback(async (includeWallet = false) => {
    if (!scope) return;
    const id = ++version.current;
    setLoading(true);
    try {
      const [{ checkouts }] = await Promise.all([
        api.payments(organizer),
        includeWallet && !organizer ? refreshWallet() : null
      ]);
      if (version.current === id) setSnapshot({ api, rows: checkouts, failed: false });
    } catch {
      if (version.current === id) setSnapshot({ api, rows: [], failed: true });
    } finally {
      if (version.current === id) setLoading(false);
    }
  }, [api, organizer, scope, refreshWallet]);

  useEffect(() => {
    if (scope) void refresh();
    else setSnapshot(undefined);
    return () => { version.current++; };
  }, [refresh, scope]);
  useEffect(() => { requests.current.clear(); }, [api]);

  const own = snapshot?.api === api && !!scope ? snapshot : undefined;
  const disabled = !available || !own || own.failed || loading;
  const rows = own?.rows ?? [];
  const byEvent = useMemo(() => {
    const active = new Map<string, Checkout>();
    for (const row of own?.rows ?? []) {
      if (row.status !== "EXPIRED" && row.status !== "CANCELLED") active.set(row.eventId, row);
    }
    return active;
  }, [own]);

  async function update(input: Request) {
    if (disabled) return false;
    const requestVersion = ++version.current;
    return runAction(async isCurrent => {
      try {
        const create = "event" in input;
        let result;
        if (create) {
          const eventId = input.event.id;
          // Repeat an uncertain attempt with the original key in this session.
          const requestId = requests.current.get(eventId) ?? crypto.randomUUID();
          requests.current.set(eventId, requestId);
          result = await api.startCheckout({
            eventId, requestId, tierId: input.event.tiers[0]!.id, lotteryEntryId: input.lotteryEntryId
          });
          if (!isCurrent()) return "";
          requests.current.delete(eventId);
        } else {
          const { action, row } = input;
          result = await api.updatePayment(organizer, row.id, action === "resume" ? "sync" : action);
          if (!isCurrent()) return "";
          requests.current.delete(row.eventId);
        }
        if (requestVersion !== version.current) return "";
        const { checkout, url } = result;
        // Never store a session URL or accept one from the return page.
        if ((create || input.action === "resume") && checkout.status === "OPEN") redirectToStripe(url);
        await refresh();
        return labels.states[checkout.status];
      } catch {
        if (isCurrent() && requestVersion === version.current) await refresh();
        throw new Error(labels.failure);
      }
    });
  }

  return {
    organizer, rows, available, disabled, loading, failed: own?.failed, update, refresh,
    refreshHistory: () => refresh(true), existing: (eventId: string) => byEvent.get(eventId)
  };
}

export type PaymentControls = ReturnType<typeof usePayments>;
