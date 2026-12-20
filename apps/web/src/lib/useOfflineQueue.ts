import { useEffect, useState } from "react";
import { request } from "./api";

export interface QueuedOfflineScan {
  // Older saved queues have no ID and continue to use duplicate detection.
  scanId?: string;
  eventId: string;
  token: string;
  gateId: string;
  scannedAtUnixSec: number;
  ticketId: string;
  reason?: string;
}

function read(key: string): QueuedOfflineScan[] {
  const data: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
  if (
    !Array.isArray(data) ||
    !data.every(
      (s) =>
        s &&
        (s.scanId === undefined || typeof s.scanId === "string") &&
        typeof s.eventId === "string" &&
        typeof s.token === "string" &&
        typeof s.ticketId === "string" &&
        typeof s.gateId === "string" &&
        Number.isInteger(s.scannedAtUnixSec)
    )
  ) {
    throw new Error("Invalid gate queue");
  }
  return data;
}

export function useOfflineQueue(
  eventId: string,
  scope?: string,
  assignmentId?: string,
  onReportError?: (error: unknown) => void
) {
  const key = scope ? "fairfirst.gate.v2." + scope : "fairfirst.gate.v1";
  const [scans, setScans] = useState<QueuedOfflineScan[]>([]);
  const [storageError, setStorageError] = useState(false);
  useEffect(() => {
    const restore = () => {
      try {
        setScans(read(key));
        setStorageError(false);
      } catch {
        setStorageError(true);
      }
    };
    restore();
    window.addEventListener("storage", restore);
    return () => window.removeEventListener("storage", restore);
  }, [key]);

  // Read at commit time so a response cannot erase scans added during the request.
  function commit(change: (current: QueuedOfflineScan[]) => QueuedOfflineScan[]) {
    try {
      const current = read(key);
      const next = change(current);
      if (next === current) return false;
      localStorage.setItem(key, JSON.stringify(next));
      setScans(next);
      setStorageError(false);
      return true;
    } catch {
      setStorageError(true);
      return false;
    }
  }

  // Report queue counts when connected. A supervisor can acknowledge rejected
  // records only. The exact ticket, timestamp and result must still match.
  useEffect(() => {
    if (!assignmentId || storageError) return;
    const controller = new AbortController();
    let pending = false;
    async function report() {
      if (!navigator.onLine || pending) return;
      pending = true;
      try {
        const deviceKey = "fairfirst.gate.device";
        let deviceId = localStorage.getItem(deviceKey);
        if (!deviceId) {
          deviceId = crypto.randomUUID();
          localStorage.setItem(deviceKey, deviceId);
        }
        const queue = read(key);
        const conflicts = queue
          .flatMap(({ ticketId, scannedAtUnixSec, reason }) =>
            reason ? [{ ticketId, scannedAtUnixSec, reason }] : []
          )
          .slice(0, 500);
        const response = await request<{ reviewed: boolean }>(
          "/api/staff/assignments/" + assignmentId + "/report",
          {
            method: "POST",
            signal: controller.signal,
            body: JSON.stringify({ deviceId, pending: queue.length, conflicts })
          }
        );
        if (!response.reviewed || !conflicts.length || controller.signal.aborted) return;
        const current = read(key);
        const retained = current.filter(
          (scan) =>
            !conflicts.some(
              (reviewed) =>
                scan.ticketId === reviewed.ticketId &&
                scan.scannedAtUnixSec === reviewed.scannedAtUnixSec &&
                scan.reason === reviewed.reason
            )
        );
        if (current.length !== retained.length) {
          localStorage.setItem(key, JSON.stringify(retained));
          setScans(retained);
        }
      } catch (error) {
        // An outage or a revoked session must leave the local queue untouched.
        if (!controller.signal.aborted) onReportError?.(error);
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
  }, [assignmentId, key, scans, storageError, onReportError]);

  return {
    storageError,
    offlineQueue: scans.filter((s) => s.eventId === eventId),
    enqueue(scan: QueuedOfflineScan) {
      const item = { ...scan, scanId: globalThis.crypto?.randomUUID?.() };
      return commit((current) =>
        current.some((s) => s.eventId === scan.eventId && s.ticketId === scan.ticketId)
          ? current
          : [...current, item]
      );
    },
    reconcile(
      batch: QueuedOfflineScan[],
      results: { status: string; reasonCode?: string; ticketId?: string }[]
    ) {
      // The batch API returns results in input order, including rejections without a ticket ID.
      const outcomes = new Map(batch.map((s, i) => [s.scanId ?? s.token, results[i]]));
      return commit((current) =>
        current.flatMap((scan) => {
          const result = outcomes.get(scan.scanId ?? scan.token);
          if (scan.eventId !== eventId || !result) return [scan];
          if (result.status === "SYNCED" && result.ticketId === scan.ticketId) return [];
          return [{ ...scan, reason: result.reasonCode ?? result.status }];
        })
      );
    }
  };
}
