import { once } from "node:events";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { createVenueFixture } from "../scripts/venue-fixture.mjs";
import { localServer, venueCameraGateway } from "../scripts/venue-gateway.mjs";
import { venueCameraConsole } from "../scripts/venue-camera-console.mjs";
import { httpsSite } from "./loopback.mts";

test.use({ screenshot: "off", video: "off", trace: "off" });

// Compare the displayed pixels, not the polling URL. Keep QR images out of
// assertion failures and make the operator wait for the real expiration time.
async function nextImage(display: Page, previous = "") {
  let current = "";
  await expect.poll(async () => {
    current = await display.evaluate(() => {
      const image = document.querySelector<HTMLImageElement>('#qr img[src^="/pass.png?v="]');
      if (!image?.complete || !image.naturalWidth) return "";
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.getContext("2d")!.drawImage(image, 0, 0);
      return canvas.toDataURL();
    });
    return !!current && previous !== current;
  }, { timeout: previous ? 35000 : 65000, intervals: [500, 1000, 1500] }).toBe(true);
  return current;
}

async function scanDimFrame(page: Page, image: string) {
  await page.evaluate(async src => {
    const frame = new Image();
    frame.src = src;
    await frame.decode();
    const canvas = document.createElement("canvas");
    canvas.width = frame.naturalWidth;
    canvas.height = frame.naturalHeight;
    const ctx = canvas.getContext("2d")!;
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: async () => {
        const stream = canvas.captureStream(10);
        const timer = window.setInterval(() => {
          if (!stream.active) return clearInterval(timer);
          ctx.globalAlpha = 1;
          ctx.fillStyle = "black";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.globalAlpha = 0.3;
          ctx.drawImage(frame, 0, 0);
        }, 100);
        return stream;
      }
    });
  }, image);
  await page.getByRole("button", { name: "Start Camera" }).click();
  await expect(page.getByText(/Allow camera access in this site's settings/)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.querySelector("textarea")?.value.startsWith("FP1."))).toBe(true);
  await expect(page.locator("video")).toHaveCount(0);
  const response = page.waitForResponse("**/gate/checkin");
  await page.getByRole("button", { name: "Commit Entry (Staff)" }).click();
  return response;
}

test("camera permission recovery and dim QR rotation admit one ticket only after expiry rejection", async ({ browser }) => {
  test.setTimeout(130000);
  const fixture = await createVenueFixture({ camera: true });
  const gateway = venueCameraGateway({ fixture, webOrigin: "http://127.0.0.1:3431" });
  let phone: Awaited<ReturnType<typeof localServer>> | undefined;
  let panel: Awaited<ReturnType<typeof venueCameraConsole>> | undefined;
  let tls: ReturnType<typeof httpsSite> | undefined;
  let context: BrowserContext | undefined, supervisor: BrowserContext | undefined;
  let finished = false;
  try {
    phone = await localServer(gateway.handle);
    tls = httpsSite(phone.port);
    tls.listen(0, "127.0.0.1");
    await once(tls, "listening");
    const address = tls.address();
    if (!address || typeof address === "string") throw new Error("Expected loopback TLS");
    const origin = "https://127.0.0.1:" + address.port;
    gateway.bind(origin);
    panel = await venueCameraConsole({
      fixture, gateway, deadline: Date.now() + 150000, onFinish() { finished = true; }
    });
    supervisor = await browser.newContext();
    await supervisor.addCookies([panel.cookie]);
    const display = await supervisor.newPage();
    await display.goto(panel.origin);
    expect((await supervisor.request.get(panel.origin + "/pass.png")).status()).toBe(404);
    context = await browser.newContext({
      ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, locale: "en-US", hasTouch: true
    });
    await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const page = await context.newPage();
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await page.goto(origin + "/pair");
    await page.evaluate(hash => { location.hash = hash; }, new URL(gateway.pairingUrl()).hash);
    await expect.poll(() => page.url() === origin + "/staff").toBe(true);
    await expect(button("Open scanner")).toHaveCount(1);
    await page.locator(".work-grant").filter({ hasText: "Direct · A" }).getByRole("button", { name: "Open scanner" }).click();
    await expect(page.getByText(/Gate data updated/)).toBeVisible();
    expect((await context.request.get(panel.origin + "/pass.png")).status()).toBe(404);
    await page.evaluate(() => {
      Object.defineProperty(window, "BarcodeDetector", { configurable: true, value: undefined });
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
        configurable: true,
        value: async () => { throw new DOMException("Denied", "NotAllowedError"); }
      });
    });
    await button("Start Camera").click();
    await expect(page.getByRole("alert").filter({ hasText: /Allow camera access in this site's settings/ })).toBeVisible();
    await expect(page.locator("video")).toHaveCount(0);
    await expect(button("Commit Entry (Staff)")).toBeDisabled();
    // A device can disappear even after permission succeeds. Release the
    // stream and let staff restart without leaving the current assignment.
    await page.evaluate(() => {
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
        configurable: true,
        value: async () => document.createElement("canvas").captureStream(10)
      });
    });
    await button("Start Camera").click();
    await expect(page.getByRole("alert").filter({ hasText: /Allow camera access in this site's settings/ })).toHaveCount(0);
    await page.waitForFunction(() => document.querySelector("video")?.srcObject instanceof MediaStream);
    const stopped = await page.locator("video").evaluate(video => {
      const stream = (video as HTMLVideoElement).srcObject as MediaStream;
      const track = stream.getVideoTracks()[0]!;
      track.dispatchEvent(new Event("ended"));
      return track.readyState === "ended";
    });
    expect(stopped).toBe(true);
    await expect(page.getByRole("alert").filter({ hasText: /Camera scanning unavailable/ })).toBeVisible();
    await expect(page.locator("video")).toHaveCount(0);
    const expired = await nextImage(display);
    const rejection = await scanDimFrame(page, expired);
    expect(rejection.status()).toBe(409);
    expect((await rejection.json()).reasonCode).toBe("TOKEN_EXPIRED");
    expect(await gateway.state()).toMatchObject({ expired: true, admitted: 0, receipts: 0, ready: false });
    const first = await nextImage(display, expired);
    const rotated = await nextImage(display, first);
    expect(rotated !== expired).toBe(true);
    const admission = await scanDimFrame(page, rotated);
    expect(admission.status()).toBe(200);
    expect((await admission.json()).admitted).toBe(true);
    expect(await gateway.state()).toMatchObject({ rotated: true, admitted: 1, receipts: 1, ready: false });
    page.once("dialog", dialog => dialog.accept());
    await button("Retire this scanner").click();
    await expect(page.getByText("Scanner retired", { exact: true })).toBeVisible();
    await expect.poll(() => gateway.state()).toMatchObject({
      admitted: 1, receipts: 1, pending: 0, conflicts: 0, retired: 1, ready: true
    });
    await display.locator("#finish").click();
    await expect.poll(() => finished).toBe(true);
  } finally {
    gateway.close();
    await context?.close();
    await supervisor?.close();
    panel?.close();
    tls?.close();
    tls?.closeAllConnections();
    phone?.close();
    await fixture.close();
  }
});
