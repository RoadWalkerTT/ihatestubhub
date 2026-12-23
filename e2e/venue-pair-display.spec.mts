import { test, expect } from "@playwright/test";
import { venuePairConsole } from "../scripts/venue-pair-console.mjs";

test.use({ screenshot: "off", video: "off", trace: "off" });

test("only the supervisor can review the duplicate and finish after both phones retire", async ({ browser }) => {
  const lane = (gateId: string) => ({
    gateId, paired: false, reports: 0, pending: 0, conflicts: 0, reviewed: 0, retired: 0
  });
  const a = lane("A"), b = lane("B");
  const state = {
    lanes: [a, b], admitted: 0, receipts: 0, offline: 0, lane: null as string | null,
    pending: 0, conflicts: 0, reviewed: 0, canReview: false, ready: false
  };
  let issued = 0, reviews = 0, finishes = 0;
  const offers = new Map<string, number>();
  const panel = await venuePairConsole({
    fixture: { pass: async (index: number) => {
      expect(index).toBe(2);
      return "synthetic-ticket-" + ++issued;
    } },
    gateway: {
      pairingUrl: (id: string) => {
        const version = (offers.get(id) ?? 0) + 1;
        offers.set(id, version);
        return "https://venue.example.invalid/pair#test-" + id + version;
      },
      state: async () => state,
      review: async () => {
        reviews++;
        state.canReview = false;
        state.reviewed = a.reviewed = 1;
        return 1;
      }
    },
    deadline: Date.now() + 120000,
    onFinish: () => { finishes++; }
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const get = (path: string) => context.request.get(panel.origin + path);
  const submit = (action: string, origin = panel.origin, header = action) =>
    context.request.post(panel.origin + "/" + action, { headers: { origin, "x-venue": header } });
  try {
    for (const path of ["/", "/state", "/pair/A.png", "/pair/B.png", "/pass.png"])
      expect((await get(path)).status()).toBe(404);
    expect((await submit("review")).status()).toBe(404);
    await context.addCookies([panel.cookie]);
    const page = await context.newPage();
    await page.clock.install();
    await page.goto(panel.origin);
    const images = page.getByRole("img");
    await expect(images).toHaveCount(2);
    const left = await images.first().boundingBox();
    const right = await images.last().boundingBox();
    expect(left!.x + left!.width).toBeLessThan(right!.x);
    expect(right!.y + right!.height).toBeLessThanOrEqual(720);
    // Both images must reach the server again while the originals are on screen.
    const previous = await images.evaluateAll(nodes => nodes.map(node => node.getAttribute("src")));
    await page.clock.fastForward(8200);
    await expect.poll(() => ["A", "B"].map(id => offers.get(id))).toEqual([2, 2]);
    for (const src of previous) await expect(page.locator('img[src="' + src + '"]')).toHaveCount(0);
    for (const path of ["/pair/A.png?bad=1", "/pair/A.png?v=1&bad=1", "/state?v=1"])
      expect((await get(path)).status()).toBe(404);
    const [imgA, imgB] = await Promise.all([get("/pair/A.png"), get("/pair/B.png")]);
    expect((await imgA.body()).equals(await imgB.body())).toBe(false);
    a.paired = true;
    await expect(images).toHaveCount(1);
    await expect(images).toHaveAttribute("src", /^\/pair\/B\.png\?v=\d+$/);
    expect((await get("/pair/A.png")).status()).toBe(404);
    expect((await get("/pass.png")).status()).toBe(404);
    b.paired = true;
    a.reports = b.reports = 1;
    await expect(images).toHaveAttribute("src", /^\/pass\.png\?v=\d+$/);
    expect((await images.boundingBox())!.width).toBeGreaterThan(350);
    expect((await get("/pair/B.png")).status()).toBe(404);
    expect((await get("/pass.png")).status()).toBe(200);
    expect(issued).toBe(1);
    const review = page.getByRole("button", { name: "確認拒絕重複驗票" });
    await expect(review).toBeHidden();
    expect((await submit("review")).status()).toBe(409);
    Object.assign(state, { lane: "B", admitted: 1, offline: 1, receipts: 1 });
    await expect(images).toHaveCount(0);
    expect((await get("/pass.png")).status()).toBe(404);
    state.pending = state.conflicts = a.conflicts = a.pending = 1;
    state.canReview = true;
    await expect(page.getByText("閘口 B 已入場")).toBeVisible();
    await expect(page.getByText("閘口 A · DUPLICATE_SCAN")).toBeVisible();
    expect((await submit("review", "https://other.example.invalid")).status()).toBe(403);
    expect((await submit("review", panel.origin, "finish")).status()).toBe(403);
    expect(reviews).toBe(0);
    await review.click();
    await expect(review).toBeHidden();
    expect(reviews).toBe(1);
    expect((await submit("review")).status()).toBe(409);
    const finish = page.getByRole("button", { name: /Finish/ });
    await expect(finish).toBeDisabled();
    state.pending = state.conflicts = a.conflicts = a.pending = 0;
    b.retired = 1;
    await expect(page.getByRole("heading", { name: /停用兩部/ })).toBeVisible();
    expect((await submit("finish")).status()).toBe(409);
    a.retired = 1;
    state.ready = true;
    await expect(finish).toBeEnabled();
    await finish.click();
    await expect.poll(() => finishes).toBe(1);
    expect((await submit("finish")).status()).toBe(409);
    expect((await get("/pass.png")).status()).toBe(410);
    expect(finishes).toBe(1);
  } finally {
    await context.close();
    panel.close();
  }
});
