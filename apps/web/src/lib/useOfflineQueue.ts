import { useEffect, useState } from "react";

export interface QueuedOfflineScan {
  eventId: string;
  token: string;
  gateId: string;
  scannedAtUnixSec: number;
  ticketId: string;
  reason?: string;
}

const key = "fairfirst.gate.v1";

function read(): QueuedOfflineScan[] {
  const data: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
  if (!Array.isArray(data) || !data.every((s) => s && typeof s.eventId === "string" &&
    typeof s.token === "string" && typeof s.ticketId === "string" &&
    typeof s.gateId === "string" && Number.isInteger(s.scannedAtUnixSec))) {
    throw new Error("Invalid gate queue");
  }
  return data;
}

export function useOfflineQueue(eventId: string) {
  const [scans, setScans] = useState<QueuedOfflineScan[]>([]);
  const [storageError, setStorageError] = useState(false);
  useEffect(() => {
    const restore = () => {
      try {
        setScans(read());
        setStorageError(false);
      } catch {
        setStorageError(true);
      }
    };
    restore();
    window.addEventListener("storage", restore);
    return () => window.removeEventListener("storage", restore);
  }, []);

  // Read at commit time so a response cannot erase scans added during the request.
  function commit(change: (current: QueuedOfflineScan[]) => QueuedOfflineScan[]) {
    try {
      const current = read();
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

  return {
    storageError,
    offlineQueue: scans.filter((s) => s.eventId === eventId),
    enqueue(scan: QueuedOfflineScan) {
      return commit((current) => current.some((s) => s.eventId === scan.eventId && s.ticketId === scan.ticketId)
        ? current : [...current, scan]);
    },
    reconcile(batch: QueuedOfflineScan[], results: { status: string; reasonCode?: string; ticketId?: string }[]) {
      // The batch API returns results in input order, including rejections without a ticket ID.
      const outcomes = new Map(batch.map((s, i) => [s.token, results[i]]));
      return commit((current) => current.flatMap((scan) => {
        const result = outcomes.get(scan.token);
        if (scan.eventId !== eventId || !result) return [scan];
        if (result.status === "SYNCED" && result.ticketId === scan.ticketId) return [];
        return [{ ...scan, reason: result.reasonCode ?? result.status }];
      }));
    }
  };
}
