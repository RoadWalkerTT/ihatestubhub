// Event instants are stored in UTC. Use a fixed fallback for older events so
// the day never changes when the same ticket is opened on another device.
const styles = {
  day: { weekday: "short", month: "short", day: "numeric" },
  date: { weekday: "short", year: "numeric", month: "long", day: "numeric" },
  time: { hour: "2-digit", minute: "2-digit", timeZoneName: "shortOffset" },
  event: { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "shortOffset" },
  deadline: {
    year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
    second: "2-digit", timeZoneName: "shortOffset"
  }
} satisfies Record<string, Intl.DateTimeFormatOptions>;

export function isVenueZone(zone: string) {
  if (!zone || /^[+-]/.test(zone)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export function venueFormatter(locale: string, zone: string | null | undefined, options: Intl.DateTimeFormatOptions) {
  try {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone: zone || "UTC" });
  } catch {
    // A client's timezone database may predate the name stored by the server.
    return new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" });
  }
}

export function formatVenueTime(
  instant: string | number, locale: string, zone?: string | null, style: keyof typeof styles = "event"
) {
  return venueFormatter(locale, zone, styles[style]).format(new Date(instant));
}

// A datetime-local string has no offset. Try the offsets on both sides of any
// clock change and round-trip each candidate in the venue zone. A gap has no
// matching instant, while an overlap has two, including half-hour changes.
export function venueStartOptions(local: string, timeZone: string): Date[] {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return [];
  const wall = Date.parse(local + ":00Z");
  if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0, 16) !== local) return [];
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit"
  });
  const wallAt = (instant: number) => {
    const parts = Object.fromEntries(formatter.formatToParts(instant).map(({ type, value }) => [type, Number(value)]));
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  };
  const offsets = new Set([wall - 86400000, wall, wall + 86400000].map(probe => wallAt(probe) - probe));
  return [...offsets].map(offset => wall - offset)
    .filter(instant => wallAt(instant) === wall)
    .sort((a, b) => a - b)
    .map(instant => new Date(instant));
}
