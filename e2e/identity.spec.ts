import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

test.use({ baseURL: "http://127.0.0.1:3428" });

test("a customer checks a hosted result from Account and retries after an unsuccessful ID check", async ({
  page
}, testInfo) => {
  const issues: string[] = [];
  page.on("pageerror", (err) => issues.push(err.message));
  page.on("console", (msg) => {
    if (["error", "warning"].includes(msg.type())) issues.push(msg.text());
  });
  await page.route("https://fonts.googleapis.com/**", (route) =>
    route.fulfill({ contentType: "text/css", body: "" })
  );
  const email = "pilot@example.invalid";
  const request = await page.request.post("/api-proxy/api/auth/fan/request", { data: { email } });
  const { challengeId, devPreviewCode } = await request.json();
  const login = await page.request.post("/api-proxy/api/auth/otp/verify", {
    data: { challengeId, code: devPreviewCode }
  });
  expect(login.ok()).toBe(true);
  const { identity } = await login.json();
  await page.route("**/api-proxy/health", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), hostedVerification: true } });
  });
  let check: { checkId: string; method: string; status: string } | null = null;
  let methods = ["sms", "kyc"];
  await page.route("**/api-proxy/api/auth/verification/cancel", async (route) => {
    expect(route.request().postDataJSON()).toEqual({ checkId: check?.checkId });
    check = null;
    await route.fulfill({ json: { received: true } });
  });
  await page.route("**/api-proxy/api/auth/verification", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({ json: { identity, methods, check } });
      return;
    }
    const body = route.request().postDataJSON();
    expect(Object.keys(body)).toEqual(["method"]);
    check = { checkId: randomUUID(), method: body.method, status: "pending" };
    await route.fulfill({
      status: 201,
      json: {
        checkId: check.checkId,
        url: "https://verify.example.invalid/start",
        expiresAt: new Date(Date.now() + 900000)
      }
    });
  });
  await page
    .context()
    .route("https://verify.example.invalid/start", (route) => route.fulfill({ body: "Local provider" }));
  await page.goto("/");
  await expect(page).toHaveURL("http://127.0.0.1:3428/");
  await expect(page).toHaveTitle(/FairFirst/);
  await page.locator(".nav-avatar-btn").click();
  const panel = page.getByRole("region", { name: "Identity Verification" });
  const mobile = panel.getByRole("button", { name: "Verify mobile number" });
  await expect(mobile).toBeVisible();
  await expect(page.locator("nextjs-portal")).toHaveCount(0);
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("account.png") });
  await mobile.click();
  const link = panel.getByRole("link", { name: "Open provider in a new tab" });
  await expect(link).toHaveAttribute("rel", /noreferrer/);
  const opened = page.waitForEvent("popup");
  await link.click();
  const provider = await opened;
  await expect(provider.getByText("Local provider")).toBeVisible();
  await provider.close();
  const refresh = panel.getByRole("button", { name: "Check status" });
  await refresh.click();
  await expect(link).toBeVisible();
  await expect(page.getByText("Mobile verified")).toHaveCount(0);
  check = null;
  identity.verificationLevel = "SMS_CARRIER_VERIFIED";
  identity.verificationExpiresAt = new Date(Date.now() + 86400000).toISOString();
  methods = ["kyc"];
  await refresh.click();
  await expect(panel.getByText("Mobile verified")).toBeVisible();
  await expect(mobile).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  const kyc = panel.getByRole("button", { name: "Verify government ID" });
  await kyc.click();
  await expect(link).toBeVisible();
  await panel.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath("pending.png") });
  await panel.getByRole("button", { name: "Start over" }).click();
  await expect(kyc).toBeEnabled();
  await kyc.click();
  await expect(link).toBeVisible();
  check = { checkId: randomUUID(), method: "kyc", status: "failed" };
  await refresh.click();
  await expect(panel.getByText(/unsuccessful/)).toBeVisible();
  await expect(kyc).toBeEnabled();
  await kyc.click();
  await expect(link).toBeVisible();
  check = null;
  identity.verificationLevel = "GOV_ID_KYC";
  methods = [];
  await refresh.click();
  await expect(panel.getByText("ID verified")).toBeVisible();
  await expect(kyc).toHaveCount(0);
  await expect(panel.getByRole("link")).toHaveCount(0);
  await expect(page.locator("nextjs-portal")).toHaveCount(0);
  // A stricter event should offer only ID verification and let the buyer
  // finish the current selection after confirmation.
  await page.route("**/api-proxy/api/events", (route) =>
    route.fulfill({
      json: {
        events: [
          {
            id: "show",
            name: "Test show",
            city: "New York",
            slug: "show",
            venueName: "Hall",
            currency: "USD",
            lotteryStatus: "OPEN",
            startsAt: new Date(Date.now() + 86400000),
            policyConfig: {
              jurisdictionCode: "US-NY", maxTicketsPerIdentity: 2, identityVerificationLevel: "GOV_ID_KYC"
            },
            tiers: [{ id: "tier", name: "Seats", totalCapacity: 20, allocatedCount: 0, faceValueCents: 0 }]
          }
        ]
      }
    })
  );
  identity.verificationLevel = "EMAIL_ONLY";
  methods = ["sms", "kyc"];
  await page.goto("/?event=show");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  const submit = page.getByRole("button", { name: "Confirm Fair-Value Entry" });
  await expect(submit).toBeDisabled();
  await expect(kyc).toBeEnabled();
  await expect(mobile).not.toBeVisible();
  await kyc.click();
  await expect(link).toBeVisible();
  check = null;
  methods = [];
  identity.verificationLevel = "GOV_ID_KYC";
  await refresh.click();
  await expect(submit).toBeEnabled();
  await expect(panel).not.toBeVisible();
  expect(issues).toEqual([]);
});
