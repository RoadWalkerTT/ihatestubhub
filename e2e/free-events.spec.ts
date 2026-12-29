import { expect, type Page } from "@playwright/test";
import { test } from "./staff-fixture.js";

test.use({ empty: true, actionTimeout: 10_000, trace: "off", video: "off", screenshot: "off" });

const direct = { name: "Open training", mode: "DIRECT", gate: "NORTH" };
const lottery = { name: "Cup final", mode: "LOTTERY", gate: "SOUTH" };
const operator = "operator@example.invalid";

async function presentPass(fan: Page, staff: Page, gate: string) {
  const qr = fan.locator(".qr-security-box img");
  await expect(qr).toBeVisible();
  // Feed the real wallet image to the other browser's camera. The scanner
  // decodes it through the app's fallback reader. Never save a QR or pass.
  const image = await qr.evaluate((img: HTMLImageElement) => img.src);
  await staff.evaluate(async src => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const context = canvas.getContext("2d")!;
    Object.defineProperty(window, "BarcodeDetector", { configurable: true, value: undefined });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: async () => {
      const stream = canvas.captureStream(10);
      const timer = window.setInterval(() => {
        if (stream.active) context.drawImage(img, 0, 0);
        else window.clearInterval(timer);
      }, 100);
      return stream;
    } });
  }, image);

  const commit = staff.getByRole("button", { name: /Commit Entry/ });
  const submit = async () => {
    await staff.getByRole("button", { name: "Start Camera" }).click();
    await expect(commit).toBeEnabled();
    const response = staff.waitForResponse("**/gate/checkin");
    await commit.click();
    return response;
  };
  const first = await submit();
  expect(first.status()).toBe(200);
  const result = await first.json();
  expect(result.admitted && result.receipt.gateId === gate && !!result.receipt.signatureHex).toBe(true);
  await expect(staff.locator(".ops-grid-2").getByRole("status")).toContainText(gate);
  expect((await submit()).status()).toBe(409);
  await expect(staff.getByRole("status")).toContainText("DUPLICATE_SCAN");
  await expect(staff.getByText(/Ticket admitted/)).toHaveCount(0);
}

test("publish free events, issue direct and lottery passes, then admit each only once", async ({
  page: admin, site
}, info) => {
  test.setTimeout(60_000);
  const fan = await site.mobile();
  const staff = await site.mobile();
  const events = [direct, lottery];
  const published = async () => {
    const response = await fan.request.get(site.api + "/events");
    expect(response.ok()).toBe(true);
    return (await response.json()).events as { id: string; name: string }[];
  };

  const widgetEntries = async () => {
    const response = await fan.request.get(site.origin + "/embed/v1/events");
    expect(response.ok()).toBe(true);
    const rows: { entry: string }[] = (await response.json()).events;
    return rows.map(row => row.entry);
  };

  await site.signIn(admin, "organizer@example.invalid");
  expect(await published()).toHaveLength(0);
  // The staff device starts with an empty catalog and stays open until sign-in.
  await site.openGuest(staff);
  expect((await fan.request.get(site.api + "/organizer/events")).status()).toBe(401);
  const article = (name: string) => admin.getByRole("article", { name, exact: true });

  for (const [index, event] of events.entries()) {
    await admin.getByRole("button", { name: "Create free event" }).click();
    await admin.getByLabel("Event name", { exact: true }).fill(event.name);
    await admin.getByLabel("Venue", { exact: true }).fill("Riverside Stadium");
    await admin.getByLabel("City", { exact: true }).fill("Harbour City");
    await admin.getByLabel("Venue time zone", { exact: true }).fill("Asia/Hong_Kong");
    const date = new Date(Date.now() + (index + 1) * 86_400_000);
    await admin.getByLabel("Start at venue", { exact: true }).fill(date.toISOString().slice(0, 16));
    await admin.getByLabel("Capacity", { exact: true }).fill("10");
    await admin.getByRole("combobox", { name: "Allocation", exact: true }).selectOption(event.mode);
    await admin.getByRole("button", { name: "Save draft" }).click();
    await expect(article(event.name)).toContainText("Draft");
    expect((await published()).map(row => row.name)).toEqual(events.slice(0, index).map(row => row.name));

    expect(await widgetEntries()).toHaveLength(index);

    // Recover the saved draft even after the form and React state disappear.
    await admin.reload();
    await expect(admin.locator(".live-dot-badge")).toHaveText("LIVE API");
    await admin.locator(".nav-avatar-btn").click();
    await article(event.name).getByRole("button", { name: "Publish event" }).click();
    await expect(article(event.name)).toContainText("Published");
    expect((await published()).map(row => row.name)).toEqual(events.slice(0, index + 1).map(row => row.name));

    await admin.getByRole("combobox", { name: "Staff event" }).selectOption({ label: event.name });
    await admin.getByLabel("Staff email").fill(operator);
    await admin.getByLabel("Assigned gate").fill(event.gate);
    await admin.getByRole("button", { name: "Send invitation" }).click();
    await expect(admin.getByRole("button", { name: "Revoke", exact: true })).toBeVisible();
    await expect.poll(() => site.invitations.length).toBe(index + 1);
    expect(site.invitations[index]?.gateId).toBe(event.gate);
    expect(site.invitations[index]?.eventName).toBe(event.name);
  }

  expect(await widgetEntries()).toEqual(["direct", "lottery"]);

  // Screenshots cover only the public catalog and free ticket page.
  await fan.setViewportSize({ width: 1366, height: 900 });
  await site.openGuest(fan);
  await fan.locator(".nav-links").getByText("Marketplace").click();
  const card = (name: string) => fan.getByRole("button", { name: new RegExp(name) });
  for (const event of events) await expect(card(event.name)).toBeVisible();
  await expect(fan.getByRole("heading", { name: "Free events" })).toBeVisible();
  await expect(fan.locator(".region-chips")).toHaveCount(0);
  expect(await fan.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await fan.screenshot({ path: info.outputPath("free-catalog.png"), animations: "disabled" });
  await fan.setViewportSize({ width: 390, height: 844 });
  await card(direct.name).click();
  await expect(fan.getByRole("heading", { name: direct.name })).toBeVisible();
  expect(await fan.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await fan.screenshot({ path: info.outputPath("free-mobile.png"), animations: "disabled" });
  expect((await fan.request.get(site.api + "/wallet")).status()).toBe(401);
  await fan.getByRole("button", { name: "Sign in to continue" }).click();
  await site.registerFan(fan, "supporter@example.invalid", "+12025550139");
  await expect(fan.getByRole("button", { name: "Get free ticket" })).toBeEnabled();
  expect((await fan.request.get(site.api + "/organizer/events")).status()).toBe(403);

  await site.signIn(staff, operator, true);
  for (const event of events) {
    const row = staff.locator(".account-row").filter({ hasText: event.name });
    await row.getByRole("button", { name: "Accept invitation" }).click();
    await expect(row).toContainText("Active");
  }
  await staff.locator(".mobile-bottom-nav").getByText("Home").click();
  await staff.getByRole("button", { name: /Venue Scanner/ }).click();
  const selector = staff.getByRole("combobox", { name: "Active Event", exact: true });
  await expect(selector.locator("option")).toHaveCount(2);

  const catalog = await published();
  for (const [index, event] of events.entries()) {
    const draw = event.mode === "LOTTERY";
    if (draw) {
      await fan.locator(".mobile-bottom-nav").getByText("Marketplace").click();
      await card(event.name).click();
    }
    await fan.getByRole("button", { name: draw ? "Enter free lottery" : "Get free ticket" }).click();
    await fan.getByRole("button", { name: "View my tickets" }).click();
    if (draw) {
      await expect(fan.getByText(/Awaiting draw/)).toBeVisible();
      await admin.getByRole("button", { name: "Refresh events" }).click();
      await article(event.name).getByRole("button", { name: "Draw lottery" }).click();
      const drawn = admin.waitForResponse("**/lottery/draw");
      await article(event.name).getByRole("button", { name: "Confirm draw" }).click();
      expect((await drawn).ok()).toBe(true);
      await expect(article(event.name)).toContainText("Draw complete");
      expect(await widgetEntries()).toEqual(["direct", "results"]);
      await fan.reload();
      await expect(fan.locator(".live-dot-badge")).toHaveText("LIVE API");
      await fan.locator(".mobile-bottom-nav").getByText(/^Tickets/).click();
      await fan.getByRole("button", { name: "Claim free ticket" }).click();
    }

    await expect(fan.locator(".gameday-pass-cap")).toContainText(event.name);
    await fan.getByRole("tab", { name: /Manage Your Tickets/ }).click();
    const row = fan.locator(".ticket-select-row").filter({ hasText: event.name });
    await expect(row).toBeVisible();
    await expect(row.getByRole("checkbox")).toBeDisabled();
    await expect(row.getByRole("button")).toHaveCount(0);
    await expect(fan.locator(".manage-sticky-bar button:enabled")).toHaveCount(0);
    await fan.getByRole("tab", { name: "Game Day Pass" }).click();
    await staff.bringToFront();
    await selector.selectOption(catalog[index]!.id);
    await expect(staff.getByLabel("Gate ID")).toHaveValue(event.gate);
    await expect(staff.getByText("Ed25519 public key")).toBeVisible();
    await presentPass(fan, staff, event.gate);
    await fan.reload();
    await expect(fan.locator(".live-dot-badge")).toHaveText("LIVE API");
    const wallet = await fan.request.get(site.api + "/wallet");
    expect(wallet.status()).toBe(200);
    const { tickets } = await wallet.json();
    expect(tickets.length).toBe(index + 1);
    expect(tickets.every((ticket: { status: string; faceValueCents: number }) =>
      ticket.status === "CHECKED_IN" && ticket.faceValueCents === 0)).toBe(true);
  }
});
