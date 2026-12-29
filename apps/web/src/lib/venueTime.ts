// A datetime-local value represents the clock at the venue, regardless of the
// organizer's computer time zone. Require exactly one instant on that clock.
export function venueInstant(local: string, zone: string): string {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(local) || !zone || /^[+-]/.test(zone)) {
    throw new RangeError("Invalid venue date or time zone.");
  }
  const wall = Date.parse(local + ":00Z");
  if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0, 16) !== local) {
    throw new RangeError("Invalid venue date.");
  }
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  });
  function clock(instant: number) {
    const parts = Object.fromEntries(formatter.formatToParts(instant).map(p => [p.type, p.value]));
    return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
  }

  // Sample the offsets on both sides of a clock change. A spring gap has no
  // matching instant. A repeated autumn hour has two, even for a half-hour shift.
  const candidates = new Set<number>();
  for (const hours of [-36, 0, 36]) {
    const sample = wall + hours * 3600_000;
    const candidate = wall - (clock(sample) - sample);
    if (clock(candidate) === wall) candidates.add(candidate);
  }
  if (candidates.size !== 1) throw new RangeError("Missing or repeated venue time.");
  return new Date([...candidates][0]!).toISOString();
}

export function formatVenueTime(iso: string, zone: string | null | undefined, locale: string) {
  return new Date(iso).toLocaleString(locale, {
    timeZone: zone ?? undefined, weekday: "short", month: "short", day: "numeric", year: "numeric",
    hour: "2-digit", minute: "2-digit", timeZoneName: "shortOffset"
  });
}
