import { once } from "node:events";
import { expect, test, type Page } from "@playwright/test";
import QRCode from "qrcode";
import { createVenueFixture } from "../scripts/venue-fixture.mjs";
import { localServer, venuePairGateway } from "../scripts/venue-gateway.mjs";
import { httpsSite } from "./loopback.mts";

// Keep pairing links, cookies and ticket images out of test artifacts.
test.use({ screenshot: "off", video: "off", trace: "off" });

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const sync = (page: Page) => button(page, "Sync 1 Offline Scans");
const retire = (page: Page) => button(page, "Retire this scanner");

async function queueFromCamera(page: Page, image: string, pass: string) {
  // Only the video source is simulated. Both disconnected pages must decode
  // the same pixels and verify the pass using their own cached gate data.
  await page.evaluate(async src => {
    const frame = new Image();
    frame.src = src;
    await frame.decode();
    const canvas = document.createElement("canvas");
    canvas.width = frame.naturalWidth;
    canvas.height = frame.naturalHeight;
    const ctx = canvas.getContext("2d")!;
    Object.defineProperty(window, "BarcodeDetector", { value: undefined });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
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
  await button(page, "Start Camera").click();
  await expect.poll(async () => (await page.locator("textarea").inputValue()) === pass).toBe(true);
  await expect(button(page, "Commit Entry (Staff)")).toBeDisabled();
  await button(page, "1. Offline Verify").click();
  await button(page, "Queue Offline").click();
  await expect(sync(page)).toBeDisabled();
  await expect(retire(page)).toBeDisabled();
}

test("two paired phones queue one pass offline and reconcile a reviewed duplicate before retirement", async ({
  browser
}) => {
  test.setTimeout(60000);
  const fixture = await createVenueFixture();
  const gateway = venuePairGateway({ fixture, webOrigin: "http://127.0.0.1:3431" });
  const pages: Page[] = [];
  let server: Awaited<ReturnType<typeof localServer>> | undefined;
  let tls: ReturnType<typeof httpsSite> | undefined;
  try {
    server = await localServer(gateway.handle);
    tls = httpsSite(server.port);
    tls.listen(0, "127.0.0.1");
    await once(tls, "listening");
    const address = tls.address();
    if (!address || typeof address === "string") throw new Error("Expected loopback TLS");
    const origin = "https://127.0.0.1:" + address.port;
    gateway.bind(origin);

    for (const gate of ["A", "B"] as const) {
      // browser.newPage creates a separate context, device ID and cookie jar.
      const page = await browser.newPage({
        ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, locale: "en-US", hasTouch: true
      });
      pages.push(page);
      await page.route("**/*", route =>
        new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
      );
      expect((await page.request.get(origin + "/staff")).status()).toBe(404);
      const offer = new URL(gateway.pairingUrl(gate));
      await page.goto(origin + "/pair");
      await page.evaluate(hash => { location.hash = hash; }, offer.hash);
      await expect.poll(() => page.url() === origin + "/staff").toBe(true);
      await expect(button(page, "Open scanner")).toHaveCount(1);
      await page.locator(".work-grant").filter({ hasText: "Offline · " + gate })
        .getByRole("button", { name: "Open scanner" }).click();
      await expect(page.getByLabel("Gate ID")).toHaveValue(gate);
      await expect(page.getByText(/Gate data updated/)).toBeVisible();
    }
    await expect.poll(async () => (await gateway.state()).lanes).toMatchObject([
      { gateId: "A", paired: true, reports: 1 }, { gateId: "B", paired: true, reports: 1 }
    ]);
    const pass = await fixture.pass(2);
    const image = await QRCode.toDataURL(pass, { scale: 6 });
    await Promise.all(pages.map(async page => {
      await page.context().setOffline(true);
      await expect(page.getByText(/Offline · Keep this tab open/)).toBeVisible();
    }));
    await Promise.all(pages.map(page => queueFromCamera(page, image, pass)));
    expect(await gateway.state()).toMatchObject({ admitted: 0, receipts: 0, pending: 0, canReview: false, ready: false });

    await Promise.all(pages.map(page => page.context().setOffline(false)));
    await expect.poll(async () => (await gateway.state()).pending).toBe(2);
    const results = await Promise.all(pages.map(async page => {
      const response = page.waitForResponse("**/gate/sync-batch");
      await sync(page).click();
      const batch = await response;
      expect(batch.status()).toBe(200);
      return (await batch.json()).results[0].status;
    }));
    expect([...results].sort()).toEqual(["CONFLICT_DUPLICATE", "SYNCED"]);
    const accepted = results.indexOf("SYNCED");
    const rejected = pages[1 - accepted]!;
    await expect(sync(pages[accepted]!)).toHaveCount(0);
    await expect(rejected.getByText(/DUPLICATE_SCAN/)).toBeVisible();
    await expect(retire(rejected)).toBeDisabled();
    const admission = { admitted: 1, receipts: 1, offline: 1, lane: accepted === 0 ? "A" : "B" };
    await expect.poll(() => gateway.state()).toMatchObject({
      ...admission, conflicts: 1, pending: 1, reviewed: 0, canReview: true, ready: false
    });

    expect(await gateway.review()).toBe(1);
    // Trigger the next periodic report immediately without changing queue storage.
    await rejected.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(sync(rejected)).toHaveCount(0);
    await expect.poll(() => gateway.state()).toMatchObject({
      ...admission, conflicts: 0, pending: 0, reviewed: 1, canReview: false, ready: false
    });
    for (const page of pages) {
      expect((await gateway.state()).ready).toBe(false);
      await expect(retire(page)).toBeEnabled();
      page.once("dialog", dialog => dialog.accept());
      await retire(page).click();
      await expect(page.getByText("Scanner retired", { exact: true })).toBeVisible();
    }
    expect(await gateway.state()).toMatchObject({
      ...admission, conflicts: 0, pending: 0, reviewed: 1, ready: true,
      lanes: [{ gateId: "A", retired: 1 }, { gateId: "B", retired: 1 }]
    });
  } finally {
    gateway.close();
    await Promise.all(pages.map(page => page.close()));
    tls?.close();
    tls?.closeAllConnections();
    server?.close();
    await fixture.close();
  }
});
