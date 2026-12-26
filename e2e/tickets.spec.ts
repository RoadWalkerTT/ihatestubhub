import { expect, test, type Page, type APIRequestContext } from "@playwright/test";
import { pathToFileURL } from "node:url";
import type { EventRecord, Wallet } from "../apps/web/src/lib/api";

const api = "/api-proxy/api";
const errors = new WeakMap<Page, string[]>();

test.beforeEach(async ({ page }, testInfo) => {
  errors.set(page, []);
  page.on("pageerror", (error) => errors.get(page)!.push(error.message));
  page.on("console", (msg) => {
    if (["error", "warning"].includes(msg.type())) errors.get(page)!.push(msg.text());
  });
  await page.route("https://fonts.**/*", (route) => route.fulfill({ body: "", contentType: "text/css" }));
  const health = await (await page.request.get("/api-proxy/health")).json();
  expect(health).toMatchObject({ demoSandboxMode: true, dbDriver: "pglite", paymentProvider: "mock-psp" });
  // Read-only wallet fixtures do not need a destructive sandbox reset.
  if (testInfo.tags.includes("@read-only")) return;
  const reset = await page.request.post(api + "/demo/reset");
  await expect(reset).toBeOK();
});

test.afterEach(async ({ page }) => {
  expect(errors.get(page)).toEqual([]);
  await expect(page.locator("nextjs-portal [data-nextjs-dialog-overlay]")).toHaveCount(0);
});

async function home(page: Page) {
  await page.goto("/");
  await expect(page).toHaveTitle(/FairFirst Tickets/);
  await expect(page).toHaveURL("/");
  await expect(page.locator(".nav-avatar-btn")).toContainText("Alice");
  await expect(page.locator(".nav-links")).toContainText(/Tickets \(\d+\)/);
}

async function navigate(page: Page, name: string) {
  await page.locator(".nav-links").getByRole("button", { name: new RegExp("^" + name) }).click();
}

async function manage(page: Page) {
  await navigate(page, "Tickets");
  await page.getByRole("tab", { name: /Manage Your Tickets/ }).click();
}

async function login(request: APIRequestContext, email: string) {
  const res = await request.post(api + "/auth/otp/request", { data: { email } });
  const { challengeId, devPreviewCode } = await res.json();
  const verify = await request.post(api + "/auth/otp/verify", { data: { challengeId, code: devPreviewCode } });
  expect(verify.ok()).toBeTruthy();
}

async function draw(request: APIRequestContext, name: string) {
  const { events }: { events: EventRecord[] } = await (await request.get(api + "/events")).json();
  const event = events.find((e) => e.name.includes(name))!;
  await login(request, "organizer@bananas.example");
  const res = await request.post(api + "/events/" + event.id + "/lottery/draw", { data: { publicBeacon: "test-draw" } });
  expect(res.ok()).toBeTruthy();
  return event;
}

test("wallet loads without event fan-out, shows zero inventory and limits resale to one", async ({ page }) => {
  const calls: string[] = [];
  page.on("request", (req) => calls.push(req.url()));
  await home(page);
  await navigate(page, "Marketplace");
  await page.getByRole("button", { name: /Savannah Banana Ball/ }).click();
  await page.locator(".field-select").selectOption({ label: "Lower Bowl Club — $45.00" });
  await expect(page.getByText(/Unallocated seats/)).toContainText(/Unallocated seats\s*0/);
  await expect(page.getByRole("button", { name: "Increase ticket quantity", exact: true })).toBeDisabled();
  expect(calls.some((url) => url.endsWith("/wallet"))).toBeTruthy();
  expect(calls.filter((url) => /\/(exchange|transfers|tickets|telemetry|bundle)$/.test(url))).toEqual([]);
});

test("primary lottery has no resale fees and a winner can claim three tickets", async ({ page, request }) => {
  await home(page);
  await navigate(page, "Marketplace");
  await page.getByRole("button", { name: /Tokyo Budokan/ }).click();
  await page.getByRole("button", { name: "Increase ticket quantity", exact: true }).click({ clickCount: 2 });
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.locator(".price-box-row").filter({ hasText: "Total You Pay" })).toContainText("26,400");
  await expect(page.getByText("Original Holder Refund")).toHaveCount(0);
  await page.getByRole("button", { name: "Confirm Fair-Value Entry" }).click();
  await page.getByRole("button", { name: "Go to My Tickets" }).click();
  await expect(page.getByText(/Awaiting draw/)).toBeVisible();
  await draw(request, "Tokyo");
  await manage(page);
  await page.getByRole("button", { name: /Claim and pay.*26,400/ }).click();
  await expect(page.getByRole("button", { name: /Claim and pay/ })).toHaveCount(0);
  await expect(page.locator(".ticket-select-row").filter({ hasText: "Tokyo" })).toHaveCount(4);
});

test("manual checkout shows a live deadline and turns a matched hold into a ticket", async ({ page, request }) => {
  const event = await draw(request, "Brooklyn");
  await home(page);
  const wallet: Wallet = await (await page.request.get(api + "/wallet")).json();
  const seats = wallet.tickets.filter((ticket) => ticket.eventId === event.id);
  // Carol holds the first FIFO spot. The second listing is available to Bob.
  for (const seat of seats) {
    const sale = await page.request.post(api + "/exchange/listings", { data: { ticketId: seat.id } });
    expect(sale.ok()).toBeTruthy();
  }
  await navigate(page, "Account");
  await page.getByRole("button", { name: /Bob Lin/ }).click();
  await expect(page.locator(".nav-avatar-btn")).toContainText("Bob");
  await navigate(page, "Marketplace");
  await page.getByRole("button", { name: /Brooklyn Fair/ }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("checkbox").uncheck();
  await page.getByRole("button", { name: "Confirm Fair-Value Entry" }).click();
  await page.getByRole("button", { name: "Go to My Tickets" }).click();
  await expect(page.getByText(/Offer expires in.*\d+:\d+/)).toBeVisible();
  await page.getByRole("button", { name: /Accept offer and pay.*60.00/ }).click();
  await expect(page.getByText(/Offer expires in/)).toHaveCount(0);
  await page.getByRole("tab", { name: /Manage Your Tickets/ }).click();
  await expect(page.locator(".ticket-select-row").filter({ hasText: "Brooklyn" })).toHaveCount(1);
});

test("Auto-Buy requires opt-in and a matching cap and can be cancelled from Tickets", async ({
  page,
  request
}) => {
  const event = await draw(request, "Brooklyn");
  await page.route("**/api-proxy/health", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), paymentProvider: "stripe" } });
  });
  let active = false;
  await page.route("**/api-proxy/api/wallet", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: {
        ...(await response.json()),
        exchange: active
          ? [
              {
                id: "setup",
                kind: "SETUP",
                status: "READY",
                eventId: event.id,
                tierId: event.tiers[0]!.id,
                waitlistId: "entry",
                amount: 6000,
                currency: "USD"
              }
            ]
          : []
      }
    });
  });
  await page.route("**/api-proxy/api/events/*/waitlist", async (route) => {
    expect(route.request().postDataJSON()).toMatchObject({
      autoBuy: true,
      autoBuyMaxCents: 6000,
      requestedQuantity: 1
    });
    active = true;
    await route.fulfill({
      status: 202,
      json: {
        checkoutId: "setup",
        kind: "SETUP",
        status: "PENDING",
        checkoutUrl: "https://checkout.example.invalid/consent"
      }
    });
  });
  await page.route("https://checkout.example.invalid/consent", (route) =>
    route.fulfill({ body: "Test checkout" })
  );
  await page.route("**/api-proxy/api/waitlist/entry/cancel", (route) => {
    active = false;
    return route.fulfill({ json: { cancelled: true } });
  });
  await home(page);
  await navigate(page, "Marketplace");
  await page.getByRole("button", { name: /Brooklyn Fair/ }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  const optIn = page.getByRole("checkbox", { name: /up to .*60.00/ });
  await expect(optIn).not.toBeChecked();
  await optIn.check();
  await page.getByRole("button", { name: "Confirm Fair-Value Entry" }).click();
  await expect(page).toHaveURL("https://checkout.example.invalid/consent");
  await home(page);
  await navigate(page, "Tickets");
  await expect(page.getByText("Auto-Buy authorized")).toBeVisible();
  await page.getByRole("button", { name: "Cancel Auto-Buy" }).click();
  await expect(page.getByText("Auto-Buy and waitlist entry cancelled")).toBeVisible();
  await expect(page.getByText("Auto-Buy authorized")).toHaveCount(0);
});

test("price preview and sequential sale review match the submitted amounts", async ({ page }, info) => {
  await home(page);
  await manage(page);
  const rows = page.locator(".ticket-select-row");
  await rows.filter({ hasText: "Tokyo" }).getByRole("checkbox").check();
  await rows.filter({ hasText: "London" }).getByRole("checkbox").check();
  await page.locator(".manage-sticky-bar").getByText("Sell on Marketplace").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Seats left to review 2");
  const amount = dialog.getByLabel("Asking Price");
  await amount.fill("invalid");
  await expect(dialog.getByText("Enter a valid price")).toBeDisabled();
  await amount.fill("4400");
  await expect(dialog.locator(".price-box-row").filter({ hasText: "Original Holder Refund" })).toContainText("4,400");
  await page.screenshot({ path: info.outputPath("desktop.png") });
  await dialog.getByRole("button", { name: /List ticket.*4,400/ }).click();
  await expect(dialog).toContainText("Seats left to review 1");
  await expect(dialog).toContainText("London");
  await dialog.getByRole("button", { name: /List ticket/ }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".ticket-checkbox:checked")).toHaveCount(0);
});

test("every selected transfer is reviewed with a fresh recipient", async ({ page }) => {
  await home(page);
  await manage(page);
  const seats = page.locator(".ticket-select-row").filter({ hasText: "Brooklyn" });
  for (const box of await seats.getByRole("checkbox").all()) await box.check();
  await page.locator(".manage-sticky-bar").getByText("Transfer to Friend").click();
  const dialog = page.getByRole("dialog");
  for (const count of [2, 1]) {
    await expect(dialog).toContainText("Seats left to review " + count);
    await expect(dialog.getByRole("textbox")).toHaveValue("");
    await dialog.getByRole("textbox").fill("bob.lin@fans.example");
    await dialog.getByRole("button", { name: "Send Controlled Transfer" }).click();
  }
  await expect(dialog).toHaveCount(0);
  await expect(seats.filter({ hasText: "Transfer pending" })).toHaveCount(2);
});

test("incoming transfers leave the wallet at the exact deadline between refreshes", { tag: "@read-only" }, async ({ page }) => {
  const start = Date.now();
  await page.clock.install({ time: new Date(start - 60_000) });
  const { events }: { events: EventRecord[] } = await (await page.request.get(api + "/events")).json();
  const event = events.find((item) => item.name.includes("Brooklyn"))!;
  const firstDeadline = new Date(start + 1000).toISOString();
  // Deliver the same stale wallet on every refresh. The browser must stop
  // offering acceptance even before the next successful server response.
  await page.route("**/api-proxy/api/wallet", async (route) => {
    const response = await route.fetch();
    const wallet: Wallet = await response.json();
    wallet.transfers = [
      { id: "first", eventId: event.id, seatLabel: "Seat A", expiresAt: firstDeadline },
      { id: "second", eventId: event.id, seatLabel: "Seat B", expiresAt: new Date(start + 2000).toISOString() },
      { id: "invalid", eventId: event.id, seatLabel: "Invalid seat", expiresAt: "invalid" }
    ];
    await route.fulfill({ response, json: wallet });
  });
  await page.goto("/");
  await expect(page.locator(".nav-avatar-btn")).toContainText("Alice");
  await page.clock.pauseAt(new Date(start));
  await navigate(page, "Tickets");
  const count = page.locator(".tickets-mode-bar .tag-pill");
  const accept = page.getByRole("button", { name: "Accept Transfer" });
  await expect(count).toContainText("(2)");
  await expect(accept).toHaveCount(2);
  await expect(page.getByText("Invalid seat")).toHaveCount(0);
  const first = page.locator(`time[datetime="${firstDeadline}"]`);
  await expect(first).toContainText("GMT");
  await page.clock.runFor(999);
  await expect(first).toBeVisible();
  await page.clock.runFor(1);
  await expect(first).toHaveCount(0);
  await expect(count).toContainText("(1)");
  await expect(accept).toHaveCount(1);
  await expect(page.getByText("Seat B", { exact: true })).toBeVisible();
  await page.clock.runFor(1000);
  await expect(page.getByText(/Pending ticket transfer/)).toHaveCount(0);
  await expect(accept).toHaveCount(0);
});

test("live QR renews before expiry, hides after failed refresh, and downloads a working offline pass", async ({ page }, info) => {
  await page.clock.install();
  let calls = 0;
  await page.route("**/tickets/*/fairpass", async (route) => {
    calls++;
    if (calls > 2) {
      // A response with no unexpired credential must never leave a stale QR visible.
      await route.fulfill({ json: { token: "expired", payload: { exp: 1 } } });
      return;
    }
    const res = await route.fetch();
    const body = await res.json();
    if (calls === 2) {
      // Only the browser clock is accelerated in this test.
      body.payload.exp += 300;
      body.token += "-renewed";
    }
    await route.fulfill({ json: body });
  });
  await home(page);
  await navigate(page, "Tickets");
  const img = page.locator(".qr-security-box img");
  await expect(img).toBeVisible();
  const initial = await img.getAttribute("src");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download offline FairPass" }).click();
  const path = info.outputPath("offline.html");
  await (await download).saveAs(path);
  const offline = await page.context().newPage();
  await offline.goto(pathToFileURL(path).href);
  await expect(offline.locator("img")).toBeVisible();
  expect(await offline.locator("img").getAttribute("src")).toEqual(initial);
  const seconds = Number((await page.locator(".gameday-qr-zone .tag-pill").innerText()).match(/(\d+)s/)![1]);
  await page.clock.fastForward((seconds - 5) * 1000);
  await expect.poll(() => calls).toBe(2);
  await expect(img).not.toHaveAttribute("src", initial!);
  await page.clock.fastForward(310000);
  await expect(page.getByText(/Pass unavailable/)).toBeVisible();
  await expect(img).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Download offline FairPass" })).toBeDisabled();
  await expect(offline.locator("img")).toBeHidden();
  await expect(offline.getByText(/Pass expired/)).toBeVisible();
  await offline.close();
});

test("camera attaches to a mounted video, reads a pass and stops its stream", async ({ page }) => {
  await page.addInitScript(() => {
    const canvas = document.createElement("canvas");
    const stream = canvas.captureStream();
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: async () => stream });
    HTMLVideoElement.prototype.play = async () => {};
    Object.defineProperty(window, "BarcodeDetector", {
      value: class {
        async detect(video: HTMLVideoElement) {
          if (!video.isConnected || video.srcObject !== stream) return [];
          return [{ rawValue: "FP1.test.scan" }];
        }
      }
    });
    Object.defineProperty(window, "cameraStream", { value: stream });
  });
  await home(page);
  await navigate(page, "Venue Ops");
  await page.getByText("Gate Scanner (Staff)", { exact: true }).click();
  await page.getByRole("button", { name: "Start Camera" }).click();
  await expect(page.locator("textarea")).toHaveValue("FP1.test.scan");
  await expect(page.locator("video")).toHaveCount(0);
  expect(await page.evaluate(() => (window as Window & { cameraStream?: MediaStream }).cameraStream?.active)).toBe(false);
});

test.describe("shared scanner", () => {
  test.use({ baseURL: "http://127.0.0.1:3436" });

  test("scanner isolates operators, events and gates while retaining rejected records", async ({ page }) => {
    await home(page);
    const wallet: Wallet = await (await page.request.get(api + "/wallet")).json();
    const { events }: { events: EventRecord[] } = await (await page.request.get(api + "/events")).json();
    const byName = (name: string) => events.find((event) => event.name.includes(name))!.id;
    const first = byName("Brooklyn");
    const second = byName("Tokyo");
    const tokens: { event: string; token: string; id: string }[] = [];
    for (const seat of wallet.tickets.filter((ticket) => [first, second].includes(ticket.eventId))) {
      const res = await page.request.post(api + "/tickets/" + seat.id + "/fairpass", { data: { bypassDelayForDemo: true } });
      tokens.push({ event: seat.eventId, token: (await res.json()).token, id: seat.id });
    }
    const scanner = async () => {
      await navigate(page, "Venue Ops");
      await page.getByText("Gate Scanner (Staff)", { exact: true }).click();
    };
    await scanner();
    await page.getByRole("button", { name: "Gate staff", exact: true }).click();
    await expect(page.locator(".nav-avatar-btn")).toContainText("Turnstile");
    await page.getByLabel("Gate ID").fill("EAST-02");
    const select = page.locator(".field-select");
    const input = page.locator("textarea");
    const queue = page.getByRole("button", { name: "Queue Offline" });
    const verify = page.getByRole("button", { name: /1. Offline Verify/ });
    for (const pass of tokens) {
      await select.selectOption(pass.event);
      await expect(page.getByText("Ed25519 public key")).toBeVisible();
      await input.fill(pass.token);
      await verify.click();
      await expect(queue).toBeEnabled();
      await input.fill("different");
      await expect(queue).toBeDisabled();
      await input.fill(pass.token);
      await verify.click();
      await queue.click();
      await expect(queue).toBeDisabled();
      await expect(input).toHaveValue("");
    }
    await page.reload();
    await scanner();
    await expect(page.getByLabel("Gate ID")).toHaveValue("EAST-02");
    await select.selectOption(second);
    await expect(page.getByText("Sync 1 Offline Scans")).toBeVisible();
    await select.selectOption(first);
    const batch = tokens.filter((x) => x.event === first);
    await page.route("**/gate/sync-batch", (route) => route.fulfill({
      json: { syncedCount: 1, rejectedCount: 1, conflictCount: 0, results: [
        { status: "SYNCED", ticketId: batch[0].id }, { status: "REJECTED", reasonCode: "TOKEN_EXPIRED" }
      ] }
    }));
    const submitted = page.waitForRequest("**/gate/sync-batch");
    await page.getByText("Sync 2 Offline Scans").click();
    expect((await submitted).postDataJSON().scans.every((scan: { gateId: string }) => scan.gateId === "EAST-02")).toBe(true);
    expect((await submitted).postDataJSON().scans.map((s: { token: string }) => s.token)).toEqual(batch.map((s) => s.token));
    await expect(page.locator(".ops-grid-2").getByRole("alert")).toContainText("TOKEN_EXPIRED");
    await expect(page.getByText("Sync 1 Offline Scans")).toBeVisible();
    await select.selectOption(second);
    await expect(page.getByText("Sync 1 Offline Scans")).toBeVisible();
    await expect(page.locator(".ops-grid-2").getByRole("alert")).toHaveCount(0);
    await page.unroute("**/gate/sync-batch");
    await page.getByText("Sync 1 Offline Scans").click();
    await expect(page.getByText("Sync 1 Offline Scans")).toHaveCount(0);
    await expect(page.getByText("Checked in: 1")).toBeVisible();
    await select.selectOption(first);
    await expect(page.locator(".ops-grid-2").getByRole("alert")).toContainText("TOKEN_EXPIRED");
    const gate = page.getByLabel("Gate ID");
    const sync = page.getByText("Sync 1 Offline Scans");
    const conflict = page.locator(".ops-grid-2").getByRole("alert");
    await gate.fill("WEST-03");
    await expect(sync).toHaveCount(0);
    await expect(conflict).toHaveCount(0);
    await gate.fill("EAST-02");
    await expect(conflict).toContainText("TOKEN_EXPIRED");
    await input.fill("previous operator");
    await page.getByRole("button", { name: "Organizer", exact: true }).click();
    await expect(gate).toHaveValue("GATE-1");
    await expect(input).toHaveValue("");
    await gate.fill("EAST-02");
    await expect(page.getByText("Ed25519 public key")).toBeVisible();
    await expect(sync).toHaveCount(0);
    await expect(conflict).toHaveCount(0);
    await page.getByRole("button", { name: "Gate staff", exact: true }).click();
    await expect(conflict).toContainText("TOKEN_EXPIRED");
    await expect(sync).toBeVisible();
    expect(await page.evaluate(() => Object.values(localStorage).some(value => value.includes("FP1.")))).toBe(false);

    // The response belongs to a previous scanner session even when the same
    // employee reopens the same gate before the request finishes.
    let release!: () => void;
    const pause = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/gate/sync-batch", async route => {
      await pause;
      await route.fulfill({ json: {
        syncedCount: 1, rejectedCount: 0, conflictCount: 0,
        results: [{ status: "SYNCED", ticketId: batch[1].id, gateId: "EAST-02" }]
      } });
    }, { times: 1 });
    const delayed = page.waitForRequest("**/gate/sync-batch");
    try {
      await sync.click();
      await delayed;
      await navigate(page, "Tickets");
      await expect(input).toHaveCount(0);
      await scanner();
      await expect(conflict).toContainText("TOKEN_EXPIRED");
    } finally {
      release();
    }
    await expect(sync).toBeEnabled();
    await expect(conflict).toContainText("TOKEN_EXPIRED");

    // No operator can silently adopt a v1 queue with no ownership information.
    await page.evaluate(() => localStorage.setItem("fairfirst.gate.v1", JSON.stringify([{ ticketId: "unscoped" }])));
    await page.reload();
    await scanner();
    await expect(page.getByText(/Older scans have no recorded operator/)).toBeVisible();
    await expect(page.getByRole("button", { name: /Commit Entry/ })).toBeDisabled();
    expect(await page.evaluate(() => localStorage.getItem("fairfirst.gate.v1"))).toBe('[{"ticketId":"unscoped"}]');
  });
});

test("mobile checkout localizes region, quantity, status and controls in all five languages", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await home(page);
  await page.locator(".mobile-bottom-nav").getByText("Marketplace").click();
  for (const [locale, region, ticket, lottery] of [
    ["fr", "Japon", "billet", "Tirage au sort"], ["de", "Japan", "Ticket", "Verlosung"],
    ["ja", "日本", "枚", "抽選"], ["zh-TW", "日本", "張票", "抽籤"], ["en", "Japan", "ticket", "Lottery"]
  ]) {
    await page.locator(".lang-select").selectOption(locale);
    await expect(page.locator("html")).toHaveAttribute("lang", locale);
    await expect(page.locator(".region-chips")).toContainText(region);
    await page.getByRole("button", { name: /Tokyo Budokan/ }).click();
    await expect(page.locator(".floating-count-badge")).toContainText(ticket);
    await expect(page.locator(".selection-white-card")).toContainText(lottery);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    if (locale === "zh-TW") await page.screenshot({ path: info.outputPath("mobile.png") });
    await page.locator(".stepper-subbar button").first().click();
  }
});

async function scanWalletWithFallback(page: Page, nativeFailure: boolean) {
  await home(page);
  await navigate(page, "Tickets");
  const qr = page.locator(".qr-security-box img");
  await expect(qr).toBeVisible();
  await qr.evaluate((element: HTMLImageElement, fail: boolean) => {
    const canvas = document.createElement("canvas");
    canvas.width = element.naturalWidth;
    canvas.height = element.naturalHeight;
    const context = canvas.getContext("2d")!;
    const drawFrame = () => context.drawImage(element, 0, 0);
    drawFrame();
    const stats = { detections: 0, openings: 0, stream: null as MediaStream | null };
    Object.defineProperty(window, "cameraStats", { value: stats });
    Object.defineProperty(window, "BarcodeDetector", {
      value: fail ? class {
        async detect() {
          stats.detections++;
          if (stats.detections === 1) return [];
          throw new DOMException("Cannot detect from video", "NotSupportedError");
        }
      } : undefined
    });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: async () => {
      const stream = canvas.captureStream(10);
      stats.openings++;
      stats.stream = stream;
      const timer = window.setInterval(() => {
        if (stream.active) drawFrame();
        else window.clearInterval(timer);
      }, 100);
      return stream;
    } });
  }, nativeFailure);
  await navigate(page, "Venue Ops");
  await page.getByText("Gate Scanner (Staff)", { exact: true }).click();
  const input = page.locator("textarea");
  const token = await input.inputValue();
  expect(token).toMatch(/^FP1\./);
  await input.fill("");
  await page.getByRole("button", { name: "Start Camera" }).click();
  await expect(input).toHaveValue(token);
  return { input, token };
}

test("fallback camera keeps the same stream when native detection fails at runtime", async ({ page }) => {
  await scanWalletWithFallback(page, true);
  await expect(page.locator("video")).toHaveCount(0);
  const result = await page.evaluate(() => {
    const { detections, openings, stream } = (window as Window & {
      cameraStats?: { detections: number; openings: number; stream: MediaStream };
    }).cameraStats!;
    return { detections, openings, active: stream.active };
  });
  expect(result).toEqual({ detections: 2, openings: 1, active: false });
});

test("fallback camera decodes a genuine FairPass QR without a native detector", async ({ page }) => {
  const { input, token } = await scanWalletWithFallback(page, false);
  await page.getByRole("button", { name: /1. Offline Verify/ }).click();
  await expect(page.getByText(/Verified locally\. Entry pending/)).toBeVisible();
  const commit = page.getByRole("button", { name: /Commit Entry/ });
  await expect(commit).toBeDisabled();
  await expect(page.getByRole("button", { name: "Queue Offline" })).toBeDisabled();
  await page.getByRole("button", { name: "Gate staff", exact: true }).click();
  await expect(page.locator(".nav-avatar-btn")).toContainText("Turnstile");
  await page.getByLabel("Gate ID").fill("NORTH-03");
  await expect(input).toHaveValue("");
  await page.getByRole("button", { name: "Start Camera" }).click();
  await expect(input).toHaveValue(token);
  const recorded = page.waitForResponse("**/gate/checkin");
  await commit.click();
  expect(await (await recorded).json()).toMatchObject({ admitted: true, receipt: { gateId: "NORTH-03" } });
  await expect(page.locator(".ops-grid-2").getByRole("status")).toContainText("NORTH-03");
  await expect(input).toHaveValue("");
  await input.fill(token);
  await expect(page.locator(".ops-grid-2").getByRole("status")).toHaveCount(0);
  const duplicate = page.waitForResponse("**/gate/checkin");
  await commit.click();
  expect((await duplicate).status()).toBe(409);
  await expect(page.getByRole("status")).toContainText("DUPLICATE_SCAN");
  // Chromium logs the expected refusal as a failed resource. Keep any other errors.
  const messages = errors.get(page)!;
  const refusal = messages.indexOf("Failed to load resource: the server responded with a status of 409 (Conflict)");
  if (refusal >= 0) messages.splice(refusal, 1);
  await expect(page.getByText(/Ticket admitted/)).toHaveCount(0);
});
