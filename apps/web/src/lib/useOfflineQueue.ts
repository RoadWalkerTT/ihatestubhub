import { useEffect, useRef, useState } from "react";

export interface QueuedOfflineScan {
  eventId: string;
  assignmentId?: string;
  token: string;
  gateId: string;
  scannedAtUnixSec: number;
  ticketId: string;
  reason?: string;
}

type Change = (current: QueuedOfflineScan[]) => QueuedOfflineScan[];
const queueName = "fairfirst.gate.v2";

// The old localStorage queue had no operator ID. Leave it untouched and never
// assume it belongs to the next person to sign in. Serialize read-modify-write
// in a single transaction so a late batch cannot erase newly recorded scans.
function accessQueue(operatorId: string, change?: Change) {
  return new Promise<{ scans: QueuedOfflineScan[]; changed: boolean }>((resolve, reject) => {
    const open = indexedDB.open(queueName, 1);
    open.onupgradeneeded = () => open.result.createObjectStore("operators");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("operators", change ? "readwrite" : "readonly");
      db.close();
      const store = tx.objectStore("operators");
      const read = store.get(operatorId);
      tx.onabort = () => reject(tx.error);
      read.onsuccess = () => {
        const current = read.result ?? [];
        if (!Array.isArray(current) || !current.every(s => s && typeof s.eventId === "string" &&
          typeof s.token === "string" && typeof s.ticketId === "string" &&
          typeof s.gateId === "string" && (s.assignmentId === undefined || typeof s.assignmentId === "string") &&
          Number.isInteger(s.scannedAtUnixSec))) {
          tx.abort();
          return;
        }
        const scans = change ? change(current) : current;
        const changed = scans !== current;
        if (changed) {
          if (scans.length) store.put(scans, operatorId);
          else store.delete(operatorId);
        }
        tx.oncomplete = () => resolve({ scans, changed });
      };
    };
  });
}

export function useOfflineQueue(operatorId: string | null, eventId: string, signal: AbortSignal) {
  const [queue, setQueue] = useState<{ operatorId: string; scans: QueuedOfflineScan[] } | null>(null);
  const [storageError, setStorageError] = useState(false);
  const channel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    setQueue(null);
    setStorageError(false);
    if (!operatorId) return;
    const restore = async () => {
      try {
        const { scans } = await accessQueue(operatorId);
        if (signal.aborted) return;
        setQueue({ operatorId, scans });
        setStorageError(false);
      } catch {
        if (!signal.aborted) setStorageError(true);
      }
    };
    void restore();
    if (typeof BroadcastChannel === "undefined") return;
    const updates = new BroadcastChannel(queueName);
    channel.current = updates;
    updates.onmessage = restore;
    return () => {
      channel.current = null;
      updates.close();
    };
  }, [operatorId, signal]);

  async function commit(change: Change) {
    if (!operatorId || signal.aborted) return false;
    try {
      const { scans, changed } = await accessQueue(operatorId, change);
      if (signal.aborted) return false;
      setQueue({ operatorId, scans });
      setStorageError(false);
      if (changed) channel.current?.postMessage("changed");
      return changed;
    } catch {
      if (!signal.aborted) setStorageError(true);
      return false;
    }
  }

  return {
    storageError,
    offlineQueue: queue?.operatorId === operatorId ? queue.scans.filter(s => s.eventId === eventId) : [],
    enqueue(scan: QueuedOfflineScan) {
      return commit(current => current.some(s => s.eventId === scan.eventId && s.ticketId === scan.ticketId)
        ? current : [...current, scan]);
    },
    reconcile(batch: QueuedOfflineScan[], results: { status: string; reasonCode?: string; ticketId?: string }[]) {
      // The API returns results in input order, including rejections without a ticket ID.
      const outcomes = new Map(batch.map((s, i) => [s.token, { scan: s, result: results[i] }]));
      return commit(current => current.flatMap(scan => {
        const match = outcomes.get(scan.token);
        if (scan.eventId !== eventId || !match?.result || match.scan.gateId !== scan.gateId ||
            match.scan.assignmentId !== scan.assignmentId) return [scan];
        const { result } = match;
        if (result.status === "SYNCED" && result.ticketId === scan.ticketId) return [];
        return [{ ...scan, reason: result.reasonCode ?? result.status }];
      }));
    }
  };
}
