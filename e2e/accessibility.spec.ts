import { expect, test, type Page } from "@playwright/test";
import type { EventRecord, Wallet } from "../apps/web/src/lib/api";

test.use({ baseURL: "http://127.0.0.1:3436" });

test.beforeEach(async ({ page }) => {
  await page.route("https://fonts.**/*", route => route.fulfill({ body: "", contentType: "text/css" }));
});

async function start(page: Page) {
  await page.goto("/");
  await expect(page.locator(".nav-avatar-btn")).toContainText("Alice");
}

const navigate = (page: Page, name: RegExp) =>
  page.locator(".nav-links").getByRole("button", { name }).press("Enter");

test("keyboard navigation skips the header and wallet tabs expose only the chosen panel", async ({ page }) => {
  await start(page);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to main content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
  await navigate(page, /^Tickets/);
  const pass = page.getByRole("tab", { name: "Game Day Pass" });
  const manage = page.getByRole("tab", { name: /Manage Your Tickets/ });
  await pass.focus();
  for (const [key, target] of [["End", manage], ["ArrowRight", pass], ["ArrowLeft", manage], ["Home", pass], ["ArrowRight", manage]] as const) {
    await page.keyboard.press(key);
    await expect(target).toBeFocused();
    await expect(target).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tabpanel")).toHaveId((await target.getAttribute("aria-controls"))!);
  }
  await expect(pass).toHaveAttribute("tabindex", "-1");
  await expect(page.getByRole("textbox", { name: /Search your events/ })).toBeVisible();
  const heading = page.locator(".venue-group-card").filter({ hasText: "Brooklyn" }).locator(".venue-group-header");
  const box = page.getByRole("checkbox", { name: /Select ticket.*Brooklyn.*Seat/i }).first();
  await expect(box).toBeVisible();
  await heading.press("Space");
  await expect(page.locator(".venue-group-header:focus")).toHaveAttribute("aria-expanded", "false");
  await expect(box).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(box).toBeVisible();
  await box.press("Space");
  await expect(box).toBeChecked();
});

test("wallet and registration dialogs contain focus, cancel on Escape and return to the trigger", async ({ page }) => {
  await start(page);
  await navigate(page, /^Tickets/);
  await page.getByRole("tab", { name: /Manage Your Tickets/ }).press("Enter");
  const row = page.locator(".ticket-select-row").filter({ hasText: "Brooklyn" }).first();
  for (const action of [/Transfer to Friend/, /Sell on Marketplace/, /Register New Fan/]) {
    const registration = action.source.includes("Register");
    if (registration) await navigate(page, /^Account/);
    const trigger = (registration ? page : row).getByRole("button", { name: action });
    await trigger.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toHaveAccessibleName(/.+/);
    const field = dialog.getByRole("textbox").first();
    await expect(field).toBeFocused();
    await expect(field).toHaveAccessibleName(/.+/);
    await page.keyboard.press("Shift+Tab");
    await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
    // Inert elements must not steal focus, even via a script in the background.
    await page.locator(".nav-links button").first().evaluate(button => button.focus());
    await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
  }
});

async function timedEvent(page: Page, allocation: "DIRECT" | "LOTTERY", offer = false) {
  const now = Date.now();
  await page.clock.install({ time: new Date(now - 60_000) });
  const { events }: { events: EventRecord[] } = await (await page.request.get("/api-proxy/api/events")).json();
  const source = events.find(event => event.name.includes("Tokyo"))!;
  const tier = { ...source.tiers[0]!, totalCapacity: 100, allocatedCount: 0, heldCount: 0 };
  const event: EventRecord = {
    ...source, allocation, lotteryStatus: offer ? "DRAWN" : "OPEN", tiers: [tier],
    startsAt: new Date(now + 1000 - (offer ? 60_000 : 0)).toISOString(),
    policyConfig: { ...source.policyConfig, exchangeCloseMinutesAfterStart: 1 }
  };
  await page.route("**/api-proxy/api/events", route => route.fulfill({ json: { events: [event] } }));
  return { now, event, tier };
}

for (const allocation of ["DIRECT", "LOTTERY"] as const) {
  test(allocation + " keyboard review closes at the event start without a refresh", async ({ page }) => {
    const { now } = await timedEvent(page, allocation);
    await start(page);
    await page.clock.pauseAt(new Date(now));
    await navigate(page, /^Marketplace/);
    await expect(page.getByRole("textbox", { name: /Search city/ })).toBeVisible();
    await expect(page.locator(".region-chip").first()).toHaveAttribute("aria-pressed", "true");
    const poster = page.getByRole("button", { name: /Tokyo Budokan/ });
    await poster.press("Enter");
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
    await page.getByRole("button", { name: "Increase ticket quantity" }).press("Space");
    await expect(page.getByRole("group", { name: /of tickets/ })).toContainText("2");
    await page.getByRole("button", { name: "Decrease ticket quantity" }).press("Space");
    await page.getByRole("button", { name: allocation === "DIRECT" ? "Buy tickets" : "Continue" }).press("Enter");
    await expect(page.getByRole("heading", { name: /Review & confirm/ })).toBeFocused();
    const submit = page.getByRole("button", { name: allocation === "DIRECT" ? /Buy tickets/ : /Confirm Fair/ });
    await page.clock.runFor(999);
    await expect(submit).toBeEnabled();
    await page.clock.runFor(1);
    await expect(submit).toBeDisabled();
    await expect(page.getByRole("main").getByRole("alert")).toContainText("Sales have closed");
    const back = page.locator(".stepper-subbar").getByRole("button", { name: "Back" });
    await back.press("Enter");
    await back.press("Enter");
    await expect(poster).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: /Search city/ })).toBeFocused();
  });
}

test("a sold-out paid tier remains available for resale only until the exchange closes", async ({ page }) => {
  const { now, event, tier } = await timedEvent(page, "DIRECT", true);
  event.lotteryStatus = "OPEN";
  tier.allocatedCount = tier.totalCapacity;
  await page.clock.pauseAt(new Date(now));
  await start(page);
  await navigate(page, /^Marketplace/);
  const poster = page.getByRole("button", { name: /Tokyo Budokan/ });
  await poster.press("Enter");
  const join = page.getByRole("button", { name: "Join waitlist" });
  await expect(join).toBeEnabled();
  await page.locator(".stepper-subbar").getByRole("button", { name: "Back" }).press("Enter");
  await expect(poster).toBeFocused();
  await page.clock.runFor(1000);
  await expect(poster).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: /Search city/ })).toBeFocused();
});

test("a stale wallet cannot extend a won lottery or an offer beyond the exchange deadline", async ({ page }) => {
  const { now, event, tier } = await timedEvent(page, "LOTTERY", true);
  await page.route("**/api-proxy/api/wallet", async route => {
    const seat = { tierId: tier.id, eventId: event.id };
    const wallet: Wallet = {
      tickets: [], transfers: [], listings: [],
      entries: [{ ...seat, id: "win", identityId: "fan", status: "WON", requestedQuantity: 1, allocatedQuantity: 1 }],
      offers: [{ ...seat, id: "offer", expiresAt: new Date(now + 900_000).toISOString(), price: tier.faceValueCents }]
    };
    await route.fulfill({ json: wallet });
  });
  await start(page);
  await page.clock.pauseAt(new Date(now));
  await navigate(page, /^Tickets/);
  const claim = page.getByRole("button", { name: /Accept offer and pay/ });
  await expect(claim).toBeVisible();
  await expect(page.getByRole("button", { name: /Claim and pay/ })).toHaveCount(0);
  await page.clock.runFor(1000);
  await expect(claim).toHaveCount(0);
});
