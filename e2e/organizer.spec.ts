import jsQR from "jsqr";
import QRCode from "qrcode";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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

async function demoTickets(page: Page) {
  await page.goto("/");
  await expect(page.locator(".nav-avatar-btn")).toContainText("Alice");
  const wallet: Wallet = await (await page.request.get(api + "/wallet")).json();
  return wallet.tickets.filter(t => t.status === "ACTIVE");
}

async function credential(page: Page, ticketId: string) {
  return (
    await page.request.post(api + "/tickets/" + ticketId + "/fairpass", {
      data: { bypassDelayForDemo: true }
    })
  ).json();
}

async function demoPass(page: Page) {
  const ticket = (await demoTickets(page))[0]!;
  return { ticket, pass: await credential(page, ticket.id) };
}

async function invite(
  page: Page,
  eventId: string,
  locale: LocaleKey = "en",
  email = employee,
  gate = "WEST-02"
) {
  const t = messagesFor(locale);
  await page.getByRole("button", { name: t.team, exact: true }).click();
  await page.getByLabel(t.staffEmail).fill(email);
  await page.getByRole("combobox", { name: t.event, exact: true }).selectOption(eventId);
  await page.getByLabel(t.gate, { exact: true }).fill(gate);
  await page.getByRole("button", { name: t.invite, exact: true }).click();
  await expect(
    page.locator(".work-grant").filter({ hasText: gate }).getByText(t.pending, { exact: true })
  ).toBeVisible();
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

test("hosting invoices stay separate from ticket totals and refresh after manual settlement", async ({ page }) => {
  const t = messagesFor("en");
  const plan = { code: "community", currency: "EUR", amountMinor: 3500, monthlyEvents: 6, termsDays: 7 };
  const invoice = {
    ...plan, id: crypto.randomUUID(), period: "2028-04", issuedAt: Date.UTC(2028, 3, 1),
    dueAt: Date.UTC(2028, 3, 8), status: "past_due"
  };
  const hosting = {
    period: invoice.period, next: "2028-05", plan, renewal: null, eventsUsed: 3,
    invoices: [invoice], status: "past_due"
  };
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error") errors.push(message.text());
  });
  // Only the hosting summary belongs in the download, even with card collection enabled.
  const collection = { revision: crypto.randomUUID(), enabled: true, last4: "1234", invoices: {} };
  await page.route("**/api/organizer/hosting", route => route.fulfill({ json: { hosting, collection } }));
  await signIn(page, "organizer", admin);
  await page.getByRole("button", { name: t.hosting, exact: true }).click();
  await expect(page).toHaveTitle(t.studio);
  const panel = page.locator("main.hosting");
  await expect(panel.getByRole("heading", { name: t.hostingInvoices })).toBeVisible();
  await expect(panel.getByText(t.hostingBlocked)).toBeVisible();
  await expect(panel.getByText(invoice.id)).toBeVisible();
  await expect(panel.getByText("3 / 6")).toBeVisible();
  await expect(panel.getByText(t.hostingEnds)).toBeVisible();
  const download = page.waitForEvent("download");
  await panel.getByRole("button", { name: t.exportAction }).click();
  const saved = await download;
  expect(saved.suggestedFilename()).toBe("hosting-2028-04.json");
  expect(JSON.parse(await readFile(await saved.path(), "utf8"))).toEqual(hosting);
  for (const width of [1366, 375]) {
    await page.setViewportSize({ width, height: 880 });
    await expect(panel.getByText(invoice.id)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  hosting.status = "active";
  invoice.status = "paid";
  await panel.getByRole("button", { name: t.refresh }).click();
  await expect(panel.getByText(t.hostingPaid, { exact: true })).toBeVisible();
  await expect(panel.getByText(t.hostingBlocked)).toHaveCount(0);
  await page.getByRole("button", { name: t.FINANCE, exact: true }).click();
  await expect(page.getByRole("heading", { name: t.eventTotals })).toBeVisible();
  await expect(page.getByText(invoice.id)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("guided setup previews privately, publishes a free event and invites its gate team", async ({
  page
}) => {
  const t = messagesFor("en");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await signIn(page, "organizer", admin);
  await button(t.getStarted).click();
  await expect(button(t.hosting)).toHaveCount(0);
  await expect(page).toHaveTitle(t.studio);
  await expect(page).toHaveURL(/\/organizer$/);
  await expect(page.getByRole("heading", { name: t.chooseTemplate })).toBeVisible();
  await expect(page.getByRole("radio")).toHaveCount(3);
  await button(t.openEditor).click();
  await expect(page.getByLabel(t.websiteName)).toBeFocused();
  for (const image of await page.locator(".guide-design img").all()) {
    await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  }
  await page.getByRole("radio", { name: /Performing arts/ }).check();
  await page.getByLabel(t.websiteName).fill("River Hall");
  await button(t.openEditor).click();
  const preview = page.frameLocator("iframe");
  await expect(preview.locator(".site-banner")).toHaveAttribute("src", "/templates/arts.svg");
  await expect(preview.locator("h1")).toContainText(t.artsHeading);
  await button(t.undo).click();
  await expect(preview.locator(".site-banner")).toHaveCount(0);
  await button(t.redo).click();
  await button(t.save).click();
  await expect(page.getByRole("status")).toHaveText(t.saved);
  expect((await (await page.request.get(api + "/site")).json()).published).toBeNull();
  await page.reload();
  await button(t.getStarted).click();
  await expect(button(t.hosting)).toHaveCount(0);
  await expect(page.getByLabel(t.siteName)).toHaveValue("River Hall");
  await button(t.publish).click();
  await button(t.confirmPublish).click();
  await page.getByRole("button", { name: /Continue to event/ }).click();
  const published = (await (await page.request.get(api + "/site")).json()).published;
  expect(published).toMatchObject({
    site: { title: "River Hall" },
    home: { banner: "/templates/arts.svg" },
    theme: { font: "serif" }
  });
  const form = page.locator(".work-create");
  await expect(form.locator("[name=price]")).toHaveValue("0");
  await expect(form.locator("[name=price]")).not.toBeEditable();
  await expect(form.locator("[name=allocation]")).toHaveValue("LOTTERY");
  await form.locator("[name=allocation]").selectOption("DIRECT");
  await form.getByLabel(t.eventName).fill("Community performance");
  await form.getByLabel(t.slug).fill("community-performance");
  await form.getByLabel(t.city, { exact: true }).fill("London");
  await form.getByLabel(t.venue).fill("River Hall");
  await form.getByLabel(t.start).fill("2090-09-05T12:00");
  await form.getByLabel(t.capacity).fill("40");
  await form.getByLabel(t.policy).selectOption("UK_FACE_VALUE_CAP");
  await expect(form.getByLabel(t.emailOnly)).not.toBeChecked();
  await form.getByLabel(t.emailOnly).check();
  const response = page.waitForResponse(
    (r) => r.url().endsWith(api + "/events") && r.request().method() === "POST"
  );
  await button(t.publishEvent).click();
  const { event, tiers } = await (await response).json();
  expect(tiers[0].faceValueCents).toBe(0);
  expect(event.allocation).toBe("DIRECT");
  expect(event.policyConfig.identityVerificationLevel).toBe("EMAIL_ONLY");
  await expect(page.getByRole("combobox", { name: t.event, exact: true })).toHaveValue(event.id);
  await page.reload();
  await expect(page.getByRole("combobox", { name: t.event, exact: true })).toHaveValue(event.id);
  await page.locator(".guide-links").getByRole("button", { name: t.eventStep }).click();
  await form.getByLabel(t.eventName).fill("Community performance");
  await expect(form.getByLabel(t.slug)).toHaveValue("community-performance-2");
  await form.getByLabel(t.slug).fill("community-performance");
  await expect(form.getByRole("alert")).toHaveText(t.slugTaken);
  await expect(button(t.publishEvent)).toBeDisabled();
  await button(t.suggestSlug).click();
  await expect(button(t.publishEvent)).toBeEnabled();
  await expect(form.getByLabel(t.slug)).toHaveValue("community-performance-2");
  await page.getByRole("button", { name: t.useEvent }).click();
  await expect(page.getByRole("combobox", { name: t.event, exact: true })).toHaveValue(event.id);
  await page.getByLabel(t.staffEmail).fill(employee);
  await page.getByLabel(t.gate, { exact: true }).fill("WEST-01");
  await button(t.invite).click();
  await expect(page.getByRole("heading", { name: t.inviteReady })).toBeVisible();
  await expect(page.getByLabel(t.link, { exact: true })).toHaveValue("http://127.0.0.1:3422/staff");
  await page.getByRole("button", { name: /Manage gate team/ }).click();
  await expect(page.locator(".work-grant").filter({ hasText: "WEST-01" })).toContainText(event.name);
  expect(errors).toEqual([]);
});

test("guided setup opens on an empty site and respects website language and local edits on mobile", async ({
  page
}) => {
  // Keep authentication, private drafts and publication real, with an empty event catalog.
  await page.route("**/api-proxy/api/events", (route) => route.fulfill({ json: { events: [] } }));
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "organizer", admin, "fr");
  const t = messagesFor("fr");
  await expect(page.getByRole("heading", { name: t.chooseTemplate })).toBeVisible();
  for (const locale of Object.keys(LOCALES) as LocaleKey[]) {
    await page.locator(".work-session select").selectOption(locale);
    await expect(page.getByRole("heading", { name: messagesFor(locale).chooseTemplate })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.locator(".work-session select").selectOption("fr");
  await page.getByRole("radio", { name: new RegExp(t.communityTemplate) }).check();
  await page.getByLabel(t.websiteName).fill("Local Hall");
  await page.getByRole("button", { name: t.openEditor }).click();
  await expect(page.frameLocator("iframe").locator("h1")).toContainText(messagesFor("en").communityHeading);
  await page.getByRole("button", { name: t.templates, exact: false }).first().click();
  await page.getByRole("radio", { name: new RegExp(t.musicTemplate) }).check();
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.getByRole("button", { name: t.openEditor }).click();
  await page.getByRole("button", { name: t.keepDesign }).click();
  await expect(page.frameLocator("iframe").locator(".site-banner")).toHaveAttribute(
    "src",
    "/templates/community.svg"
  );
  await expect(page.getByLabel(t.siteName)).toHaveValue("Local Hall");
});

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

test("a versioned theme preserves the draft and publishes safe extensions on mobile", async ({ page, request, browser }) => {
  const t = messagesFor("en");
  await signIn(page, "organizer", admin);
  const frame = page.frameLocator("iframe");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const upload = async (data: unknown) => {
    const chooser = page.waitForEvent("filechooser");
    await button(t.importTheme).click();
    await (await chooser).setFiles({
      name: "theme.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(data))
    });
  };
  await page.getByLabel(t.siteName).fill("Park Stand");
  const example = JSON.parse(await readFile("examples/themes/matchday.json", "utf8"));
  await upload(example);
  await expect(frame.locator(".site-title")).toHaveText("Park Stand");
  await expect(frame.locator(".app-navbar")).toHaveCSS("background-color", "rgb(18, 59, 54)");
  await expect(frame.locator(".home-extension h2")).toHaveText(["Getting to the match", "At the turnstiles"]);
  await upload({ ...example, theme: { version: 2 } });
  await expect(page.locator(".work-editor").getByRole("alert")).toHaveText(t.invalidTheme);
  await expect(frame.locator(".home-extension")).toHaveCount(2);
  await button(t.undo).click();
  await expect(frame.locator(".home-extension")).toHaveCount(0);
  await button(t.redo).click();
  await expect(frame.locator(".home-extension")).toHaveCount(2);

  // Treat markup as literal text both in the private preview and on the live site.
  const markup = '<span id="untrusted">Text</span>';
  await page.getByText(t.extensions, { exact: true }).click();
  const notice = page.getByRole("group", { name: "Getting to the match" });
  await notice.getByLabel(t.description).fill(markup);
  await notice.getByRole("button", { name: t.addLink }).click();
  await notice.getByLabel(t.label).fill("Schedule");
  example.extensions[0].body = markup;
  example.extensions[0].link = { label: "Schedule", href: "/" };
  await expect(frame.locator(".home-extension p").first()).toHaveText(markup);
  await expect(frame.locator("#untrusted")).toHaveCount(0);
  await button(t.save).click();
  await expect(page.getByRole("status")).toHaveText(t.saved);
  expect((await (await request.get(api + "/site")).json()).published).toBeNull();
  await button(t.publish).click();
  await expect(page.getByRole("dialog")).toContainText(t.extensions);
  await button(t.confirmPublish).click();
  await expect(page.getByRole("status")).toHaveText(t.published);
  const live = (await (await request.get(api + "/site")).json()).published;
  expect(live).toMatchObject({ ...example, site: { title: "Park Stand" } });

  const visitor = await browser.newPage({ baseURL: new URL(page.url()).origin });
  await visitor.route("https://fonts.**/*", route => route.fulfill({ body: "", contentType: "text/css" }));
  await visitor.setViewportSize({ width: 390, height: 844 });
  await visitor.goto("/");
  await expect(visitor.locator(".site-title")).toContainText("Park Stand");
  await expect(visitor.locator(".home-extension p").first()).toHaveText(markup);
  await expect(visitor.locator("#untrusted")).toHaveCount(0);
  await expect(visitor.getByRole("link", { name: "Schedule" })).toHaveAttribute("href", "/");
  await visitor.getByText("Where do I find my pass?").click();
  await expect(visitor.getByText(/Sign in on your phone/)).toBeVisible();
  expect(await visitor.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await button(t.rollback).click();
  await button(t.confirmRollback).click();
  await expect(page.getByRole("status")).toHaveText(t.restored);
  await visitor.reload();
  await expect(visitor.locator(".app-navbar")).toBeVisible();
  await expect(visitor.locator(".home-extension")).toHaveCount(0);
  await visitor.close();
});

test("an invited employee blocks rotating QR duplicates across reconnect, mixed sync and revocation", async ({
  page,
  browser
}) => {
  const tickets = await demoTickets(page);
  const ticket = tickets.find(t => tickets.some(other => other.eventId === t.eventId && other.id !== t.id))!;
  const second = tickets.find(t => t.eventId === ticket.eventId && t.id !== ticket.id)!;
  const [pass, rotated, otherPass, otherRotated] = await Promise.all(
    [ticket, ticket, second, second].map(t => credential(page, t.id))
  );
  expect(pass.token !== rotated.token && otherPass.token !== otherRotated.token).toBe(true);
  await signIn(page, "organizer", admin);
  await invite(page, ticket.eventId);

  const staff = await browser.newPage({
    baseURL: new URL(page.url()).origin,
    viewport: { width: 390, height: 844 }
  });
  try {
    await staff.route("https://fonts.**/*", (route) => route.fulfill({ body: "", contentType: "text/css" }));
    await signIn(staff, "staff", employee);
    await expect(staff.getByRole("button", { name: "Test scanner" })).toBeVisible();
    await staff.getByRole("button", { name: "Accept invitation" }).click();
    await staff.getByRole("button", { name: "Open scanner" }).click();
    await expect(staff.getByLabel("Gate ID")).toHaveValue("WEST-02");
    await expect(staff.getByLabel("Gate ID")).not.toBeEditable();
    await expect(staff.getByText(/Anti-Scalping Telemetry/)).toHaveCount(0);
    expect(await staff.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await expect(staff.getByText(/Gate data updated/)).toBeVisible();
    await staff.context().setOffline(true);
    const input = staff.locator("textarea");
    const verify = staff.getByRole("button", { name: /Offline Verify/ });
    const queue = staff.getByRole("button", { name: "Queue Offline" });
    for (const scan of [pass, otherPass]) {
      await input.fill(scan.token);
      await verify.click();
      await queue.click();
    }
    const resumed = staff.waitForResponse("**/gate/bundle");
    await staff.context().setOffline(false);
    expect((await resumed).status()).toBe(200);
    let commits = 0;
    staff.on("request", request => { if (request.url().endsWith("/gate/checkin")) commits++; });
    await input.fill(rotated.token);
    await staff.getByRole("button", { name: /Commit Entry/ }).click();
    await expect(staff.getByText(messagesFor("en").blocked, { exact: false })).toBeVisible();
    expect(commits).toBe(0);
    // A different lane records the first ticket while the second is still pending.
    const admitted = await page.request.post(api + "/events/" + ticket.eventId + "/gate/checkin", {
      data: { gateId: "EAST-01", token: pass.token }
    });
    expect(admitted.status()).toBe(200);
    const report = staff.waitForResponse(
      (r) => r.url().endsWith("/report") && r.request().postDataJSON()?.conflicts.length === 1
    );
    const synced = staff.waitForResponse("**/gate/sync-batch");
    await staff.getByRole("button", { name: /Sync 2 Offline/ }).click();
    expect(await (await synced).json()).toMatchObject({ syncedCount: 1, conflictCount: 1 });
    expect((await report).status()).toBe(200);
    const sync = staff.getByRole("button", { name: /Sync 1 Offline/ });
    await expect(sync).toBeVisible();
    await staff.context().setOffline(true);
    await input.fill(otherRotated.token);
    await verify.click();
    await expect(staff.getByText(messagesFor("en").blocked, { exact: false })).toBeVisible();
    await expect(queue).toBeDisabled();
    await staff.context().setOffline(false);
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

test("an organizer checks venue clock changes and creates a gate event in the selected zone and currency", async ({ page }) => {
  await signIn(page, "organizer", admin);
  await page.getByRole("button", { name: "Gate team" }).click();
  await page.getByText("Create an event", { exact: true }).click();
  const form = page.locator(".work-create");
  await form.getByLabel("Event name").fill("Test show");
  await form.getByLabel("Website slug").fill("test-show");
  await form.getByLabel("City", { exact: true }).fill("London");
  await form.getByLabel("Venue").fill("South Bank");
  await form.getByLabel("Event time zone").selectOption("Europe/London");
  const start = form.getByLabel(/Start in/);
  await start.fill("2090-03-26T01:30");
  await expect(form.getByRole("alert")).toContainText("clock skips");
  await expect(form.getByRole("button", { name: "Publish event" })).toBeDisabled();
  await start.fill("2090-10-29T01:30");
  const occurrence = form.getByLabel(/clock repeats/);
  await expect(occurrence).toHaveValue("");
  expect(await occurrence.evaluate((select: HTMLSelectElement) => select.validity.valueMissing)).toBe(true);
  await occurrence.selectOption("2090-10-29T00:30:00.000Z");
  await start.fill("2090-09-05T00:30");
  await expect(occurrence).toHaveCount(0);
  await expect(form.getByText(/Sep 5, 2090.*GMT\+1/)).toBeVisible();
  const emailVerification = form.getByLabel(/Allow entry with email verification/);
  await form.getByLabel("Policy preset").selectOption("EU_ITALY_NOMINATIVO");
  await expect(emailVerification).toHaveCount(0);
  await form.getByLabel("Policy preset").selectOption("UK_FACE_VALUE_CAP");
  await expect(emailVerification).not.toBeChecked();
  await emailVerification.check();
  await form.getByLabel("Currency").selectOption("GBP");
  await form.getByLabel("Capacity").fill("100");
  await form.getByLabel(/Face value/).fill("19.95");
  await form.getByRole("button", { name: "Publish event" }).click();
  await expect(form.getByRole("status")).toContainText("Event created");
  await page.getByRole("combobox", { name: "Event", exact: true }).selectOption({ label: "Test show" });
  const { events } = await (await page.request.get(api + "/events")).json();
  expect(events.find((e: { slug: string }) => e.slug === "test-show")).toMatchObject({
    currency: "GBP",
    timeZone: "Europe/London",
    startsAt: "2090-09-04T23:30:00.000Z",
    policyConfig: { identityVerificationLevel: "EMAIL_ONLY" },
    tiers: [{ faceValueCents: 1995 }]
  });
  await page.goto("/embed?event=test-show&locale=en");
  await expect(page.locator("time strong")).toHaveText("5");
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
      await expect(page).toHaveTitle(t.studio);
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
        await expect(staff).toHaveTitle(t.staff);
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

async function simulateReader(page: Page, dataUrl: string) {
  await page.evaluate(async (qr) => {
    const img = new Image();
    img.src = qr;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d")!;
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: async () => {
        const stream = canvas.captureStream(10);
        Object.defineProperty(window, "readerStream", { configurable: true, value: stream });
        const timer = window.setInterval(() => {
          if (stream.active) ctx.drawImage(img, 0, 0);
          else clearInterval(timer);
        }, 100);
        return stream;
      }
    });
  }, dataUrl);
}

// Keep offline reloads independent of the Studio test suite's shared auth quota.
test.describe("gate devices", () => {
  test.use({ baseURL: "http://127.0.0.1:3434" });

  test("device check reads a test QR and keyboard input without submitting a gate scan", async ({ page }) => {
    await signIn(page, "organizer", admin);
    await page.getByRole("button", { name: "Gate team" }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    const gateRequests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/gate/") || request.url().endsWith("/report"))
        gateRequests.push(request.method());
    });
    const launch = page.getByRole("button", { name: "Test scanner" });
    await launch.click();
    const check = page.getByRole("dialog", { name: "Test scanner" });
    const image = check.getByRole("img", { name: "Test QR code" });
    await expect(image).toBeVisible();
    expect(await check.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    const qr = await image.getAttribute("src");
    expect(qr).toMatch(/^data:image\/png;/);
    await expect(check.getByRole("link", { name: "Download test QR" })).toHaveAttribute("href", qr!);

    // Read the QR actually presented by the UI to emulate a USB reader.
    const pixels = await image.evaluate(async (element: HTMLImageElement) => {
      await element.decode();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 320;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(element, 0, 0, 320, 320);
      return Array.from(ctx.getImageData(0, 0, 320, 320).data);
    });
    const sample = jsQR(new Uint8ClampedArray(pixels), 320, 320)!.data;
    expect(sample).not.toMatch(/^FP1\./);
    const field = check.getByLabel("Reader input");
    await field.fill(sample.slice(0, -1));
    await field.press("Enter");
    await expect(check.getByRole("alert")).toContainText("Code did not match");
    await expect(field).toHaveValue("");
    await field.focus();
    await page.keyboard.insertText(sample);
    await field.press("Enter");
    await expect(check.getByRole("status")).toContainText("Reader input matches");
    await expect(field).toHaveValue("");

    await page.evaluate(() => Object.defineProperty(window, "BarcodeDetector", { value: undefined }));
    const start = check.getByRole("button", { name: "Start Camera" });
    const active = () =>
      page.evaluate(() => (window as Window & { readerStream?: MediaStream }).readerStream?.active);
    await simulateReader(page, await QRCode.toDataURL("FP1.not-a-real-pass"));
    await start.click();
    await expect(check.getByRole("alert")).toContainText("Code did not match");
    await expect.poll(active).toBe(false);
    await simulateReader(page, qr!);
    await start.click();
    await expect(check.getByRole("status")).toContainText("Camera read the test code correctly");
    await expect.poll(active).toBe(false);
    await check.getByRole("button", { name: "Close test" }).click();
    await launch.click();
    await expect(check.getByRole("status")).toHaveCount(0);
    await expect(field).toHaveValue("");
    // An unrecognizable frame keeps the camera running until the user closes the dialog.
    await simulateReader(page, "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=");
    await start.click();
    await expect.poll(active).toBe(true);
    await page.keyboard.press("Escape");
    await expect(check).toHaveCount(0);
    await expect.poll(active).toBe(false);
    expect(gateRequests).toEqual([]);
    expect(
      await page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith("fairfirst.gate.")))
    ).toBe(false);
  });

  test("a signed admission blocks a second offline entry when the next gate refresh fails", async ({ page, browser }) => {
    const { ticket, pass } = await demoPass(page);
    const rotated = await credential(page, ticket.id);
    await signIn(page, "organizer", admin);
    await invite(page, ticket.eventId);
    const staff = await browser.newPage({ baseURL: new URL(page.url()).origin });
    try {
      await staff.route("https://fonts.**/*", route => route.fulfill({ body: "", contentType: "text/css" }));
      await signIn(staff, "staff", employee);
      await staff.getByRole("button", { name: "Accept invitation" }).click();
      await staff.getByRole("button", { name: "Open scanner" }).click();
      await expect(staff.getByText(/Gate data updated/)).toBeVisible();

      // The check-in succeeds while the browser still reports connectivity.
      // Lose only the follow-up bundle, then disconnect the whole scanner.
      await staff.route("**/gate/bundle", route => route.abort("failed"), { times: 1 });
      const refresh = staff.waitForEvent("requestfailed", r => r.url().endsWith("/gate/bundle"));
      const commit = staff.getByRole("button", { name: /Commit Entry/ });
      await staff.locator("textarea").fill(pass.token);
      await commit.click();
      await refresh;
      await expect(staff.locator(".ops-grid-2").getByRole("status")).toContainText("WEST-02");
      await staff.context().setOffline(true);
      await staff.locator("textarea").fill(rotated.token);
      await staff.getByRole("button", { name: /Offline Verify/ }).click();
      await expect(staff.getByText(messagesFor("en").blocked, { exact: false })).toBeVisible();
      await expect(staff.getByRole("button", { name: "Queue Offline" })).toBeDisabled();

      // There is no unsent queue item. Online retries still go to the server.
      await staff.context().setOffline(false);
      const duplicate = staff.waitForResponse("**/gate/checkin");
      await commit.click();
      expect((await duplicate).status()).toBe(409);
    } finally {
      await staff.close();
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
      await expect(staff.getByRole("button", { name: "Test scanner" })).toBeVisible();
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
      await simulateReader(staff, await QRCode.toDataURL(pass.token));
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

  test("two disconnected gates reconcile one admission and a supervisor-reviewed duplicate before retirement", async ({
    page,
    browser
  }) => {
    const { ticket, pass } = await demoPass(page);
    await signIn(page, "organizer", admin);
    const lanes = [
      { email: employee, gate: "WEST-02" },
      { email: "east@example.invalid", gate: "EAST-01" }
    ];
    for (const lane of lanes) await invite(page, ticket.eventId, "en", lane.email, lane.gate);
    const attendance = async (): Promise<TelemetryResponse> =>
      (await page.request.get(api + "/events/" + ticket.eventId + "/telemetry")).json();
    const before = await attendance();
    const devices = await Promise.all(
      lanes.map(() =>
        browser.newPage({ baseURL: new URL(page.url()).origin, viewport: { width: 390, height: 844 } })
      )
    );
    const sync = (staff: Page) => staff.getByRole("button", { name: /Sync 1 Offline/ });
    try {
      await Promise.all(
        devices.map(async (staff, index) => {
          await staff.route("https://fonts.**/*", (r) => r.fulfill({ body: "", contentType: "text/css" }));
          await signIn(staff, "staff", lanes[index]!.email);
          await staff.getByRole("button", { name: "Accept invitation" }).click();
          await staff.getByRole("button", { name: "Open scanner" }).click();
          await expect(staff.getByLabel("Gate ID")).toHaveValue(lanes[index]!.gate);
          await expect(staff.getByText(/Gate data updated/)).toBeVisible();
          await staff.context().setOffline(true);
          await expect(staff.getByText(messagesFor("en").offline)).toBeVisible();
          await staff.locator("textarea").fill(pass.token);
          await staff.getByRole("button", { name: /Offline Verify/ }).click();
          await staff.getByRole("button", { name: "Queue Offline" }).click();
          await expect(sync(staff)).toBeDisabled();
          await expect(staff.getByRole("button", { name: "Retire this scanner" })).toBeDisabled();
        })
      );
      expect((await attendance()).metrics.totalCheckedIn).toBe(before.metrics.totalCheckedIn);

      const summaries = await Promise.all(
        devices.map(async (staff) => {
          await staff.context().setOffline(false);
          const result = staff.waitForResponse("**/gate/sync-batch");
          await sync(staff).click();
          return (await result).json();
        })
      );
      expect(summaries.map((s) => s.results[0].status).sort()).toEqual(["CONFLICT_DUPLICATE", "SYNCED"]);
      const conflict = summaries.findIndex((s) => s.conflictCount === 1);
      const pending = devices[conflict]!;
      await expect(sync(devices[1 - conflict]!)).toHaveCount(0);
      await expect(pending.getByText(/DUPLICATE_SCAN/)).toBeVisible();
      await expect(pending.getByRole("button", { name: "Retire this scanner" })).toBeDisabled();
      await expect(async () => {
        await page.getByRole("button", { name: "Refresh" }).click();
        const row = page.locator(".work-report").filter({ hasText: lanes[conflict]!.gate });
        await expect(row.getByText(/DUPLICATE_SCAN/)).toBeVisible({ timeout: 500 });
      }).toPass({ timeout: 5000 });
      await page.getByText("Review conflicts").click();
      await page.getByRole("button", { name: "Acknowledge rejected scans" }).click();
      await expect(page.getByText(/Review recorded/)).toBeVisible();
      await pending.evaluate(() => window.dispatchEvent(new Event("online")));
      await expect(sync(pending)).toHaveCount(0);
      for (const device of devices) {
        const retire = device.getByRole("button", { name: "Retire this scanner" });
        await expect(retire).toBeEnabled();
        if (device !== pending) {
          await device.route(
            "**/retire",
            (route) =>
              route.fulfill({
                status: 409,
                json: { error: "Sync and report an empty queue first." }
              }),
            { times: 1 }
          );
          device.once("dialog", (dialog) => dialog.accept());
          await retire.click();
          await expect(device.getByText(messagesFor("en").retirePending)).toBeVisible();
          await expect(device.locator("textarea")).toBeVisible();
          await expect(retire).toBeEnabled();
        } else {
          // A lost response must not re-enable entry. Retrying acknowledges the
          // original retirement even if that device closed the assignment.
          await device.route(
            "**/retire",
            async (route) => {
              const response = await route.fetch();
              expect(response.status()).toBe(200);
              await route.abort("failed");
            },
            { times: 1 }
          );
          device.once("dialog", (dialog) => dialog.accept());
          await retire.click();
          await expect(retire).toBeEnabled();
          await expect(device.locator("textarea")).toHaveCount(0);
        }
        device.once("dialog", (dialog) => dialog.accept());
        await retire.click();
        await expect(device.getByText("Scanner retired")).toBeVisible();
        await expect(device.locator("textarea")).toHaveCount(0);
        await device.reload();
        await expect(device.getByRole("button", { name: "Test scanner" })).toBeVisible();
        await expect(device.getByRole("button", { name: "Open scanner" })).toHaveCount(0);
      }
      await page.getByRole("button", { name: "Refresh" }).click();
      await expect(page.locator(".work-report").filter({ hasText: "Scanner retired" })).toHaveCount(2);
      const after = await attendance();
      expect(after.metrics.totalCheckedIn).toBe(before.metrics.totalCheckedIn + 1);
      const audit = after.recentAuditTrail.filter((row) => row.ticketId === ticket.id);
      expect(audit.filter((row) => row.action === "GATE_OFFLINE_BATCH_SYNCED")).toHaveLength(1);
      expect(audit.filter((row) => row.action === "OFFLINE_GATE_CROSS_CONFLICT")).toHaveLength(1);
    } finally {
      await Promise.all(devices.map((staff) => staff.close()));
    }
  });
});
