import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";

test.use({ baseURL: "http://127.0.0.1:3428" });

test("private proxy limits ticket data to the wallet and erasure ends the session", async ({ page }) => {
  const email = randomUUID() + "@example.invalid";
  const wallet = () => page.request.get("/api-proxy/api/wallet");
  const checkLists = async () => {
    for (const path of ["tickets?ownerIdentityId=other", "events/test/lottery", "events/test/transfers"]) {
      const response = await page.request.get("/api-proxy/api/" + path);
      expect(response.status()).toBe(404);
      expect(response.headers()["cache-control"]).toBe("no-store");
    }
  };
  await checkLists();
  expect((await wallet()).status()).toBe(401);
  const challenge = await page.request.post("/api-proxy/api/auth/fan/request", { data: { email } });
  const { challengeId, devPreviewCode } = await challenge.json();
  const login = await page.request.post("/api-proxy/api/auth/otp/verify", {
    data: { challengeId, code: devPreviewCode }
  });
  expect(login.ok()).toBe(true);
  await checkLists();
  await page.goto("/");
  await page.locator(".nav-avatar-btn").click();
  const erase = page.getByRole("button", { name: /Erase My Personal Data/ });
  await expect(page.getByText(email, { exact: true })).toBeVisible();
  page.once("dialog", (dialog) => dialog.dismiss());
  await erase.click();
  expect((await wallet()).status()).toBe(200);
  let warning = "";
  page.once("dialog", (dialog) => {
    warning = dialog.message();
    return dialog.accept();
  });
  await erase.click();
  expect(warning).toContain("incoming ticket invitations");
  await expect(page.getByRole("button", { name: "Request code" })).toBeVisible();
  expect((await wallet()).status()).toBe(401);
  await page.reload();
  await page.locator(".nav-avatar-btn").click();
  await expect(page.getByRole("button", { name: "Request code" })).toBeVisible();
  await expect(page.getByText(email, { exact: true })).toHaveCount(0);
});

test("private site signs up and restores a customer without an OTP preview", async ({ page }) => {
  const email = randomUUID() + "@example.invalid";
  let code = "";
  await page.route("**/api-proxy/api/auth/fan/request", async (route) => {
    const response = await route.fetch();
    const { devPreviewCode, ...challenge } = await response.json();
    code = devPreviewCode;
    await route.fulfill({ response, json: challenge });
  });
  await page.goto("/");
  await page.locator(".nav-avatar-btn").click();
  await page.locator('input[type="email"]').fill(email);
  await page.getByRole("button", { name: "Request code" }).click();
  const field = page.getByLabel("Sign-in code");
  await expect(field).toBeVisible();
  expect(code).toMatch(/^\d{6}$/);
  await expect(page.getByText(code)).toHaveCount(0);
  await field.fill("000000");
  const submit = page.getByRole("button", { name: "Sign in", exact: true });
  await submit.click();
  await expect(page.locator("form").getByRole("alert")).toContainText("invalid");
  await field.fill(code);
  await submit.click();
  await expect(page.getByText(email, { exact: true })).toBeVisible();
  await page.reload();
  await page.locator(".nav-avatar-btn").click();
  await expect(page.getByText(email, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Request code" })).toBeVisible();
  const session = await page.request.get("/api-proxy/api/auth/session");
  expect((await session.json()).identity).toBeNull();
});

test("checkout returns require a server confirmation before displaying success", async ({ page }) => {
  const id = randomUUID();
  const email = randomUUID() + "@example.invalid";
  const request = await page.request.post("/api-proxy/api/auth/fan/request", { data: { email } });
  const { challengeId, devPreviewCode } = await request.json();
  const login = await page.request.post("/api-proxy/api/auth/otp/verify", {
    data: { challengeId, code: devPreviewCode }
  });
  expect(login.ok()).toBe(true);
  let checkoutUrl: string | undefined = "https://checkout.example.invalid/" + id;
  let status = "PENDING";
  await page.route("**/api-proxy/api/checkout/" + id + "/status", (route) =>
    route.fulfill({ json: { checkoutId: id, status, checkoutUrl } })
  );
  await page.goto("/?checkout=" + id + "&cancelled=1");
  await expect(page.getByRole("status").filter({ hasText: "Checkout was not completed" })).toBeVisible();
  await expect(page).toHaveURL("http://127.0.0.1:3428/");
  checkoutUrl = undefined;
  await page.goto("/?checkout=" + id + "&paid=true");
  await expect(page.getByRole("status").filter({ hasText: "Payment is pending" })).toBeVisible();
  status = "FAILED";
  await page.goto("/?checkout=" + id);
  await expect(page.getByRole("status").filter({ hasText: "Checkout was not completed" })).toBeVisible();
  status = "PAID";
  await page.goto("/?checkout=" + id + "&cancelled=1");
  await expect(
    page.getByRole("status").filter({ hasText: /ticket.*(?:ready|wallet|issued|confirmed)/i })
  ).toBeVisible();
  await expect(page).toHaveURL("http://127.0.0.1:3428/");
});
