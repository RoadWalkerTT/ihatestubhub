import { once } from "node:events";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import QRCode from "qrcode";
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

test("one paired phone admits direct and lottery tickets, syncs one offline scan and retires all gates", async ({
  browser
}) => {
  test.setTimeout(60000);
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
  } finally {
    gateway.close();
    await context?.close();
    tls?.close();
    tls?.closeAllConnections();
    phone?.close();
    await fixture.close();
  }
});
