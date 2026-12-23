import { once } from "node:events";
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import QRCode from "qrcode";
import { messagesFor } from "../apps/web/src/lib/operations-messages";
import { createVenueFixture } from "../scripts/venue-fixture.mjs";
import { localServer, venueGateway } from "../scripts/venue-gateway.mjs";
import { httpsSite } from "./loopback.mts";

// The pairing fragment, pass images and staff cookie belong only to this run.
test.use({ screenshot: "off", video: "off", trace: "off" });

async function scan(page: Page, pass: string) {
  // Feed the real QR decoder using a local video stream, including while offline.
  const image = await QRCode.toDataURL(pass, { scale: 6 });
  await page.evaluate(async src => {
    const frame = new Image();
    frame.src = src;
    await frame.decode();
    const canvas = document.createElement("canvas");
    canvas.width = frame.naturalWidth;
    canvas.height = frame.naturalHeight;
    const ctx = canvas.getContext("2d")!;
    Object.defineProperty(window, "BarcodeDetector", { configurable: true, value: undefined });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: async () => {
        const stream = canvas.captureStream(10);
        const timer = window.setInterval(() => {
          if (stream.active) ctx.drawImage(frame, 0, 0);
          else clearInterval(timer);
        }, 100);
        return stream;
      }
    });
  }, image);
  await page.getByRole("button", { name: "Start Camera" }).click();
  await expect.poll(async () => (await page.locator("textarea").inputValue()) === pass).toBe(true);
}

async function withPhone(browser: Browser, run: (phone: {
  page: Page; context: BrowserContext; origin: string; fixture: Awaited<ReturnType<typeof createVenueFixture>>;
  gateway: ReturnType<typeof venueGateway>; button: (name: string) => Locator; open: (name: string) => Promise<void>;
}) => Promise<void>) {
  const fixture = await createVenueFixture();
  const gateway = venueGateway({ fixture, webOrigin: "http://127.0.0.1:3431" });
  let phone: Awaited<ReturnType<typeof localServer>> | undefined;
  let tls: ReturnType<typeof httpsSite> | undefined;
  let context: BrowserContext | undefined;
  try {
    phone = await localServer(gateway.handle);
    tls = httpsSite(phone.port);
    tls.listen(0, "127.0.0.1");
    await once(tls, "listening");
    const address = tls.address();
    if (!address || typeof address === "string") throw new Error("Expected loopback TLS");
    const origin = "https://127.0.0.1:" + address.port;
    gateway.bind(origin);
    context = await browser.newContext({
      ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, locale: "en-US", hasTouch: true
    });
    await context.route("**/*", route =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
    );
    const page = await context.newPage();
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const open = async (name: string) => {
      await page.locator(".work-grant").filter({ hasText: name + " · A" })
        .getByRole("button", { name: "Open scanner" }).click();
      await expect(page.locator(".work-lane .work-row").first()).toContainText(name + " · A");
      await expect(page.getByLabel("Gate ID")).toHaveValue("A");
      await expect(page.getByText(/Gate data updated/)).toBeVisible();
    };
    await run({ page, context, origin, fixture, gateway, button, open });
  } finally {
    gateway.close();
    await context?.close();
    tls?.close();
    tls?.closeAllConnections();
    phone?.close();
    await fixture.close();
  }
}

test("one paired phone admits direct and lottery tickets, syncs one offline scan and retires all gates", async ({
  browser
}) => {
  test.setTimeout(60000);
  await withPhone(browser, async ({ page, context, origin, fixture, gateway, button, open }) => {
    expect((await context.request.get(origin + "/staff")).status()).toBe(404);
    // A phone may open the pairing page before receiving the QR fragment.
    // Retry in the same document without putting the secret in a navigation log.
    let pairLoads = 0;
    page.on("request", req => {
      if (req.isNavigationRequest() && new URL(req.url()).pathname === "/pair") pairLoads++;
    });
    const valid = new URL(gateway.pairingUrl()).hash;
    const scanFragment = (hash: string) => page.evaluate(value => {
      location.hash = value;
    }, hash).catch(() => { throw new Error("Pairing retry unavailable."); });
    await page.goto(origin + "/pair", { waitUntil: "commit" }).catch(() => {
      throw new Error("Pairing page unavailable.");
    });
    await expect(page.getByText(/配對碼不完整/)).toBeVisible();
    await scanFragment("0".repeat(64));
    await expect(page.getByText(/配對碼無效或已過期/)).toBeVisible();
    expect((await gateway.state()).paired).toBe(false);
    await scanFragment(valid);
    await expect.poll(() => page.url() === origin + "/staff").toBe(true);
    expect(pairLoads).toBe(1);
    await expect(button("Open scanner")).toHaveCount(3);
    expect((await gateway.state()).paired).toBe(true);
    expect((await context.request.get(origin + "/pair")).status()).toBe(404);
    expect((await context.request.get(origin + "/api-proxy/api/wallet")).status()).toBe(404);

    const names = ["Direct", "Lottery", "Offline"];
    const commit = button("Commit Entry (Staff)");
    for (const [index, name] of names.entries()) {
      await open(name);
      const pass = await fixture.pass(index);
      if (index < 2) {
        const admit = async () => {
          await scan(page, pass);
          const result = page.waitForResponse("**/gate/checkin");
          await commit.click();
          return (await result).status();
        };
        expect(await admit()).toBe(200);
        await expect(page.locator(".ops-grid-2").getByRole("status")).toBeVisible();
        if (index === 0) {
          expect(await admit()).toBe(409);
          await expect(page.getByRole("status").filter({ hasText: "DUPLICATE_SCAN" })).toBeVisible();
        }
      } else {
        const verify = button("1. Offline Verify");
        const queue = button("Queue Offline");
        const sync = button("Sync 1 Offline Scans");
        await context.setOffline(true);
        await expect(page.getByText(/Offline · Keep this tab open/)).toBeVisible();
        await scan(page, pass);
        await expect(commit).toBeDisabled();
        await verify.click();
        await queue.click();
        await expect(sync).toBeDisabled();
        await scan(page, pass);
        await verify.click();
        await expect(page.getByText(/DUPLICATE_SCAN/)).toBeVisible();
        await expect(queue).toBeDisabled();
        expect((await gateway.state()).events[index].admitted).toBe(0);
        await context.setOffline(false);
        const result = page.waitForResponse("**/gate/sync-batch");
        await sync.click();
        expect((await result).status()).toBe(200);
        await expect(sync).toHaveCount(0);
      }
      // The fixture independently verifies the signature against the event key and audit trail.
      const row = (await gateway.state()).events[index];
      expect(row).toMatchObject({
        name, lane: "A", orders: 1, tickets: 1, admitted: 1, receipts: 1,
        offline: Number(index === 2), duplicates: Number(index === 0), conflicts: 0, retired: 0
      });
      await button("All gates").click();
    }
    expect((await gateway.state()).ready).toBe(false);
    for (const name of names) {
      await open(name);
      page.once("dialog", dialog => dialog.accept());
      await button("Retire this scanner").click();
      await expect(page.getByText("Scanner retired", { exact: true })).toBeVisible();
      await button("All gates").click();
    }
    await expect(button("Open scanner")).toHaveCount(0);
    expect((await gateway.state()).ready).toBe(true);
  });
});

test("an online phone checks a lost admission reply and a timeout without replaying or queuing either scan", async ({
  browser
}) => {
  test.setTimeout(60000);
  await withPhone(browser, async ({ page, context, origin, fixture, gateway, button, open }) => {
    const t = messagesFor("en");
    await page.goto(origin + "/pair");
    await page.evaluate(hash => { location.hash = hash; }, new URL(gateway.pairingUrl()).hash);
    await expect.poll(() => page.url() === origin + "/staff").toBe(true);
    const commit = button("Commit Entry (Staff)");
    const verify = button("1. Offline Verify");
    const queue = button("Queue Offline");
    const check = button(t.checkEntry);
    const uncertain = page.getByRole("alert").filter({ hasText: t.entryUncertain });
    const receipt = page.locator(".ops-grid-2").getByRole("status").filter({ hasText: /signed receipt issued/ });
    const writes: string[] = [];
    page.on("request", req => {
      const action = new URL(req.url()).pathname.split("/gate/")[1];
      if (req.method() === "POST" && action) writes.push(action);
    });
    const expectPaused = async () => {
      await expect(uncertain).toBeVisible({ timeout: 15000 });
      expect(await page.evaluate(() => navigator.onLine)).toBe(true);
      await expect(receipt).toHaveCount(0);
      await expect(commit).toBeDisabled();
      await expect(verify).toBeDisabled();
      await expect(queue).toBeDisabled();
      await expect(button("Retire this scanner")).toBeDisabled();
      await expect(check).toBeEnabled();
    };
    const checkBundle = async (message: string) => {
      const reply = page.waitForResponse("**/gate/bundle");
      await check.click();
      expect((await reply).request().method()).toBe("GET");
      await expect(uncertain).toHaveCount(0);
      await expect(page.getByText(message)).toBeVisible();
      await expect(receipt).toHaveCount(0);
      expect((await page.locator("textarea").inputValue()) === "").toBe(true);
    };

    await open("Direct");
    const original = await fixture.pass(0);
    const rotated = await fixture.pass(0);
    expect(rotated !== original).toBe(true);
    await scan(page, original);
    await expect(button("Retire this scanner")).toBeEnabled();
    // Forward the real POST and drop only the signed reply. A failed read
    // must leave the scanner paused even though the phone reports a network.
    await page.route("**/gate/checkin", async route => {
      const result = await route.fetch();
      expect(result.status()).toBe(200);
      await route.abort("failed");
    }, { times: 1 });
    await commit.click();
    await expectPaused();
    await page.route("**/gate/bundle", route => route.abort("failed"), { times: 1 });
    const dropped = page.waitForEvent("requestfailed", req => req.url().endsWith("/gate/bundle"));
    await check.click();
    await dropped;
    await expectPaused();
    await checkBundle(t.blocked);
    await context.setOffline(true);
    await expect(page.getByText(t.offline)).toBeVisible();
    await scan(page, rotated);
    await verify.click();
    await expect(page.getByText(/DUPLICATE_SCAN/)).toBeVisible();
    await expect(queue).toBeDisabled();
    expect(writes).toEqual(["checkin"]);
    expect((await gateway.state()).events[0]).toMatchObject({
      admitted: 1, receipts: 1, offline: 0, duplicates: 0, pending: 0, conflicts: 0
    });

    await context.setOffline(false);
    await button("All gates").click();
    await open("Lottery");
    const first = await fixture.pass(1);
    await scan(page, first);
    // Hold the request before it reaches the server. Only the scanner's own
    // timeout ends this attempt. A negative read cannot rule out a late write.
    await page.route("**/gate/checkin", () => {}, { times: 1 });
    await commit.click();
    await expectPaused();
    await checkBundle(t.entryMissing);
    expect((await gateway.state()).events[1]).toMatchObject({ admitted: 0, receipts: 0 });
    await page.reload();
    await open("Lottery");
    const replacement = await fixture.pass(1);
    expect(replacement !== first).toBe(true);
    await scan(page, replacement);
    await verify.click();
    await expect(page.getByText(t.entryMissing)).toBeVisible();
    await expect(queue).toBeDisabled();
    expect(writes).toEqual(["checkin", "checkin"]);
    await commit.click();
    await expect(receipt).toBeVisible();
    expect(writes).toEqual(["checkin", "checkin", "checkin"]);
    expect((await gateway.state()).events[1]).toMatchObject({
      admitted: 1, receipts: 1, offline: 0, duplicates: 0, pending: 0, conflicts: 0
    });
  });
});

test("an assigned phone refuses incomplete gate data, a mismatched receipt and a revoked status check", async ({
  browser
}) => {
  await withPhone(browser, async ({ page, origin, fixture, gateway, button }) => {
    const t = messagesFor("en");
    await page.goto(origin + "/pair");
    await page.evaluate(hash => { location.hash = hash; }, new URL(gateway.pairingUrl()).hash);
    await expect.poll(() => page.url() === origin + "/staff").toBe(true);
    await page.route("**/gate/bundle", async route => {
      const data = await (await route.fetch()).json();
      delete data.revocationList.revokedTicketIds;
      await route.fulfill({ json: data });
    }, { times: 1 });
    await page.locator(".work-grant").filter({ hasText: "Direct · A" })
      .getByRole("button", { name: "Open scanner" }).click();
    await expect(page.getByText(t.gateUnavailable)).toBeVisible();
    const pass = await fixture.pass(0);
    await scan(page, pass);
    const commit = button("Commit Entry (Staff)");
    await expect(commit).toBeDisabled();
    await expect(button("1. Offline Verify")).toBeDisabled();
    await button(t.refresh).click();
    await expect(page.getByText(/Gate data updated/)).toBeVisible();

    await page.route("**/gate/checkin", async route => {
      const response = await route.fetch();
      const data = await response.json();
      data.receipt.gateId = "B";
      await route.fulfill({ json: data });
    }, { times: 1 });
    await commit.click();
    await expect(page.getByText(t.entryUncertain)).toBeVisible();
    await expect(page.locator(".ops-grid-2").getByRole("status")).toHaveCount(0);
    expect(await page.evaluate(() => JSON.stringify(localStorage).includes("FP1."))).toBe(false);
    await page.locator(".work-session select").selectOption("zh-TW");
    const zh = messagesFor("zh-TW");
    await expect(page.getByText(zh.entryUncertain)).toBeVisible();
    await page.route("**/gate/bundle", async route => {
      const data = await (await route.fetch()).json();
      delete data.revocationList.minValidVersionByTicketId;
      await route.fulfill({ json: data });
    }, { times: 1 });
    await button(zh.checkEntry).click();
    await expect(page.getByText(zh.gateUnavailable)).toBeVisible();
    await expect(page.getByText(zh.entryUncertain)).toBeVisible();
    await expect(page.getByText(/驗票資料更新時間/)).toBeVisible();
    await page.route("**/gate/bundle", route => route.fulfill({ status: 403, json: {} }), { times: 1 });
    await button(zh.checkEntry).click();
    await expect(page.locator(".work-lane").getByText(zh.noAccess)).toBeVisible();
    await expect(page.locator(".work-lane textarea")).toHaveCount(0);
    expect((await gateway.state()).events[0]).toMatchObject({ admitted: 1, receipts: 1, duplicates: 0, pending: 0 });
  });
});
