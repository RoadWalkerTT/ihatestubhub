import { test, expect } from "@playwright/test";
import { venueConsole } from "../scripts/venue-console.mjs";

test("the operator display keeps tickets private and waits for verified scanner retirement", async ({ browser }) => {
  let done = false, paired = false, ready = false, generated = 0, directAdmitted = false;
  let pairingRequests = 0;
  const panel = await venueConsole({
    fixture: { pass: () => "synthetic-pass-" + ++generated },
    gateway: {
      pairingUrl: () => "https://venue.example.invalid/pair#test-" + ++pairingRequests,
      state: async () => ({
        ready, paired,
        events: ["Direct", "Lottery", "Offline"].map((name, i) => ({
          name, orders: 1, tickets: 1, admitted: Number(ready || (i === 0 && directAdmitted)),
          receipts: Number(ready || (i === 0 && directAdmitted)),
          pending: 0, conflicts: 0, duplicates: Number(ready && i === 0),
          offline: Number(ready && i === 2), retired: Number(ready)
        }))
      })
    },
    deadline: Date.now() + 120000,
    onFinish: () => { done = true; }
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  try {
    for (const path of ["/", "/state", "/pass/0.png", "/pair.png"])
      expect((await context.request.get(panel.origin + path)).status()).toBe(404);
    await context.addCookies([panel.cookie]);
    for (const path of ["/pair.png?v=1&extra=2", "/pair.png?v=invalid", "/state?v=1", "/?v=1"])
      expect((await context.request.get(panel.origin + path)).status()).toBe(404);
    const page = await context.newPage();
    await page.clock.install();
    await page.goto(panel.origin);
    const qr = page.locator("#code img");
    await expect(qr).toHaveAttribute("src", "/pair.png?v=1");
    expect(pairingRequests).toBe(1);
    // A refresh must reach the server even while the old QR remains visible.
    await page.clock.fastForward(8100);
    await expect(qr).toHaveAttribute("src", "/pair.png?v=2");
    expect(pairingRequests).toBe(2);
    expect((await context.request.get(panel.origin + "/pass/0.png")).status()).toBe(404);
    paired = true;
    await expect(qr).toHaveAttribute("src", /^\/pass\/0\.png\?v=\d+$/);
    await expect(page.getByText(/首次入場後留在 Direct/)).toBeVisible();
    directAdmitted = true;
    await expect(page.getByRole("heading", { name: /重掃同一張 Direct/ })).toBeVisible();
    expect((await context.request.get(panel.origin + "/pair.png")).status()).toBe(404);
    await page.getByRole("button", { name: /Offline/ }).click();
    await expect(qr).toHaveAttribute("src", /^\/pass\/2\.png\?v=\d+$/);
    await expect(page.locator("#progress")).toContainText("請返回 Direct 重掃");
    const rect = await qr.boundingBox();
    expect(rect!.width).toBeGreaterThan(300);
    expect(rect!.y + rect!.height).toBeLessThanOrEqual(720);
    const finish = page.locator("#finish");
    await expect(finish).toBeDisabled();
    const complete = (origin: string) => context.request.post(panel.origin + "/finish", {
      headers: { origin, "x-venue": "finish" }
    });
    expect((await complete(panel.origin)).status()).toBe(409);
    ready = true;
    expect((await complete("https://other.example.invalid")).status()).toBe(403);
    await expect(finish).toBeEnabled();
    await expect(page.locator("#progress")).not.toContainText("請返回 Direct 重掃");
    await finish.click();
    await expect.poll(() => done).toBe(true);
    await expect(qr).toHaveCount(0);
    expect((await context.request.get(panel.origin + "/pass/0.png")).status()).toBe(410);
  } finally {
    await context.close();
    panel.close();
  }
});
