import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "./staff-fixture.js";

test.use({ empty: true, hosted: true, actionTimeout: 10_000, trace: "off", video: "off", screenshot: "off" });

const direct = "Harbour friendly";
const lottery = "Summer final";
const button = (scope: Page | Locator, name: string) => scope.getByRole("button", { name, exact: true });

async function publish(admin: Page, name: string, mode: "DIRECT" | "LOTTERY") {
  await button(admin, "Create paid event").click();
  await admin.getByLabel("Event name", { exact: true }).fill(name);
  await admin.getByLabel("Venue", { exact: true }).fill("Riverside Stadium");
  await admin.getByLabel("City", { exact: true }).fill("Harbour City");
  await admin.getByLabel("Venue time zone", { exact: true }).fill("UTC");
  const date = new Date(Date.now() + (mode === "DIRECT" ? 2 : 3) * 86_400_000);
  await admin.getByLabel("Start at venue", { exact: true }).fill(date.toISOString().slice(0, 16));
  await admin.getByLabel("Capacity", { exact: true }).fill("1");
  await admin.getByLabel(/Ticket price/).fill("12.50");
  await admin.getByRole("combobox", { name: "Allocation", exact: true }).selectOption(mode);
  await button(admin, "Save draft").click();
  const event = admin.getByRole("article", { name, exact: true });
  await expect(event).toContainText("Draft");
  await button(event, "Publish event").click();
  await expect(event).toContainText("Published");
  return event;
}

test("cancel a reservation, resume and verify direct checkout, refund it and pay for a lottery win", async ({
  page: admin, site
}, info) => {
  test.setTimeout(65_000);
  const fan = await site.mobile();
  const mine = fan.getByRole("region", { name: "My payments", exact: true });
  const ledger = admin.getByRole("region", { name: "Payments", exact: true });
  const marketplace = fan.locator(".mobile-bottom-nav").getByText("Marketplace");
  const card = (name: string) => fan.getByRole("button", { name: new RegExp(name) });
  const ticketStates = async () => {
    const response = await fan.request.get(site.api + "/wallet");
    expect(response.ok()).toBe(true);
    const { tickets } = await response.json();
    return tickets.map((ticket: { status: string }) => ticket.status).sort();
  };

  // Intercept every hosted navigation locally. The return links only carry
  // navigation hints. The server receives any payment approval separately.
  await fan.route("https://checkout.stripe.com/c/pay/*", route => route.fulfill({
    contentType: "text/html",
    body: '<a href="' + site.origin + '/?checkout=return">Return to tickets</a>' +
      '<a href="' + site.origin + '/?checkout=cancel">Leave checkout</a>'
  }));
  const back = async (cancel = false) => {
    await fan.getByRole("link", { name: cancel ? "Leave checkout" : "Return to tickets" }).click();
    await expect(fan.locator(".live-dot-badge")).toHaveText("LIVE API");
    await expect(mine).toBeVisible();
  };
  const openHosted = async (action: Locator) => {
    await action.click();
    await expect(fan.getByRole("link", { name: "Return to tickets" })).toBeVisible();
  };

  await site.signIn(admin, "organizer@example.invalid");
  await publish(admin, direct, "DIRECT");
  const draw = await publish(admin, lottery, "LOTTERY");

  // Only capture anonymous public pages, never the pass, inbox, ledger or provider.
  await fan.setViewportSize({ width: 1366, height: 900 });
  await site.openGuest(fan);
  await fan.locator(".nav-links").getByText("Marketplace").click();
  await expect(card(lottery)).toContainText("12.50");
  await expect(card(direct)).toContainText("12.50");
  await fan.screenshot({ path: info.outputPath("paid-catalog.png"), animations: "disabled" });
  await fan.setViewportSize({ width: 390, height: 844 });
  await card(direct).click();
  await expect(fan.getByRole("heading", { name: direct })).toBeVisible();
  await expect(button(fan, "Sign in to continue")).toBeVisible();
  expect(await fan.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await fan.screenshot({ path: info.outputPath("paid-mobile.png"), animations: "disabled" });
  await button(fan, "Sign in to continue").click();
  await site.registerFan(fan, "supporter@example.invalid", "+12025550147");
  expect((await fan.request.get(site.api + "/organizer/payments")).status()).toBe(403);

  await openHosted(button(fan, "Continue to Stripe"));
  await back(true);
  await expect(mine).toContainText("Awaiting payment");
  await button(mine, "Cancel checkout").click();
  await button(mine, "Confirm cancellation").click();
  await expect(mine).toContainText("Cancelled");
  expect(await ticketStates()).toEqual([]);

  // The only seat is available again. A success redirect alone cannot issue it.
  await marketplace.click();
  await card(direct).click();
  await openHosted(button(fan, "Continue to Stripe"));
  await back();
  await expect(mine).toContainText("Awaiting payment");
  expect(await ticketStates()).toEqual([]);
  await openHosted(button(mine, "Resume checkout"));
  await site.approvePayment();
  await back();
  await button(mine, "Check payment status").click();
  await expect(mine.getByText("Paid", { exact: true })).toBeVisible();
  expect(await ticketStates()).toEqual(["ACTIVE"]);
  await expect(fan.locator(".gameday-pass-cap")).toContainText(direct);

  await button(ledger, "Refresh payments").click();
  await expect(ledger).toContainText("Cancelled");
  const paid = ledger.getByRole("article").filter({ has: admin.getByText("Paid", { exact: true }) });
  const checked = admin.waitForResponse("**/organizer/payments/*/sync");
  await button(paid, "Check payment status").click();
  expect((await checked).ok()).toBe(true);
  expect(await ticketStates()).toEqual(["ACTIVE"]);
  await button(paid, "Full refund").click();
  await button(paid, "Confirm refund").click();
  await expect(ledger.getByText("Refunded", { exact: true })).toBeVisible();
  expect(await ticketStates()).toEqual(["REVOKED"]);

  await marketplace.click();
  await card(lottery).click();
  await button(fan, "Enter lottery").click();
  await button(fan, "View my tickets").click();
  await expect(fan.getByText(/Awaiting draw/)).toBeVisible();
  await button(admin, "Refresh events").click();
  await button(draw, "Draw lottery").click();
  await button(draw, "Confirm draw").click();
  await expect(draw).toContainText("Draw complete");
  await fan.reload();
  await expect(fan.locator(".live-dot-badge")).toHaveText("LIVE API");
  await fan.locator(".mobile-bottom-nav").getByText(/^Tickets/).click();
  await expect(mine.getByText("Refunded", { exact: true })).toBeVisible();
  await openHosted(fan.getByRole("button", { name: /^Continue to Stripe.*12\.50/ }));
  expect(await ticketStates()).toEqual(["REVOKED"]);
  await site.approvePayment();
  await back();
  await button(mine, "Check payment status").click();
  await expect(mine.getByText("Paid", { exact: true })).toBeVisible();
  expect(await ticketStates()).toEqual(["ACTIVE", "REVOKED"]);
  await expect(fan.locator(".gameday-pass-cap")).toContainText(lottery);
  await button(ledger, "Refresh payments").click();
  await expect(paid).toContainText(lottery);
  await expect(paid).toContainText("12.50");

  const filter = ledger.getByRole("searchbox");
  await filter.fill(lottery);
  await expect(ledger.getByRole("article")).toHaveCount(1);
  await filter.clear();
  await expect(ledger.getByRole("article")).toHaveCount(3);

  const summary = await admin.request.get(site.api + "/organizer/payments");
  expect(summary.ok()).toBe(true);
  const { checkouts } = await summary.json();
  expect(checkouts).toHaveLength(3);
  expect(checkouts.map((row: { status: string }) => row.status).sort()).toEqual(["CANCELLED", "PAID", "REFUNDED"]);
  for (const row of checkouts) {
    expect(row.currency).toBe("USD");
    expect(row.amountCents).toBe(1250);
    expect(row.refundedCents).toBe(row.status === "REFUNDED" ? 1250 : 0);
    expect(["url", "sessionId", "paymentIntentId", "identityId", "email"].some(key => key in row)).toBe(false);
  }

  // Delay a valid payment history response across sign-out and registration.
  // Reuse the browser and its storage to catch responses leaking between fans.
  await fan.evaluate(() => {
    const original = window.fetch;
    window.fetch = async (...args) => {
      const response = await original(...args);
      if (response.ok && response.url.endsWith("/api/checkouts")) {
        window.fetch = original;
        document.body.dataset.history = "waiting";
        await new Promise<void>(resolve =>
          window.addEventListener("release-history", () => resolve(), { once: true }));
        document.body.dataset.history = "released";
      }
      return response;
    };
  });
  await button(mine, "Refresh payments").click();
  await expect(fan.locator("body")).toHaveAttribute("data-history", "waiting");
  await fan.locator(".nav-avatar-btn").click();
  await site.signOut(fan);
  await site.registerFan(fan, "another-fan@example.invalid", "+12025550148");
  await fan.locator(".mobile-bottom-nav").getByText(/^Tickets/).click();
  await expect(mine).toContainText("No payments yet.");
  await fan.evaluate(() => window.dispatchEvent(new Event("release-history")));
  await expect(fan.locator("body")).toHaveAttribute("data-history", "released");
  expect(await ticketStates()).toEqual([]);
  await expect(mine).toContainText("No payments yet.");
  await expect(mine.getByRole("article")).toHaveCount(0);
  await expect(fan.locator(".gameday-pass-cap")).toHaveCount(0);
});
