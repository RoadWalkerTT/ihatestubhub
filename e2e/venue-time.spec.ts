import { expect, test } from "@playwright/test";
import { formatVenueTime, isVenueZone, venueStartOptions } from "../apps/web/src/lib/venue-time";
import type { EventRecord } from "../apps/web/src/lib/api";

test("venue time conversion handles half-hour changes, invalid dates and repeated times", () => {
  const instants = (value: string) => venueStartOptions(value, "Australia/Lord_Howe").map(date => date.toISOString());
  expect(instants("2026-04-05T01:45")).toEqual(["2026-04-04T14:45:00.000Z", "2026-04-04T15:15:00.000Z"]);
  expect(instants("2026-10-04T02:15")).toEqual([]);
  expect(instants("2026-02-29T08:00")).toEqual([]);
  expect(venueStartOptions("2090-01-06T00:30", "Asia/Hong_Kong").map(date => date.toISOString()))
    .toEqual(["2090-01-05T16:30:00.000Z"]);
});

test("events with no known venue zone use UTC for the day and payment deadline", () => {
  expect(isVenueZone("Asia/Hong_Kong")).toBe(true);
  expect(isVenueZone("+08:00")).toBe(false);
  expect(isVenueZone("Unknown/Zone")).toBe(false);
  for (const zone of [null, undefined, "Unknown/Zone"]) {
    const instant = "2090-01-05T00:30:15.000Z";
    expect(formatVenueTime(instant, "en-US", zone, "day")).toContain("Jan 5");
    expect(formatVenueTime(instant, "en-US", zone, "deadline")).toMatch(/Jan 5, 2090.*12:30:15.*GMT/);
  }
});

test.use({ baseURL: "http://127.0.0.1:3436", timezoneId: "America/Los_Angeles" });
test("a visitor across midnight sees one venue date on posters, checkout and the ticket", async ({ page }) => {
  const startsAt = "2090-01-05T16:30:00.000Z";
  await page.route("https://fonts.**/*", route => route.fulfill({ body: "", contentType: "text/css" }));
  await page.route("**/api-proxy/api/events", async route => {
    const response = await route.fetch();
    const { events }: { events: EventRecord[] } = await response.json();
    await route.fulfill({ response, json: {
      events: events.map(event => ({ ...event, startsAt, timeZone: "Asia/Hong_Kong" }))
    } });
  });
  await page.goto("/");
  await expect(page.locator(".nav-avatar-btn")).toContainText("Alice");
  const poster = page.locator(".event-poster-card").first();
  await expect(poster.locator("time")).toContainText("Jan 6");
  await poster.click();
  await expect(page.locator(".selection-white-card time")).toContainText(/Jan 6, 2090.*12:30.*GMT\+8/);
  await page.locator(".nav-links").getByRole("button", { name: /^Tickets/ }).click();
  const pass = page.locator(".gameday-pass-card");
  await expect(pass).toContainText("January 6, 2090");
  await expect(pass).toContainText(/12:30.*GMT\+8/);
});
