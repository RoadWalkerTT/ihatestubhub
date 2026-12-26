import { expect, test } from "@playwright/test";
import type { EventRecord, Wallet } from "../apps/web/src/lib/api";

const branded = "http://127.0.0.1:3418/";
const walletOnly = "http://127.0.0.1:3421/";

// Both branded sites share a sandbox. Relative requests would reset the checkout suite instead.
test.beforeAll(async ({ request }) => {
  const health = await (await request.get(branded + "api-proxy/health")).json();
  expect(health).toMatchObject({ demoSandboxMode: true, dbDriver: "pglite", paymentProvider: "mock-psp" });
  await expect(await request.post(branded + "api-proxy/api/demo/reset")).toBeOK();
});

test.beforeEach(async ({ page }) => {
  await page.route("https://fonts.**/*", route => route.fulfill({ body: "", contentType: "text/css" }));
  await page.route("**/branding/*.png", route => route.fulfill({
    path: "docs/assets/01-consumer-home.png", contentType: "image/png"
  }));
});

test("one build serves the default and custom site independently", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 640 });
  await page.goto("/");
  await expect(page).toHaveTitle(/FairFirst Tickets/);
  await expect(page.locator(".nav-links")).toBeVisible();
  await expect(page.locator(".nav-links")).toContainText(/Tickets \(\d+\)/);
  await expect(page.locator(".hero-pass-preview")).toBeVisible();
  await expect(page.locator(".site-footer")).toHaveCount(0);

  const calls: string[] = [];
  page.on("request", request => calls.push(request.url()));
  await page.goto(branded);
  await expect(page).toHaveTitle("Harbor Stage");
  await expect(page.locator("html")).toHaveAttribute("lang", "fr");
  await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", /waterfront/);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", "https://tickets.example.invalid");
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute("content", "https://tickets.example.invalid/branding/banner.png");
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute("href", "/branding/icon.png");
  await expect(page.locator(".site-logo")).toHaveAttribute("src", "/branding/logo.png");
  await expect(page.locator(".site-banner")).toBeVisible();
  await expect(page.locator("h1")).toHaveText("Meet us by the water.");
  await expect(page.locator("h1")).toHaveCSS("font-family", /Georgia/);
  await expect(page.locator(".app-navbar")).toHaveCSS("background-color", "rgb(16, 62, 66)");
  await expect(page.locator(".hero-action-stack button")).toHaveCount(1);
  await expect(page.locator(".hero-action-stack button")).toHaveCSS("border-radius", "12px");
  await expect(page.locator(".hero-action-stack button")).toHaveCSS("background-color", "rgb(255, 212, 154)");
  await expect(page.locator(".nav-avatar-btn")).toContainText("Alice");
  await expect(page.locator(".nav-links > *")).toHaveText(["Accueil", "Bourse", "Compte", "Info"]);
  await expect(page.getByRole("link", { name: "Info" })).toHaveAttribute("href", "/info");
  await expect(page.getByRole("link", { name: "Social" })).toHaveAttribute("href", "https://social.example.invalid/");
  await expect(page.locator(".hero-pass-preview")).toHaveCount(0);
  await expect(page.locator(".poster-art-col")).toHaveCSS("background-image", /branding\/show\.png/);
  await page.locator(".lang-select").selectOption("en");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await page.getByRole("button", { name: "Marketplace", exact: true }).click();
  await expect(page.locator(".market-hero")).toBeVisible();
  await expect(page.locator(".poster-art-col")).toHaveCSS("background-image", /branding\/show\.png/);
  await expect(page.getByRole("button", { name: /Brooklyn/ })).toHaveCount(0);
  await page.getByRole("button", { name: /Savannah Banana Ball/ }).click();
  await expect(page.locator(".field-select")).toContainText("$45.00");
  await page.locator(".nav-links").getByRole("button", { name: "Account" }).click();
  await expect(page.locator(".account-row").filter({ hasText: "€" })).toHaveCount(2);
  expect(calls).not.toContain(branded + "api-proxy/api/wallet");
});

test("mobile menu respects navigation order and hidden features", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(branded);
  const menu = page.locator(".mobile-bottom-nav");
  await expect(menu).toBeVisible();
  await expect(menu.locator(":scope > *")).toHaveText(["Accueil", "Bourse", "Compte", "Info"]);
  await expect(page.locator(".nav-links")).toBeHidden();
  await expect(page.locator(".event-poster-card")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await menu.getByRole("button", { name: "Bourse" }).click();
  await expect(page.locator(".market-hero")).toBeVisible();
  await menu.getByRole("button", { name: "Accueil" }).click();
  await expect(page.locator(".site-banner")).toBeVisible();
});

test("wallet-only sites retain transfers and hide new sales and event browsing", async ({ page }) => {
  await page.goto(walletOnly);
  await expect(page.locator(".nav-links")).toContainText(/Tickets \(\d+\)/);
  await expect(page.locator(".nav-links")).not.toContainText("Marketplace");
  await expect(page.locator(".event-poster-card")).toHaveCount(0);
  await expect(page.locator(".hero-action-stack button")).toHaveCount(1);
  const wallet: Wallet = await (await page.request.get(walletOnly + "api-proxy/api/wallet")).json();
  const { events }: { events: EventRecord[] } = await (await page.request.get(walletOnly + "api-proxy/api/events")).json();
  const ticket = wallet.tickets.find(item => item.status === "ACTIVE")!;
  const event = events.find(item => item.id === ticket.eventId)!;
  await expect(page.locator(".hero-pass-preview")).toContainText(event.name);
  await expect(page.locator(".hero-pass-preview")).toContainText(ticket.seatLabel);
  await page.locator(".hero-gameday-btn").click();
  await expect(page.getByRole("tab", { name: /Manage Your Tickets/ })).toBeVisible();
  await expect(page.getByText("Sell on Marketplace")).toHaveCount(0);
  await page.getByRole("tab", { name: /Manage Your Tickets/ }).click();
  // The first row may be a transferred ticket. Select the active pass shown on the home page.
  const previewedPass = page.locator(".ticket-select-row")
    .filter({ hasText: event.name })
    .filter({ has: page.getByText(ticket.seatLabel, { exact: true }) });
  const transfer = page.locator(".manage-sticky-bar").getByRole("button", { name: "Transfer to Friend" });
  await expect(transfer).toBeVisible();
  await expect(transfer).toBeDisabled();
  await previewedPass.getByRole("checkbox").check();
  await expect(transfer).toBeEnabled();
  await expect(page.getByText("Sell on Marketplace")).toHaveCount(0);
});
