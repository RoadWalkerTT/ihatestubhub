import type { FairPassVerificationResult } from "@ihatestubhub/core";
import { api, ApiError, type OfflineGateBundle, type ScannerContext } from "./api";

// A partial refresh must never replace the last usable offline data.
export function validGateBundle(bundle: OfflineGateBundle, eventId: string) {
  const list = bundle?.revocationList;
  const versions = list?.minValidVersionByTicketId;
  const ids = (values: string[]) => Array.isArray(values) && values.every(id => typeof id === "string" && id.length > 0);
  return bundle?.eventId === eventId && list?.eventId === eventId &&
    typeof bundle.eventPublicKeyHex === "string" && /^[a-f0-9]{64}$/i.test(bundle.eventPublicKeyHex) &&
    ids(bundle.checkedInTicketIds) && ids(list.revokedTicketIds) &&
    Number.isSafeInteger(list.generatedAtUnixSec) && list.generatedAtUnixSec > 0 &&
    !!versions && typeof versions === "object" && !Array.isArray(versions) &&
    Object.values(versions).every(version => Number.isSafeInteger(version) && version > 0);
}

// A rotating QR has a different token but the same ticket ID. The server
// decides time validity, including when the scanner clock is wrong.
function signedTicketId(result: FairPassVerificationResult) {
  if (result.valid || result.reasonCode === "TOKEN_EXPIRED" || result.reasonCode === "TOKEN_NOT_YET_VALID") {
    return result.payload?.tid;
  }
}

// Persist a hold before sending the POST so closing the tab cannot turn an
// unanswered online admission into an offline admission. No pass is stored.
// Share the hold across assignments for this operator at the same event.
export function entryHold(operatorId: string, eventId: string, ticketId: string) {
  const key = "fairfirst.gate.checking." + JSON.stringify([operatorId, eventId, ticketId]);
  return {
    pending: () => localStorage.getItem(key) !== null,
    start() {
      const alreadyPending = localStorage.getItem(key) !== null;
      localStorage.setItem(key, "pending");
      return alreadyPending;
    },
    clear() {
      try {
        localStorage.removeItem(key);
      } catch {
        // A stale hold is safe. Keep a confirmed receipt visible to staff.
      }
    }
  };
}

export async function submitGateEntry(input: {
  scanner: ScannerContext;
  eventId: string;
  gateId: string;
  token: string;
  assigned?: { operatorId: string; pass: FairPassVerificationResult };
}) {
  const { eventId, gateId, token, assigned } = input;
  const ticketId = assigned && signedTicketId(assigned.pass);
  const hold = assigned && ticketId ? entryHold(assigned.operatorId, eventId, ticketId) : null;
  let previousHold = false;
  try {
    previousHold = hold?.start() ?? false;
  } catch {
    return { status: "storageError" as const };
  }

  try {
    const result = await api.gateCheckIn(eventId, token, gateId, input.scanner);
    const { receipt } = result;
    if (result.admitted !== true || !result.ticketId || (assigned && result.ticketId !== ticketId) ||
      receipt?.eventId !== eventId || receipt.gateId !== gateId || receipt.ticketId !== result.ticketId ||
      typeof receipt.signatureHex !== "string" || !/^[a-f0-9]{128}$/i.test(receipt.signatureHex)) {
      throw new Error("Incomplete admission receipt");
    }
    hold?.clear();
    return { status: "admitted" as const, ticketId: result.ticketId, seatLabel: result.seatLabel, receipt };
  } catch (error) {
    if (!hold || !ticketId) throw error;
    if (!(error instanceof ApiError) || error.status === 408 || error.status >= 500) {
      return { status: "uncertain" as const, ticketId };
    }
    if (error.status === 409 && error.reasonCode === "DUPLICATE_SCAN") {
      hold.clear();
      return { status: "duplicate" as const, ticketId, error };
    }
    // A rejected retry says nothing about an earlier unanswered POST.
    if (!previousHold) hold.clear();
    throw error;
  }
}
