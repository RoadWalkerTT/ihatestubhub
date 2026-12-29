import { expect, test } from "@playwright/test";
import { formatVenueTime, venueInstant } from "../apps/web/src/lib/venueTime";

test("venue dates are independent of the organizer and visitor time zones", () => {
  const instant = venueInstant("2030-05-01T00:30", "Asia/Hong_Kong");
  expect(instant).toBe("2030-04-30T16:30:00.000Z");
  expect(formatVenueTime(instant, "Asia/Hong_Kong", "en-US")).toContain("May 1");
  expect(venueInstant("2030-05-01T00:30", "Asia/Kathmandu")).toBe("2030-04-30T18:45:00.000Z");
});

test("venue clocks reject date overflow, missing and repeated hours", () => {
  for (const local of ["2030-02-30T12:00", "2030-01-01T24:00", "2030-03-10T02:30", "2030-11-03T01:30"]) {
    expect(() => venueInstant(local, "America/New_York")).toThrow();
  }
  expect(() => venueInstant("2030-03-10T03:00", "Invalid/Zone")).toThrow();
  expect(venueInstant("2030-03-10T01:59", "America/New_York")).toBe("2030-03-10T06:59:00.000Z");
  expect(venueInstant("2030-03-10T03:00", "America/New_York")).toBe("2030-03-10T07:00:00.000Z");
});
