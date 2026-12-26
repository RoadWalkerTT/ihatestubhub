import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ApiError, request } from "./api";
import { hasLegacyQueue, queueScope, recoverAssignedQueue, scansFor, type QueueScope, type QueuedOfflineScan } from "./offline-scans";

export type { QueuedOfflineScan } from "./offline-scans";

type View = {
  scope: QueueScope;
  scans: QueuedOfflineScan[];
  closed: string | null;
  legacy: boolean;
  error?: boolean;
};

// Only an invalidation marker crosses tabs. Never put pass data or account
// details into shared localStorage or send them in a broadcast.
const changedKey = "fairfirst.gate.changed";
const deviceKey = "fairfirst.gate.device";

export function useOperatorGate(operator?: string, assignedGate?: string) {
  const preference = operator && !assignedGate ? "fairfirst.gateId." + operator : null;
  const [saved, setSaved] = useState<{ preference: string; value: string }>();
  useLayoutEffect(() => {
    if (!preference) return;
    try {
      setSaved({ preference, value: localStorage.getItem(preference) || "GATE-1" });
    } catch { /* Use the default gate for this session. */ }
  }, [preference]);
  return {
    gateId: assignedGate ?? (saved?.preference === preference ? saved.value : "GATE-1"),
    setGateId(value: string) {
      if (!preference) return;
      setSaved({ preference, value });
      try { localStorage.setItem(preference, value.trim()); } catch { /* Session only. */ }
    }
  };
}

export function useOfflineQueue(
  operator: string | undefined,
  eventId: string,
  gateId: string,
  assignmentId?: string,
  onReportError?: (error: unknown) => void
) {
  const scope = useMemo(() => queueScope(operator, eventId, gateId, assignmentId),
    [operator, eventId, gateId, assignmentId]);
  const active = useRef(scope);
  const sequence = useRef(0);
  const [snapshot, setSnapshot] = useState<View>();
  const [emptyReport, setEmptyReport] = useState<View>();
  // Never render the previous operator's rows, even for one render while
  // loading this scope. Discard late callbacks on switch and unmount.
  const view = scope && snapshot?.scope === scope ? snapshot : null;
  const current = () => !!scope && active.current === scope;
  const closed = view?.closed;
  const usable = !!view && !view.error && !view.legacy;

  function failed() {
    if (scope && current()) setSnapshot({ scope, scans: [], closed: null, legacy: false, error: true });
  }

  async function restore() {
    if (!scope || !current()) return;
    const request = ++sequence.current;
    try {
      const { scans } = await scansFor(scope);
      if (!current() || sequence.current !== request) return;
      const closed = scope.marker ? localStorage.getItem(scope.marker) : null;
      setSnapshot({ scope, scans, closed, legacy: hasLegacyQueue(scope) });
    } catch {
      if (sequence.current === request) failed();
    }
  }

  useLayoutEffect(() => {
    active.current = scope;
    if (!scope) {
      setSnapshot(undefined);
      setEmptyReport(undefined);
      return;
    }
    const update = (event: StorageEvent) => {
      if (!event.key || [changedKey, scope.marker, scope.legacy].includes(event.key)) void restore();
    };
    void restore();
    window.addEventListener("storage", update);
    return () => {
      active.current = null;
      sequence.current++;
      window.removeEventListener("storage", update);
    };
  }, [scope]);

  async function refreshTabs() {
    try { localStorage.setItem(changedKey, crypto.randomUUID()); } catch { /* IndexedDB may still be available. */ }
    await restore();
  }

  async function commit(change: (scans: QueuedOfflineScan[]) => QueuedOfflineScan[]) {
    if (!scope || !current() || !usable || closed) return false;
    try {
      const { changed } = await scansFor(scope, scans =>
        current() && !hasLegacyQueue(scope) ? change(scans) : scans);
      await refreshTabs();
      return changed;
    } catch {
      failed();
      return false;
    }
  }

  useEffect(() => {
    if (!scope || !assignmentId || !usable || closed || !view) return;
    const controller = new AbortController();
    let pending = false;
    async function report() {
      if (!navigator.onLine || pending || !scope || !view || !current()) return;
      pending = true;
      try {
        let deviceId = localStorage.getItem(deviceKey);
        if (!deviceId) {
          deviceId = crypto.randomUUID();
          localStorage.setItem(deviceKey, deviceId);
        }
        const { scans } = await scansFor(scope);
        if (controller.signal.aborted || !current() || hasLegacyQueue(scope)) return;
        const conflicts = scans
          .flatMap(({ ticketId, scannedAtUnixSec, reason }) =>
            reason ? [{ ticketId, scannedAtUnixSec, reason }] : []
          )
          .slice(0, 500);
        const response = await request<{ reviewed: boolean }>(
          "/api/staff/assignments/" + assignmentId + "/report", {
            method: "POST",
            signal: controller.signal,
            body: JSON.stringify({ deviceId, pending: scans.length, conflicts })
          }
        );
        if (controller.signal.aborted || !current()) return;
        setEmptyReport(scans.length === 0 ? view : undefined);
        if (!response.reviewed || !conflicts.length) return;
        await commit(rows => {
          if (controller.signal.aborted) return rows;
          const retained = rows.filter(scan => !conflicts.some(reviewed =>
            scan.ticketId === reviewed.ticketId &&
            scan.scannedAtUnixSec === reviewed.scannedAtUnixSec &&
            scan.reason === reviewed.reason
          ));
          return retained.length === rows.length ? rows : retained;
        });
      } catch (error) {
        if (!controller.signal.aborted && current()) {
          setEmptyReport(undefined);
          onReportError?.(error);
        }
      } finally {
        pending = false;
      }
    }
    void report();
    const timer = window.setInterval(report, 30000);
    window.addEventListener("online", report);
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener("online", report);
    };
  }, [assignmentId, scope, view, usable, onReportError, closed]);

  return {
    current,
    storageError: !!view?.error,
    loading: !!scope && !view,
    legacy: !!view?.legacy,
    async recover() {
      if (!scope || !current() || !view?.legacy || !assignmentId) return;
      try {
        await recoverAssignedQueue(scope);
        await refreshTabs();
      } catch {
        failed();
      }
    },
    retired: closed === "retired",
    retiring: closed === "closing",
    canRetire: usable && !view.scans.length && (emptyReport === view || closed === "closing"),
    async retire() {
      if (!scope?.marker || !assignmentId || !current() || !navigator.onLine || !usable) throw new Error("Unavailable");
      const deviceId = localStorage.getItem(deviceKey);
      if (!deviceId || hasLegacyQueue(scope) || (await scansFor(scope)).scans.length || !current())
        throw new Error("Check the device queue.");
      localStorage.setItem(scope.marker, "closing");
      try {
        await restore();
        if ((await scansFor(scope)).scans.length || hasLegacyQueue(scope)) throw new ApiError(409, "Check the device queue.");
        if (!current()) return;
        await request("/api/staff/assignments/" + assignmentId + "/retire", {
          method: "POST",
          body: JSON.stringify({ deviceId })
        });
        localStorage.setItem(scope.marker, "retired");
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) localStorage.removeItem(scope.marker);
        throw error;
      } finally {
        await restore();
      }
    },
    offlineQueue: view?.scans ?? [],
    enqueue(scan: QueuedOfflineScan) {
      const item = { ...scan, scanId: globalThis.crypto?.randomUUID?.() };
      return commit(rows => rows.some(s => s.ticketId === scan.ticketId) ? rows : [...rows, item]);
    },
    reconcile(
      batch: QueuedOfflineScan[],
      results: { gateId?: string; status: string; reasonCode?: string; ticketId?: string }[]
    ) {
      if (results.length !== batch.length || !results.every((result, i) =>
        (!result.gateId || result.gateId === gateId) &&
        (result.status !== "SYNCED" || result.ticketId === batch[i]?.ticketId) &&
        ["SYNCED", "CONFLICT_DUPLICATE", "REJECTED"].includes(result.status))) return false;
      const outcomes = new Map(batch.map((s, i) => [s.scanId ?? s.token, results[i]]));
      return commit(rows => rows.flatMap(scan => {
        const result = outcomes.get(scan.scanId ?? scan.token);
        if (!result) return [scan];
        if (result.status === "SYNCED" && result.ticketId === scan.ticketId) return [];
        return [{ ...scan, reason: result.reasonCode ?? result.status }];
      }));
    }
  };
}
