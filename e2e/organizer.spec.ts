import { expect, test, type Page } from "@playwright/test";
import type { Wallet } from "../apps/web/src/lib/api";

test.use({ baseURL: "http://127.0.0.1:3422" });

const admin = "organizer@bananas.example";
const employee = "entrance@example.invalid";
const api = "/api-proxy/api";

test.beforeEach(async ({ page }) => {
  const status = await (await page.request.get("/api-proxy/health")).json();
  expect(status).toMatchObject({ demoSandboxMode: true, dbDriver: "pglite", paymentProvider: "mock-psp" });
  expect((await page.request.post(api + "/demo/reset")).ok()).toBeTruthy();
  await page.route("https://fonts.**/*", (route) => route.fulfill({ body: "", contentType: "text/css" }));
});

async function signIn(page: Page, mode: "organizer" | "staff", email: string) {
  await page.goto("/" + mode);
  await page.getByLabel("Work email").fill(email);
  await page.getByRole("button", { name: "Request code", exact: true }).click();
  const code = page.getByText("Test code").locator("strong");
  await expect(code).toHaveText(/^\d{6}$/);
  await page.getByLabel("Sign-in code").fill(await code.innerText());
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

test("a private draft can be previewed, published and rolled back", async ({ page, request }) => {
  await signIn(page, "organizer", admin);
  const frame = page.frameLocator("iframe");
  await expect(frame.locator(".app-navbar")).toBeVisible();
  await page.getByLabel("Site name").fill("South Bank Hall");
  await page.getByRole("button", { name: "Plum" }).click();
  await expect(frame.locator(".site-title")).toHaveText("South Bank Hall");
  await expect(frame.locator(".app-navbar")).toHaveCSS("background-color", "rgb(66, 36, 73)");
  const image = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64"
  );
  await page
    .getByLabel("Upload logo")
    .setInputFiles({ name: "hall.png", mimeType: "image/png", buffer: image });
  const logo = frame.locator(".site-logo");
  await expect(logo).toBeVisible();
  const path = (await logo.getAttribute("src"))!;
  expect((await request.get(path)).status()).toBe(401);
  await page.getByRole("button", { name: "Mobile", exact: true }).click();
  await expect(page.locator("iframe")).toHaveAttribute("width", "390");
  await page.getByText("Homepage", { exact: true }).click();
  await page.getByLabel("Heading", { exact: true }).fill("See you at the show");
  await page.getByLabel("Move Featured events up").click();
  await page.getByLabel("Move Featured events up").click();
  await expect(frame.locator("section").first()).toContainText("Featured");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByRole("status")).toHaveText("Draft saved privately.");
  expect((await (await request.get(api + "/site")).json()).published).toBeNull();
  await page.reload();
  await expect(page.getByLabel("Site name")).toHaveValue("South Bank Hall");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await page.getByRole("button", { name: "Confirm publish" }).click();
  await expect(page.getByRole("status")).toHaveText("Site published.");
  expect((await request.get(path)).headers()["content-type"]).toBe("image/png");
  expect(await (await request.get("/")).text()).toContain("<title>South Bank Hall</title>");
  expect(await (await request.get("/embed")).text()).toContain("South Bank Hall");
  await page.getByRole("button", { name: "Roll back" }).click();
  await page.getByRole("button", { name: "Confirm rollback" }).click();
  await expect(page.getByRole("status")).toHaveText("Previous site restored.");
  expect((await request.get(path)).status()).toBe(401);
  expect(await (await request.get("/")).text()).not.toContain("South Bank Hall");
});

test("an invited employee accepts one gate, scans on a phone and loses access when revoked", async ({
  page,
  browser
}) => {
  await page.goto("/");
  await expect(page.locator(".nav-avatar-btn")).toContainText("Alice");
  const wallet: Wallet = await (await page.request.get(api + "/wallet")).json();
  const ticket = wallet.tickets.find((t) => t.status === "ACTIVE")!;
  const pass = await (
    await page.request.post(api + "/tickets/" + ticket.id + "/fairpass", {
      data: { bypassDelayForDemo: true }
    })
  ).json();
  await signIn(page, "organizer", admin);
  await page.getByRole("button", { name: "Gate team" }).click();
  await page.getByLabel("Staff email").fill(employee);
  await page.getByRole("combobox", { name: "Event", exact: true }).selectOption(ticket.eventId);
  await page.getByLabel("Gate ID").fill("WEST-02");
  await page.getByRole("button", { name: "Create invitation" }).click();
  await expect(page.getByText("Pending", { exact: true })).toBeVisible();

  const staff = await browser.newPage({
    baseURL: new URL(page.url()).origin,
    viewport: { width: 390, height: 844 }
  });
  try {
    await staff.route("https://fonts.**/*", (route) => route.fulfill({ body: "", contentType: "text/css" }));
    await signIn(staff, "staff", employee);
    await staff.getByRole("button", { name: "Accept invitation" }).click();
    await staff.getByRole("button", { name: "Open scanner" }).click();
    await expect(staff.getByLabel("Gate ID")).toHaveValue("WEST-02");
    await expect(staff.getByLabel("Gate ID")).not.toBeEditable();
    await expect(staff.getByText(/Anti-Scalping Telemetry/)).toHaveCount(0);
    expect(await staff.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await staff.locator("textarea").fill(pass.token);
    await staff.getByRole("button", { name: /Offline Verify/ }).click();
    await staff.getByRole("button", { name: "Queue Offline" }).click();
    await staff.locator("textarea").fill(pass.token);
    await staff.getByRole("button", { name: /Commit Entry/ }).click();
    await expect(staff.locator(".ops-grid-2").getByRole("status")).toContainText("WEST-02");
    const sync = staff.getByRole("button", { name: /Sync 1 Offline/ });
    const report = staff.waitForResponse(
      (r) => r.url().endsWith("/report") && r.request().postDataJSON()?.conflicts.length === 1
    );
    await sync.click();
    expect((await report).status()).toBe(200);
    await page.getByRole("button", { name: "Refresh" }).click();
    await page.getByText("Review conflicts").click();
    await expect(page.getByText(/DUPLICATE_SCAN/)).toBeVisible();
    await page.getByRole("button", { name: "Acknowledge rejected scans" }).click();
    await expect(page.getByText(/Review recorded/)).toBeVisible();
    await staff.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(sync).toHaveCount(0);
    await page.getByRole("button", { name: "Revoke", exact: true }).click();
    await page.getByRole("button", { name: "Confirm revoke" }).click();
    await expect(page.getByText("Revoked", { exact: true })).toBeVisible();
    await staff.locator("textarea").fill(pass.token);
    await staff.getByRole("button", { name: /Commit Entry/ }).click();
    await expect(staff.getByText(/No active assignment/)).toBeVisible();
  } finally {
    await staff.close();
  }
});

test("an organizer creates an event for gate assignment with the selected currency", async ({ page }) => {
  await signIn(page, "organizer", admin);
  await page.getByRole("button", { name: "Gate team" }).click();
  await page.getByText("Create an event", { exact: true }).click();
  const form = page.locator(".work-create");
  await form.getByLabel("Event name").fill("Test show");
  await form.getByLabel("Website slug").fill("test-show");
  await form.getByLabel("City", { exact: true }).fill("London");
  await form.getByLabel("Venue").fill("South Bank");
  await form.getByLabel(/Start in/).fill("2090-09-05T12:00");
  await form.getByLabel("Policy preset").selectOption("UK_FACE_VALUE_CAP");
  await form.getByLabel("Currency").selectOption("GBP");
  await form.getByLabel("Capacity").fill("100");
  await form.getByLabel(/Face value/).fill("19.95");
  await form.getByRole("button", { name: "Publish event" }).click();
  await expect(form.getByRole("status")).toContainText("Event created");
  await page.getByRole("combobox", { name: "Event", exact: true }).selectOption({ label: "Test show" });
  const { events } = await (await page.request.get(api + "/events")).json();
  expect(events.find((e: { slug: string }) => e.slug === "test-show")).toMatchObject({
    currency: "GBP",
    tiers: [{ faceValueCents: 1995 }]
  });
});
