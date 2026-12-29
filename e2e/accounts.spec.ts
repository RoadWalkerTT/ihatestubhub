import { expect, test, type Page } from "@playwright/test";

const api = "/api-proxy/api";
const demoEmail = "returning-fan@fans.example";

test.beforeEach(async ({ page }) => {
  const health = await (await page.request.get("/api-proxy/health")).json();
  expect(health).toMatchObject({ demoSandboxMode: true, dbDriver: "pglite", paymentProvider: "mock-psp" });
  await page.route("https://fonts.**/*", route => route.fulfill({ body: "", contentType: "text/css" }));
  await page.goto("/");
  await expect(page).toHaveTitle(/FairFirst Tickets/);
  await expect(page.locator(".nav-avatar-btn")).toContainText("Alice");
  await page.locator(".nav-avatar-btn").click();
});

test.afterEach(async ({ page }) => {
  await expect(page.locator("nextjs-portal [data-nextjs-dialog-overlay]")).toHaveCount(0);
  expect(await page.pageErrors()).toHaveLength(0);
});

async function register(page: Page) {
  await page.getByRole("button", { name: /Register New Fan/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByPlaceholder(/Full name/).fill("Returning Fan");
  await dialog.getByPlaceholder("Email address").fill(demoEmail);
  await dialog.getByPlaceholder(/Mobile number/).fill("+12025550142");
  await dialog.getByRole("button", { name: "Verify & Sign In" }).click();
}

test("rejected erasure and failed switch preserve the verified account, offline sign-out can retry", async ({ page }) => {
  const profile = page.locator(".profile-hero-cap");
  const signOut = page.getByRole("button", { name: "Sign out" });
  const blocked = page.waitForResponse("**/privacy/gdpr-erase");
  await page.getByRole("button", { name: /Erase My Personal Data/ }).click();
  expect((await blocked).status()).toBe(400);
  await expect(page.getByRole("status")).toContainText("Erasure deferred");
  await expect(profile).toContainText("Alice");
  await expect(signOut).toBeEnabled();

  // A missing preview code fails before the server has switched sessions.
  await page.route("**/auth/otp/request", route => route.fulfill({ json: {} }), { times: 1 });
  const recheck = page.waitForRequest("**/auth/session");
  await page.getByRole("button", { name: /Bob Lin/ }).click();
  expect(Boolean((await recheck).headers()["x-expected-identity-id"])).toBe(true);
  await expect(profile).toContainText("Alice");
  await page.reload();
  await expect(page.locator(".nav-avatar-btn")).toContainText("Alice");
  await page.locator(".nav-avatar-btn").click();

  for (const path of ["logout", "session"]) {
    await page.route("**/auth/" + path, route => route.abort("internetdisconnected"), { times: 1 });
  }
  await signOut.click();
  await expect(profile).toContainText("Session unconfirmed");
  await expect(page.locator(".nav-links")).not.toContainText(/Tickets \(\d+\)/);
  await expect(signOut).toBeEnabled();
  const retry = page.waitForResponse("**/auth/logout");
  await signOut.click();
  expect((await retry).ok()).toBe(true);
  await expect(profile).toContainText("Guest");
  expect((await page.request.get(api + "/wallet")).status()).toBe(401);
});

test("a registered fan can sign back into the demo without appearing in its directory", async ({ page }) => {
  const profile = page.locator(".profile-hero-cap");
  await register(page);
  await expect(profile).toContainText("Returning Fan");
  const duplicate = page.waitForResponse(response =>
    response.url().endsWith("/api/identities") && response.request().method() === "POST"
  );
  await register(page);
  expect((await duplicate).status()).toBe(400);
  await expect(profile).toContainText("Returning Fan");
  await page.getByRole("button", { name: "Sign out" }).click();
  const signIn = page.getByRole("button", { name: "Sign in to demo" });
  await expect(signIn).toBeVisible();
  await expect(page.getByText("Returning Fan")).toHaveCount(0);
  const { identities } = await (await page.request.get(api + "/identities")).json();
  expect(identities.some((identity: { email: string }) => identity.email === demoEmail)).toBe(false);
  await page.getByRole("textbox", { name: "Email address" }).fill(demoEmail);
  await signIn.click();
  await expect(profile).toContainText("Returning Fan");
  await expect(page.getByRole("button", { name: "Sign out" })).toBeEnabled();
});
