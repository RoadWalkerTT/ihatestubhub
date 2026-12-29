import { expect } from "@playwright/test";
import { test } from "./staff-fixture.js";

test.use({ trace: "off", video: "off", screenshot: "off" });

test("email sign-in, staff invite, gate revocation and fan account isolation", async ({ page: admin, site }) => {
  const { api, eventIds, signIn, invitations, registerFan, signOut } = site;
  const staff = await site.mobile();
  const [other, assigned] = eventIds;
  if (!other || !assigned) throw new Error("Missing test events.");
  const operator = "crew@example.invalid";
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
  await signOut(staff);
  await signOut(admin);

  // Reuse each browser without clearing its cookies or local storage.
  for (const page of [staff, admin]) {
    const email = page === staff ? "mobile-fan@example.invalid" : "desktop-fan@example.invalid";
    await registerFan(page, email, page === staff ? "+12025550101" : "+12025550102");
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
});
