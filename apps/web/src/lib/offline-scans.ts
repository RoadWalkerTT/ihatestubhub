// IndexedDB is partitioned by the site's origin. One record per operator,
// event and gate makes compare-and-write atomic across scanner tabs.
export interface QueuedOfflineScan {
  scanId?: string;
  eventId: string;
  token: string;
  gateId: string;
  scannedAtUnixSec: number;
  ticketId: string;
  reason?: string;
}

export interface QueueScope {
  key: string;
  eventId: string;
  gateId: string;
  assignmentId?: string;
  marker?: string;
  legacy: string;
}

export function queueScope(operator: string | undefined, eventId: string, gateId: string, assignmentId?: string): QueueScope | null {
  if (!operator || !eventId || !gateId) return null;
  // Renewal after emergency revocation can recover the same operator's queue
  // on the same device. Reports and retirement still bind to the new grant.
  const lane = JSON.stringify([operator, eventId, gateId]);
  return {
    key: (assignmentId ? "assigned:" : "console:") + lane,
    eventId,
    gateId,
    assignmentId,
    marker: assignmentId && "fairfirst.gate.retired." + assignmentId,
    legacy: assignmentId ? "fairfirst.gate.v2." + lane : "fairfirst.gate.v1"
  };
}

function checked(value: unknown, scope: QueueScope): QueuedOfflineScan[] {
  if (!Array.isArray(value) || !value.every(s => s && s.eventId === scope.eventId && s.gateId === scope.gateId &&
    typeof s.ticketId === "string" && s.ticketId && typeof s.token === "string" && s.token &&
    (s.scanId === undefined || typeof s.scanId === "string") &&
    (s.reason === undefined || (typeof s.reason === "string" && /^[A-Z_0-9]{1,80}$/.test(s.reason))) &&
    Number.isSafeInteger(s.scannedAtUnixSec) && s.scannedAtUnixSec > 0))
    throw new Error("Invalid scan queue.");
  return value;
}

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("fairfirst.gate", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("queues");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

type Change = (current: QueuedOfflineScan[]) => QueuedOfflineScan[];

export async function scansFor(scope: QueueScope, change?: Change) {
  const db = await openDatabase();
  try {
    return await new Promise<{ scans: QueuedOfflineScan[]; changed: boolean }>((resolve, reject) => {
      const tx = db.transaction("queues", change ? "readwrite" : "readonly");
      const store = tx.objectStore("queues");
      const request = store.get(scope.key);
      let scans: QueuedOfflineScan[];
      let changed = false;
      request.onsuccess = () => {
        try {
          const current = request.result === undefined ? [] : checked(request.result, scope);
          scans = change && !(scope.marker && localStorage.getItem(scope.marker)) ? change(current) : current;
          if (scans !== current) {
            changed = true;
            if (scans.length) store.put(checked(scans, scope), scope.key);
            else store.delete(scope.key);
          }
        } catch {
          tx.abort();
        }
      };
      tx.onabort = () => reject(new Error("Unable to read or save scans."));
      tx.oncomplete = () => resolve({ scans, changed });
    });
  } finally {
    db.close();
  }
}

export function hasLegacyQueue(scope: QueueScope) {
  const saved = localStorage.getItem(scope.legacy);
  return saved !== null && saved !== "[]";
}

// Only a signed-in employee explicitly reopening their own scoped v2 lane
// may move it. Never adopt an ownerless v1 queue, even on the same device.
export async function recoverAssignedQueue(scope: QueueScope) {
  if (!scope.assignmentId) throw new Error("No assigned lane.");
  const saved = localStorage.getItem(scope.legacy);
  if (saved === null) return;
  const legacy = checked(JSON.parse(saved), scope);
  const { scans } = await scansFor(scope, current => {
    const merged = [...current];
    for (const item of legacy) {
      const same = merged.find(s => s.ticketId === item.ticketId);
      if (!same) merged.push(item);
      else if (same.token !== item.token || same.scanId !== item.scanId || same.scannedAtUnixSec !== item.scannedAtUnixSec)
        throw new Error("Conflicting queue entries.");
    }
    return merged;
  });
  // A closing marker can prevent the write. Never remove the source unless
  // the same scans are durable and the source is unchanged.
  if (legacy.every(item => scans.some(s => s.ticketId === item.ticketId && s.token === item.token &&
    s.scanId === item.scanId && s.scannedAtUnixSec === item.scannedAtUnixSec)) &&
    localStorage.getItem(scope.legacy) === saved) localStorage.removeItem(scope.legacy);
}
