import { fork } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";

type InboxMessage =
  | { type: "code"; to: string; code: string }
  | { type: "invitation"; to: string; eventName: string; gateId: string };

// Keep one-time codes and session cookies out of diagnostics.
test.use({ trace: "off", video: "off", screenshot: "off" });

test("email sign-in, staff invite, gate revocation and fan account isolation", async ({ page: admin, browser }, info) => {
  const staff = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const server = fork(join(process.cwd(), "e2e/staff-server.mjs"), [], {
    env: { NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1" },
    stdio: ["ignore", "ignore", "ignore", "ipc"]
  });
  try {
    const [ready] = await Promise.race([
      once(server, "message"),
      once(server, "exit").then(() => { throw new Error("Private staff fixture failed to start."); })
    ]);
    const { origin, eventIds } = ready as { origin: string; eventIds: [string, string] };
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error("Expected an isolated local server.");
    const [other, assigned] = eventIds;
    const api = origin + "/api-proxy/api";
    const operator = "crew@example.invalid";
    const codes = new Map<string, string>();
    const invitations: Extract<InboxMessage, { type: "invitation" }>[] = [];
    server.on("message", (message: InboxMessage) => {
      if (message.type === "code") codes.set(message.to, message.code);
      else invitations.push(message);
    });

    let warnings = 0;
    for (const page of [admin, staff]) {
      page.on("console", message => {
        if (["error", "warning"].includes(message.type())) warnings++;
      });
      await page.route("**/*", route => {
        if (new URL(route.request().url()).origin === origin) return route.continue();
        return route.fulfill({ body: "", contentType: "text/css" });
      });
    }

    async function signIn(page: Page, email: string) {
      await page.goto(origin);
      await expect(page).toHaveURL(origin + "/");
      await expect(page).toHaveTitle(/FairFirst Tickets/);
      await expect(page.locator(".live-dot-badge")).toHaveText("LIVE API");
      await page.locator(".nav-avatar-btn").click();
      const send = page.getByRole("button", { name: "Send code", exact: true });
      await expect(send).toBeVisible();
      await expect(send).toBeDisabled();
      await page.screenshot({
        path: info.outputPath(page === staff ? "mobile-login.png" : "desktop-login.png"),
        animations: "disabled"
      });
      await page.getByRole("textbox", { name: "Email address" }).fill(email);
      await verifyCode(page, email, send);
    }

    async function verifyCode(page: Page, email: string, send: Locator) {
      const requested = page.waitForResponse("**/auth/otp/request");
      await send.click();
      const response = await requested;
      expect(response.status()).toBe(201);
      expect("devPreviewCode" in await response.json()).toBe(false);
      const field = page.getByLabel("6-digit code");
      await expect(field).toBeVisible();
      expect((await page.request.get(api + "/staff/me")).status()).toBe(401);
      await expect(page.getByRole("button", { name: /Resend code/ })).toBeDisabled();
      await expect.poll(() => codes.has(email)).toBe(true);
      await field.fill("12345");
      await expect(page.getByRole("button", { name: "Verify code" })).toBeDisabled();
      const code = codes.get(email)!;
      codes.delete(email);
      expect(/^\d{6}$/.test(code)).toBe(true);
      await field.fill(code).catch(() => { throw new Error("Unable to fill the code field."); });
      const verified = page.waitForResponse("**/auth/otp/verify");
      await page.getByRole("button", { name: "Verify code" }).click();
      const login = await verified;
      expect(login.ok()).toBe(true);
      expect("sessionToken" in await login.json()).toBe(false);
      await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
      await expect(field).toHaveCount(0);
    }

    await signIn(admin, "organizer@example.invalid");
    await admin.getByRole("combobox", { name: "Staff event" }).selectOption(assigned);
    await admin.getByLabel("Staff email").fill(operator);
    await admin.getByLabel("Assigned gate").fill("NORTH-02");
    await admin.getByRole("button", { name: "Send invitation" }).click();
    await expect(admin.getByRole("button", { name: "Revoke", exact: true })).toBeVisible();
    await expect.poll(() => invitations.length).toBe(1);
    expect(invitations[0]?.to === operator).toBe(true);
    expect(invitations[0]?.eventName).toBe("Assigned match");
    expect(invitations[0]?.gateId).toBe("NORTH-02");

    // This address had no account until the organizer invited it.
    await signIn(staff, operator);
    const bundle = api + "/events/" + assigned + "/gate/bundle";
    expect((await staff.request.get(bundle)).status()).toBe(403);
    await staff.getByRole("button", { name: "Accept invitation" }).click();
    await expect(staff.getByText("Active", { exact: true })).toBeVisible();
    await staff.locator(".mobile-bottom-nav").getByText("Home").click();
    await staff.getByRole("button", { name: /Venue Scanner/ }).click();
    await expect(staff.getByText("Ed25519 public key")).toBeVisible();
    await expect(staff.locator(".field-select option")).toHaveCount(1);
    expect(await staff.locator(".field-select").inputValue() === assigned).toBe(true);
    const gate = staff.getByLabel("Gate ID");
    await expect(gate).toHaveValue("NORTH-02");
    await expect(gate).not.toBeEditable();
    const wrongGate = await staff.request.post(api + "/events/" + assigned + "/gate/checkin", {
      data: { gateId: "SOUTH-02", token: "not-a-fairpass" }
    });
    expect(wrongGate.status()).toBe(403);
    expect((await staff.request.get(api + "/events/" + other + "/gate/bundle")).status()).toBe(403);
    expect((await staff.request.get(api + "/events/" + assigned + "/telemetry")).status()).toBe(403);

    for (const page of [admin, staff]) {
      await expect(page.locator("nextjs-portal [data-nextjs-dialog-overlay]")).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }

    // Hold one valid response until after the next refresh observes revocation.
    await staff.bringToFront();
    await staff.evaluate(() => {
      const original = window.fetch;
      window.fetch = async (...args) => {
        const response = await original(...args);
        if (response.url.endsWith("/api/staff/me")) {
          window.fetch = original;
          document.body.dataset.waiting = "yes";
          await new Promise<void>(resolve => window.addEventListener("release-grant", () => resolve(), { once: true }));
        }
        return response;
      };
      window.dispatchEvent(new Event("focus"));
    });
    await expect(staff.locator("body")).toHaveAttribute("data-waiting", "yes");
    await admin.getByRole("button", { name: "Revoke", exact: true }).click();
    await admin.getByRole("button", { name: "Confirm revocation" }).click();
    await expect.poll(async () => (await staff.request.get(bundle)).status()).toBe(403);
    await staff.bringToFront();
    await staff.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(gate).toHaveCount(0);
    await staff.evaluate(() => window.dispatchEvent(new Event("release-grant")));
    await expect(staff.getByText("Ed25519 public key")).toHaveCount(0);
    await expect(staff.getByRole("button", { name: "Start Camera" })).toHaveCount(0);
    await staff.locator(".nav-avatar-btn").click();
    await expect(staff.getByText("Active", { exact: true })).toHaveCount(0);
    async function signOut(page: Page) {
      await page.getByRole("button", { name: "Sign out" }).click();
      await expect(page.getByRole("button", { name: "Send code", exact: true })).toBeVisible();
      expect((await page.request.get(api + "/staff/me")).status()).toBe(401);
    }
    await signOut(staff);
    await signOut(admin);

    // Reuse each browser without clearing its cookies or local storage.
    for (const page of [staff, admin]) {
      const email = page === staff ? "mobile-fan@example.invalid" : "desktop-fan@example.invalid";
      await page.getByRole("button", { name: /Register New Fan/ }).click();
      const dialog = page.getByRole("dialog", { name: "Create Verified Fan Account" });
      await dialog.getByLabel(/Full name/).fill("Test Supporter");
      await dialog.getByLabel("Email address").fill(email);
      await dialog.getByLabel(/Mobile number/).fill(page === staff ? "+12025550101" : "+12025550102");
      const registered = page.waitForResponse(response =>
        response.url() === api + "/identities" && response.request().method() === "POST");
      await verifyCode(page, email, dialog.getByRole("button", { name: "Send code" }));
      expect((await registered).status()).toBe(201);
      await expect(page.locator(".profile-hero-cap").getByText("Fan", { exact: true })).toBeVisible();
      await expect(page.getByRole("combobox", { name: "Staff event" })).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "My gate assignments" })).toHaveCount(0);
      const rights = await page.request.get(api + "/staff/me");
      expect(rights.ok()).toBe(true);
      expect((await rights.json()).assignments.length).toBe(0);
      expect((await page.request.get(api + "/events/" + assigned + "/staff")).status()).toBe(403);
      expect((await page.request.get(bundle)).status()).toBe(403);
      await page.locator(".brand-lockup").click();
      await page.getByRole("button", { name: /Venue Scanner/ }).click();
      await expect(page.getByText(/Switch to gate staff or organizer/)).toBeVisible();
      await expect(page.getByLabel("Gate ID")).toHaveCount(0);
      await page.locator(".nav-avatar-btn").click();
      await signOut(page);
    }
    expect((await admin.pageErrors()).length + (await staff.pageErrors()).length).toBe(0);
    expect(warnings).toBe(0);
  } finally {
    if (server.connected) server.disconnect();
    await staff.close();
  }
});
