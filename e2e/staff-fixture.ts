import { fork } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { expect, test as base, type Locator, type Page } from "@playwright/test";

type InboxMessage =
  | { type: "code"; to: string; code: string }
  | { type: "invitation"; to: string; eventName: string; gateId: string };

type StaffSite = {
  api: string;
  origin: string;
  eventIds: string[];
  invitations: Extract<InboxMessage, { type: "invitation" }>[];
  mobile(): Promise<Page>;
  approvePayment(): Promise<void>;
  openGuest(page: Page): Promise<void>;
  signIn(page: Page, email: string, alreadyOpen?: boolean): Promise<void>;
  registerFan(page: Page, email: string, phone: string): Promise<void>;
  signOut(page: Page): Promise<void>;
};

// Each test has a loopback server, a fresh in-memory database and a private inbox.
// Don't let traces or failure screenshots capture codes, tickets or cookies.
export const test = base.extend<{ empty: boolean; hosted: boolean; site: StaffSite }>({
  empty: [false, { option: true }],
  hosted: [false, { option: true }],
  site: async ({ empty, hosted, browser, page: admin }, use, info) => {
    const pages: Page[] = [];
    const flags = empty ? ["--empty"] : [];
    if (hosted) flags.push("--hosted");
    const server = fork(join(process.cwd(), "e2e/staff-server.mjs"), flags, {
      env: { NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1" },
      stdio: ["ignore", "ignore", "ignore", "ipc"]
    });
    try {
      const [ready] = await Promise.race([
        once(server, "message"),
        once(server, "exit").then(() => { throw new Error("Private staff fixture failed to start."); })
      ]);
      const { origin, eventIds } = ready as { origin: string; eventIds: string[] };
      if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error("Expected an isolated local server.");
      const api = origin + "/api-proxy/api";
      const codes = new Map<string, string>();
      const invitations: Extract<InboxMessage, { type: "invitation" }>[] = [];
      let paymentApproved: boolean | undefined;
      server.on("message", (message: InboxMessage | { type: "approval"; ok: boolean }) => {
        if (message.type === "approval") {
          paymentApproved = message.ok;
          return;
        }
        if (message.type === "code") codes.set(message.to, message.code);
        else invitations.push(message);
      });

      async function approvePayment() {
        if (!hosted) throw new Error("No hosted checkout fixture.");
        paymentApproved = undefined;
        server.send({ type: "approve" });
        await expect.poll(() => paymentApproved).toBe(true);
      }

      let warnings = 0;
      async function observe(page: Page) {
        pages.push(page);
        let duplicates = 0;
        page.on("response", response => {
          if (response.url().endsWith("/gate/checkin") && response.status() === 409) duplicates++;
        });
        page.on("console", message => {
          // Chromium reports the intentional repeat-entry refusal as a failed resource.
          if (duplicates && message.type() === "error" &&
              message.text() === "Failed to load resource: the server responded with a status of 409 (Conflict)") {
            duplicates--;
          } else if (["error", "warning"].includes(message.type())) warnings++;
        });
        await page.route("**/*", route => {
          if (new URL(route.request().url()).origin === origin) return route.continue();
          return route.fulfill({ body: "", contentType: "text/css" });
        });
      }

      await observe(admin);

      async function mobile() {
        const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
        await observe(page);
        return page;
      }

      async function openGuest(page: Page) {
        await page.goto(origin);
        await expect(page).toHaveURL(origin + "/");
        await expect(page).toHaveTitle(/FairFirst Tickets/);
        await expect(page.locator(".live-dot-badge")).toHaveText("LIVE API");
      }

      async function signIn(page: Page, email: string, alreadyOpen = false) {
        if (!alreadyOpen) await openGuest(page);
        await page.locator(".nav-avatar-btn").click();
        const send = page.getByRole("button", { name: "Send code", exact: true });
        await expect(send).toBeVisible();
        await expect(send).toBeDisabled();
        if (!empty) await page.screenshot({
          path: info.outputPath(page === admin ? "desktop-login.png" : "mobile-login.png"),
          animations: "disabled"
        });
        await page.getByRole("textbox", { name: "Email address" }).fill(email);
        await verifyCode(page, email, send);
        await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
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
        const result = await login.json();
        expect("sessionToken" in result).toBe(false);
        await expect(field).toHaveCount(0);
        return result.identity.role;
      }

      async function signOut(page: Page) {
        await page.getByRole("button", { name: "Sign out" }).click();
        await expect(page.getByRole("button", { name: "Send code", exact: true })).toBeVisible();
        expect((await page.request.get(api + "/staff/me")).status()).toBe(401);
      }

      async function registerFan(page: Page, email: string, phone: string) {
        await page.getByRole("button", { name: /Register New Fan/ }).click();
        const dialog = page.getByRole("dialog", { name: "Create Verified Fan Account" });
        await dialog.getByLabel(/Full name/).fill("Test Supporter");
        await dialog.getByLabel("Email address").fill(email);
        await dialog.getByLabel(/Mobile number/).fill(phone);
        const registered = page.waitForResponse(response =>
          response.url() === api + "/identities" && response.request().method() === "POST");
        const role = await verifyCode(page, email, dialog.getByRole("button", { name: "Send code" }));
        expect((await registered).status()).toBe(201);
        expect(role).toBe("FAN");
      }

      await use({ api, origin, eventIds, invitations, mobile, openGuest, signIn, registerFan, signOut, approvePayment });
      for (const page of pages) {
        expect((await page.pageErrors()).length).toBe(0);
        await expect(page.locator("nextjs-portal [data-nextjs-dialog-overlay]")).toHaveCount(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      }
      expect(warnings).toBe(0);
    } finally {
      if (server.connected) server.disconnect();
      await Promise.all(pages.filter(page => page !== admin).map(page => page.close()));
    }
  }
});
