import { useCallback, useEffect, useRef, useState } from "react";
import { AccessDenied, type Api, type GateAssignment } from "./api";

const empty: GateAssignment[] = [];

// Scope the response to the exact session. Refreshes on reconnect and after
// invitation changes supersede older responses, even for the same identity.
export function useAssignments(api: Api, signal: AbortSignal, signedIn: boolean) {
  const [snapshot, setSnapshot] = useState<{ owner: Api; rows: GateAssignment[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const version = useRef(0);

  const clear = useCallback(() => {
    if (signal.aborted) return;
    version.current++;
    setSnapshot(null);
    setFailed(true);
  }, [signal]);

  const refresh = useCallback(async () => {
    if (!signedIn || signal.aborted) return;
    const request = ++version.current;
    try {
      const { assignments } = await api.myAssignments();
      if (signal.aborted || request !== version.current) return;
      setSnapshot({ owner: api, rows: assignments });
      setFailed(false);
    } catch (error) {
      if (signal.aborted || request !== version.current) return;
      // A rejected permission must stop scanning. A lost network connection
      // leaves the operator's last authorized offline bundle available.
      if (error instanceof AccessDenied) clear();
      else setFailed(true);
    }
  }, [api, signal, signedIn, clear]);

  useEffect(() => {
    setSnapshot(null);
    setFailed(false);
    if (!signedIn) return;
    function update() {
      if (!document.hidden && navigator.onLine) void refresh();
    }
    void refresh();
    const timer = setInterval(update, 15_000);
    window.addEventListener("online", update);
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", update);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [refresh, signedIn]);

  return { assignments: snapshot?.owner === api ? snapshot.rows : empty, refresh, clear, failed };
}
