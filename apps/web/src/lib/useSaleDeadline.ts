import { useEffect, useState } from "react";

// Tabs can sleep past a deadline. Recheck on return and on submission.
export function useSaleClock(deadlines: number | readonly number[]) {
  const [now, setTime] = useState(() => Date.now());
  useEffect(() => {
    const times = typeof deadlines === "number" ? [deadlines] : deadlines;
    if (!times.some(Number.isFinite)) return;
    let timeout: ReturnType<typeof setTimeout>;
    function refresh() {
      clearTimeout(timeout);
      const instant = Date.now();
      setTime(instant);
      const next = times.reduce((min, time) => time > instant && time < min ? time : min, Infinity);
      if (Number.isFinite(next)) timeout = setTimeout(refresh, Math.min(next - instant, 2_147_483_647));
    }
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearTimeout(timeout);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [deadlines]);
  return now;
}

export function useSaleDeadline(deadline: number) {
  return useSaleClock(deadline) < deadline;
}
