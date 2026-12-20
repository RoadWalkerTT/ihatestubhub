import QRCode from "qrcode";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCALES, type LocaleKey } from "../apps/web/src/lib/i18n";
import { messagesFor } from "../apps/web/src/lib/operations-messages";
import { chromium, expect, test, type Page } from "@playwright/test";
import type { Wallet, TelemetryResponse } from "../apps/web/src/lib/api";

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

async function demoPass(page: Page) {
  await page.goto("/");
  await expect(page.locator(".nav-avatar-btn")).toContainText("Alice");
  const wallet: Wallet = await (await page.request.get(api + "/wallet")).json();
  const ticket = wallet.tickets.find((t) => t.status === "ACTIVE")!;
  const pass = await (
    await page.request.post(api + "/tickets/" + ticket.id + "/fairpass", {
      data: { bypassDelayForDemo: true }
    })
  ).json();
  return { ticket, pass };
}

async function invite(page: Page, eventId: string, locale: LocaleKey = "en") {
  const t = messagesFor(locale);
  await page.getByRole("button", { name: t.team, exact: true }).click();
  await page.getByLabel(t.staffEmail).fill(employee);
  await page.getByRole("combobox", { name: t.event, exact: true }).selectOption(eventId);
  await page.getByLabel(t.gate, { exact: true }).fill("WEST-02");
  await page.getByRole("button", { name: t.invite, exact: true }).click();
  await expect(page.getByText(t.pending, { exact: true })).toBeVisible();
}

async function signIn(page: Page, mode: "organizer" | "staff", email: string, locale: LocaleKey = "en") {
  const t = messagesFor(locale);
  await page.goto("/" + mode);
  await expect(page.locator(".work-login")).toBeVisible();
  await page.locator(".work-session select").selectOption(locale);
  await page.getByLabel(t.email, { exact: true }).fill(email);
  await page.getByRole("button", { name: t.requestCode, exact: true }).click();
  const code = page.getByText(t.testCode).locator("strong");
  await expect(code).toHaveText(/^\d{6}$/);
  await page.getByLabel(t.code, { exact: true }).fill(await code.innerText());
  await page.getByRole("button", { name: t.signIn, exact: true }).click();
}

test("a private draft can be previewed, published and rolled back", async ({ page, request }) => {
  await signIn(page, "organizer", admin);
  const frame = page.frameLocator("iframe");
  await expect(frame.locator(".app-navbar")).toBeVisible();
  await expect(frame.locator(".live-dot-badge")).toHaveCount(0);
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
  const { ticket, pass } = await demoPass(page);
  await signIn(page, "organizer", admin);
  await invite(page, ticket.eventId);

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

test.describe("workspace translations", () => {
  test.use({ baseURL: "http://127.0.0.1:3423" });
  for (const [locale, heading] of [
    ["zh-TW", "主辦方工作室"],
    ["fr", "Espace organisateur"],
    ["de", "Veranstalterbereich"],
    ["ja", "主催者スタジオ"]
  ] as const) {
    test(`${locale} · workspace language stays independent through publishing and gate admission`, async ({
      page,
      browser
    }) => {
      const t = messagesFor(locale);
      const { ticket, pass } = await demoPass(page);
      await signIn(page, "organizer", admin, locale);
      await expect(page.locator(".work-brand")).toContainText(heading);
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      await page.getByLabel(t.siteName).fill("Local Hall");
      await expect(page.frameLocator("iframe").locator("html")).toHaveAttribute("lang", "en");
      await page.getByRole("button", { name: t.save, exact: true }).click();
      await expect(page.getByRole("status")).toHaveText(t.saved);
      await page.reload();
      await expect(page.locator(".work-session select")).toHaveValue(locale);
      await expect(page.getByLabel(t.siteName)).toHaveValue("Local Hall");
      await page.getByRole("button", { name: t.publish, exact: true }).click();
      await page.getByRole("button", { name: t.confirmPublish, exact: true }).click();
      await expect(page.getByRole("status")).toHaveText(t.published);
      expect((await (await page.request.get(api + "/site")).json()).published.site.locale).toBe("en");
      await page.getByRole("button", { name: t.rollback, exact: true }).click();
      await page.getByRole("button", { name: t.confirmRollback, exact: true }).click();
      await expect(page.getByRole("status")).toHaveText(t.restored);

      await page.setViewportSize({ width: 390, height: 844 });
      await invite(page, ticket.eventId, locale);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
      const staff = await browser.newPage({
        baseURL: new URL(page.url()).origin,
        viewport: { width: 390, height: 844 }
      });
      try {
        await staff.route("https://fonts.**/*", (route) =>
          route.fulfill({ body: "", contentType: "text/css" })
        );
        await signIn(staff, "staff", employee, locale);
        await staff.getByRole("button", { name: t.accept, exact: true }).click();
        await staff.getByRole("button", { name: t.openScanner, exact: true }).click();
        await expect(staff.getByLabel(LOCALES[locale].gateLabel)).toHaveValue("WEST-02");
        expect(await staff.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
        await staff.locator("textarea").fill(pass.token);
        await staff.getByRole("button", { name: LOCALES[locale].commitCheckInBtn }).click();
        await expect(staff.locator(".ops-grid-2").getByRole("status")).toContainText(
          LOCALES[locale].msgGateAdmitted
        );
        await page.getByRole("button", { name: t.revoke, exact: true }).click();
        await page.getByRole("button", { name: t.confirmRevoke, exact: true }).click();
        await expect(page.getByText(t.revoked, { exact: true })).toBeVisible();
        await staff.locator("textarea").fill(pass.token);
        await staff.getByRole("button", { name: LOCALES[locale].commitCheckInBtn }).click();
        await expect(staff.getByText(t.noAccess)).toBeVisible();
      } finally {
        await staff.close();
      }
    });
  }
});

test("a one-hour outage, lost sync reply and browser restart produce one admission", async ({ page }) => {
  const { ticket, pass } = await demoPass(page);
  await signIn(page, "organizer", admin);
  await invite(page, ticket.eventId);
  const attendance = async (): Promise<TelemetryResponse> =>
    (await page.request.get(api + "/events/" + ticket.eventId + "/telemetry")).json();
  const before = await attendance();
  const profile = await mkdtemp(join(tmpdir(), "gate-test-"));
  const open = () =>
    chromium.launchPersistentContext(profile, {
      baseURL: new URL(page.url()).origin,
      viewport: { width: 390, height: 844 }
    });
  let context = await open();
  try {
    const staff = context.pages()[0]!;
    await staff.route("https://fonts.**/*", (route) => route.fulfill({ body: "", contentType: "text/css" }));
    await staff.clock.install();
    await signIn(staff, "staff", employee);
    await staff.getByRole("button", { name: "Accept invitation" }).click();
    await staff.getByRole("button", { name: "Open scanner" }).click();
    await expect(staff.getByText(/Gate data updated/)).toBeVisible();
    await staff.evaluate(() => {
      Object.defineProperty(window, "BarcodeDetector", { value: undefined });
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
        configurable: true,
        value: async () => {
          throw new DOMException("Denied", "NotAllowedError");
        }
      });
    });
    // First open the camera *after* losing connectivity, without a native detector.
    await context.setOffline(true);
    await expect(staff.getByText(messagesFor("en").offline)).toBeVisible();
    await staff.getByRole("button", { name: "Start Camera" }).click();
    await expect(staff.getByText(LOCALES.en.cameraUnavailable)).toBeVisible();
    await staff.evaluate(
      async (qr) => {
        const img = new Image();
        img.src = qr;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext("2d")!;
        Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
          value: async () => {
            const stream = canvas.captureStream(10);
            const timer = window.setInterval(() => {
              if (stream.active) ctx.drawImage(img, 0, 0);
              else clearInterval(timer);
            }, 100);
            return stream;
          }
        });
      },
      await QRCode.toDataURL(pass.token)
    );
    await staff.getByRole("button", { name: "Start Camera" }).click();
    await expect(staff.locator("textarea")).toHaveValue(/^FP1\./);
    expect((await staff.locator("textarea").inputValue()) === pass.token).toBe(true);
    const verify = staff.getByRole("button", { name: /Offline Verify/ });
    await staff.locator("textarea").fill("");
    await staff.locator("textarea").focus();
    await staff.keyboard.insertText(pass.token);
    await expect(verify).toBeEnabled();
    await expect(staff.getByRole("button", { name: /Commit Entry/ })).toBeDisabled();
    await staff.locator(".work-session select").selectOption("fr");
    await expect(staff.getByText(messagesFor("fr").offline)).toBeVisible();
    await staff.locator(".work-session select").selectOption("en");
    await verify.click();
    await staff.getByRole("button", { name: "Queue Offline" }).click();
    await staff.locator("textarea").fill(pass.token);
    await verify.click();
    await expect(staff.getByText(/DUPLICATE_SCAN/)).toBeVisible();
    await expect(staff.getByRole("button", { name: "Queue Offline" })).toBeDisabled();
    const sync = staff.getByRole("button", { name: /Sync 1 Offline/ });
    await staff.clock.fastForward(60 * 60 * 1000);
    await expect(sync).toBeDisabled();
    await context.setOffline(false);
    await expect(staff.getByText(messagesFor("en").syncReady)).toBeVisible();
    const endpoint = "**/gate/sync-batch";
    let firstId: string | undefined;
    let committed: unknown;
    await staff.route(
      endpoint,
      async (route) => {
        firstId = route.request().postDataJSON().scans[0].scanId;
        const response = await route.fetch();
        committed = await response.json();
        await route.abort("failed");
      },
      { times: 1 }
    );
    const dropped = staff.waitForEvent("requestfailed", (r) => r.url().endsWith("/gate/sync-batch"));
    await sync.click();
    await dropped;
    expect(firstId).toMatch(/^[a-f0-9-]{36}$/);
    expect(committed).toMatchObject({ syncedCount: 1, conflictCount: 0 });
    await expect(sync).toBeEnabled();
    await context.close();

    // Start a new browser process against the same storage, without the old React state.
    context = await open();
    const reopened = context.pages()[0]!;
    await reopened.route("https://fonts.**/*", (route) =>
      route.fulfill({ body: "", contentType: "text/css" })
    );
    await reopened.goto("/staff");
    await reopened.getByRole("button", { name: "Open scanner" }).click();
    const retry = reopened.waitForResponse(endpoint);
    const pending = reopened.getByRole("button", { name: /Sync 1 Offline/ });
    await pending.click();
    const result = await retry;
    expect(result.request().postDataJSON().scans[0].scanId).toBe(firstId);
    expect(await result.json()).toEqual(committed);
    await expect(pending).toHaveCount(0);
    await expect(reopened.getByText(/DUPLICATE_SCAN/)).toHaveCount(0);
    await context.setOffline(true);
    await expect(reopened.getByText(messagesFor("en").offline)).toBeVisible();
    await page.getByRole("button", { name: "Revoke", exact: true }).click();
    await page.getByRole("button", { name: "Confirm revoke" }).click();
    await expect(page.getByText("Revoked", { exact: true })).toBeVisible();
    await context.setOffline(false);
    await expect(reopened.getByText(messagesFor("en").noAccess)).toBeVisible();
    await expect(reopened.locator("textarea")).toHaveCount(0);
    const after = await attendance();
    expect(after.metrics.totalCheckedIn).toBe(before.metrics.totalCheckedIn + 1);
    expect(
      after.recentAuditTrail.filter(
        (row) => row.ticketId === ticket.id && row.action === "GATE_OFFLINE_BATCH_SYNCED"
      )
    ).toHaveLength(1);
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});
