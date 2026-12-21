import { expect, test, type Page } from "@playwright/test";
import type { MemberRole, TeamRole, PaymentReview } from "@ihatestubhub/core";
import { messagesFor } from "../apps/web/src/lib/operations-messages";

const baseURL = "http://127.0.0.1:3424";
test.use({ baseURL });
const email = "workgroup@example.invalid";
const t = messagesFor("en");
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function login(page: Page, address?: string) {
  await page.route("https://fonts.**/*", (route) => route.fulfill({ body: "", contentType: "text/css" }));
  await page.goto("/organizer");
  if (address) await page.getByLabel(t.email, { exact: true }).fill(address);
  else await button(page, t.useDemo).click();
  await button(page, t.requestCode).click();
  const code = await page.getByText(t.testCode).locator("strong").innerText();
  await page.getByLabel(t.code, { exact: true }).fill(code);
  await button(page, t.signIn).click();
  await expect(button(page, t.signOut)).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  const health = await (await page.request.get("/api-proxy/health")).json();
  expect(health).toMatchObject({ demoSandboxMode: true, dbDriver: "pglite", paymentProvider: "mock-psp" });
  expect((await page.request.post("/api-proxy/api/demo/reset")).ok()).toBeTruthy();
  await login(page);
  await button(page, t.teamAccess).click();
  await expect(page.getByLabel(t.organizerLink)).toHaveValue(baseURL + "/organizer");
});

async function grant(page: Page, role: TeamRole) {
  await page.getByLabel(t.email, { exact: true }).fill(email);
  await page.getByRole("combobox", { name: t.role, exact: true }).selectOption(role);
  await button(page, t.addMember).click();
  await expect(page.locator(".work-grant").filter({ hasText: email })).toContainText(t[role]);
}
async function change(page: Page, role: MemberRole) {
  await button(page, t.editAccess).click();
  await expect(button(page, t.confirmAccess)).toBeDisabled();
  await page.getByRole("combobox", { name: t.newRole, exact: true }).selectOption(role);
  await expect(page.getByText(t.accessWarning)).toBeVisible();
  await button(page, t.confirmAccess).click();
  await expect(page.locator(".work-grant").filter({ hasText: email })).toContainText(t[role]);
}
async function fits(page: Page) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  ).toBeLessThanOrEqual(0);
}

test("a designer saves a private draft, then signs in again for read-only finance on mobile", async ({
  page,
  browser
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await grant(page, "SITE_DESIGNER");
  await fits(page);
  const colleague = await browser.newPage({ baseURL });
  try {
    await login(colleague, email);
    await expect(colleague.getByText(t.SITE_DESIGNER, { exact: true })).toBeVisible();
    for (const name of [t.getStarted, t.publish, t.rollback, t.team, t.teamAccess, t.FINANCE])
      await expect(button(colleague, name)).toHaveCount(0);
    await colleague.getByLabel("Site name").fill("A private proposal");
    await button(colleague, t.save).click();
    await expect(colleague.getByRole("status")).toHaveText(t.saved);
    expect((await (await page.request.get("/api-proxy/api/site")).json()).published).toBeNull();
    await change(page, "FINANCE");
    await fits(page);
    expect((await colleague.request.get("/api-proxy/api/organizer/site")).status()).toBe(401);
    await colleague.bringToFront();
    await colleague.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(colleague.locator(".work-login")).toBeVisible();
    await colleague.setViewportSize({ width: 390, height: 844 });
    await simulatePayments(colleague);
    await login(colleague, email);
    await expect(colleague.getByRole("heading", { name: t.FINANCE })).toBeVisible();
    await expect(colleague.locator(".work-totals").first()).toContainText(t.charged);
    await colleague.getByText(t.FULFILLMENT_FAILED, { exact: true }).click();
    await expect(colleague.locator("details[open]").getByText(t.reference, { exact: true })).toBeVisible();
    await expect(button(colleague, t.recheck)).toHaveCount(0);
    await expect(colleague.locator(".work-editor")).toHaveCount(0);
    await expect(button(colleague, t.teamAccess)).toHaveCount(0);
    await fits(colleague);
    await colleague.locator(".work-session select").selectOption("ja");
    await expect(colleague.locator(".work-totals").first()).toContainText(messagesFor("ja").paidOrders);
    await change(page, "INACTIVE");
    await colleague.reload();
    await expect(colleague.locator(".work-login")).toBeVisible();
    await expect(colleague.locator(".work-totals")).toHaveCount(0);
    await change(page, "SITE_DESIGNER");
    await page.reload();
    await expect(page.getByLabel("Site name")).toHaveValue("A private proposal");
    await expect(button(page, t.publish)).toBeEnabled();
  } finally {
    await colleague.close();
  }
});

test("an event manager publishes a show and a gate supervisor can assign it without editing it", async ({
  page,
  browser
}) => {
  await grant(page, "EVENT_MANAGER");
  const colleague = await browser.newPage({ baseURL });
  try {
    await login(colleague, email);
    const form = colleague.locator(".work-create");
    await expect(colleague.getByRole("heading", { name: t.eventList })).toBeVisible();
    await expect(button(colleague, t.teamAccess)).toHaveCount(0);
    await expect(colleague.getByLabel(t.staffEmail)).toHaveCount(0);
    await form.getByLabel("Event name").fill("Opening Night");
    await form.getByLabel("Website slug").fill("opening-night");
    await form.getByLabel("City", { exact: true }).fill("London");
    await form.getByLabel("Venue").fill("Main Hall");
    await form.getByLabel(/Start in/).fill("2090-09-05T12:00");
    await form.getByLabel("Policy preset").selectOption("UK_FACE_VALUE_CAP");
    await form.getByLabel("Currency").selectOption("GBP");
    await form.getByLabel("Capacity").fill("100");
    await form.getByLabel(/Face value/).fill("19.95");
    await button(colleague, t.publishEvent).click();
    await expect(colleague.getByRole("heading", { name: "Opening Night" })).toBeVisible();
    await change(page, "GATE_SUPERVISOR");
    await login(colleague, email);
    await expect(colleague.getByRole("heading", { name: t.team, exact: true })).toBeVisible();
    await expect(colleague.locator(".work-create")).toHaveCount(0);
    await expect(button(colleague, t.teamAccess)).toHaveCount(0);
    await colleague.getByLabel(t.staffEmail).fill("worker@example.invalid");
    await colleague
      .getByRole("combobox", { name: t.event, exact: true })
      .selectOption({ label: "Opening Night" });
    await colleague.getByLabel(t.gate, { exact: true }).fill("WEST-02");
    await button(colleague, t.invite).click();
    await expect(colleague.locator(".work-grant").filter({ hasText: "WEST-02" })).toContainText(t.pending);
  } finally {
    await colleague.close();
  }
});

async function simulatePayments(page: Page) {
  const sale: PaymentReview = {
    id: "e20bacfe-a8cc-40e8-98cc-4ee8e933ad0c",
    eventName: "Summer Jazz at the Pavilion",
    kind: "PRIMARY",
    status: "FULFILLMENT_FAILED",
    currency: "USD",
    amountCents: 12800,
    createdAt: "2026-06-12T14:00:00Z",
    canRecheck: true,
    checks: [
      {
        operatorId: "77ced408-eb89-472f-9ab7-5b31fb19ec24",
        createdAt: "2026-06-12T14:05:00Z",
        before: "PENDING",
        after: "FULFILLMENT_FAILED",
        outcome: "ERROR"
      }
    ]
  };
  const refund: PaymentReview = {
    ...sale,
    id: "pset_f642c06cd176",
    kind: "REFUND",
    amountCents: 4900,
    eventName: "The Lighthouse Sessions",
    status: "REFUND_REVIEW",
    canRecheck: false,
    checks: []
  };
  const pending: PaymentReview = {
    ...sale,
    id: "542da756-3a65-41ca-a641-859d9e17cfa5",
    kind: "MANUAL",
    eventName: "Eastside Open Air",
    status: "PENDING",
    currency: "JPY",
    amountCents: 6500,
    checks: []
  };
  let attempts = 0;
  await page.route("**/api-proxy/api/organizer/payments**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "POST") {
      expect(url.pathname).toBe("/api-proxy/api/organizer/payments/PRIMARY/" + sale.id + "/recheck");
      attempts++;
      if (attempts === 1) return route.fulfill({ json: { outcome: "ERROR", after: sale.status } });
      sale.checks.unshift({ ...sale.checks[0]!, before: sale.status, after: "PAID", outcome: "CHECKED" });
      sale.status = "PAID";
      sale.canRecheck = false;
      return route.fulfill({ json: { outcome: "CHECKED", after: sale.status } });
    }
    const q = url.searchParams.get("q") || "";
    const all = [sale, refund, pending].filter((item) => (item.eventName + item.id).includes(q));
    const open = all.filter((item) => item.status !== "PAID");
    const views = {
      open,
      all,
      fulfillment: open.filter((item) => item === sale),
      refunds: open.filter((item) => item === refund)
    };
    const items = views[url.searchParams.get("view") as keyof typeof views];
    return route.fulfill({
      json: {
        items,
        page: 1,
        pages: 1,
        counts: Object.fromEntries(Object.entries(views).map(([k, rows]) => [k, rows.length]))
      }
    });
  });
}

test("finance filters payment issues, retries an outage and shows the resolved audit history", async ({
  page
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type())) errors.push(message.text());
  });
  await button(page, t.FINANCE).click();
  await expect(page).toHaveURL(baseURL + "/organizer");
  await expect(page).toHaveTitle(/Organizer studio/);
  await expect(page.getByText(t.noOpen)).toBeVisible();
  await simulatePayments(page);
  await button(page, t.refresh).click();
  const panel = page.locator(".payment-activity");
  const sale = panel.locator("summary").filter({ hasText: "Summer Jazz" });
  await sale.click();
  await expect(panel.locator("details[open]").getByText(t.checkHelp)).toBeVisible();
  await expect(panel.getByText(t.checkHistory)).toBeVisible();
  await expect(page.locator("nextjs-portal")).toHaveCount(0);
  await fits(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await fits(page);
  await panel.getByRole("button", { name: /Open refunds/ }).click();
  await expect(sale).toHaveCount(0);
  await panel.locator("summary").click();
  await expect(panel.getByText(t.refundHelp)).toBeVisible();
  await expect(button(page, t.recheck)).toHaveCount(0);
  await panel.getByRole("button", { name: /Issuance failed/ }).click();
  await sale.click();
  await button(page, t.recheck).click();
  await expect(panel.getByRole("alert")).toContainText(t.ERROR);
  await button(page, t.recheck).click();
  await expect(panel.getByText(t.noPayments)).toBeVisible();
  await expect(panel.locator(".work-success")).toContainText(t.PAID);
  await panel.getByRole("button", { name: /All activity/ }).click();
  await panel.getByRole("searchbox").fill("e20bacfe");
  await button(page, t.search).click();
  await expect(panel.locator("summary")).toHaveCount(1);
  await sale.click();
  await expect(panel.locator(".payment-history")).toContainText(t.CHECKED);
  await expect(button(page, t.recheck)).toHaveCount(0);
  await button(page, t.clear).click();
  await expect(panel.locator("summary")).toHaveCount(3);
  await fits(page);
  expect(errors).toEqual([]);
});
