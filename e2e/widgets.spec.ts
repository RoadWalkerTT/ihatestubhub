import { expect, test, type Page } from "@playwright/test";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import type { FairTicketsSDK } from "../apps/web/public/tickets";

const tickets = "http://127.0.0.1:3417";
const branded = "http://127.0.0.1:3418";
const disabled = "http://127.0.0.1:3421";
// Use a real second origin for the host page so browser network restrictions,
// iframe sizing, cookie handling and CORS are all exercised.
const sample = readFileSync("examples/tickets.html", "utf8");
const partner = createServer((req, res) => {
  const origin = req.url === "/branded" ? branded : tickets;
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(sample.replaceAll("http://localhost:3000", origin));
});
test.beforeAll(async () => {
  await new Promise<void>(resolve => partner.listen(0, "127.0.0.1", resolve));
});
test.afterAll(async () => {
  await new Promise<void>(resolve => partner.close(() => resolve()));
});
const savannah = "banana-ball-savannah-2026";
const tokyo = "tokyo-budokan-fair-live-2026";

async function openPartner(page: Page, origin = tickets) {
  const address = partner.address();
  if (!address || typeof address === "string") throw new Error("Missing partner server");
  await page.goto(`http://localhost:${address.port}/${origin === branded ? "branded" : ""}`);
  await expect(page.locator("iframe")).toHaveCount(1);
}

test.beforeEach(async ({ context }) => {
  await context.route("https://fonts.**/*", route => route.fulfill({ body: "", contentType: "text/css" }));
  await context.route("**/branding/*.png", route => route.fulfill({
    path: "docs/assets/01-consumer-home.png", contentType: "image/png"
  }));
});

test("external site resizes the list and opens the chosen event in first-party checkout", async ({ page }) => {
  const calls: string[] = [];
  page.on("request", req => calls.push(req.url()));
  await openPartner(page);
  const frame = page.frameLocator("iframe");
  await expect(frame.getByRole("link")).toHaveCount(3);
  await expect(frame.getByRole("link").first()).toContainText("$35.00");
  const iframe = page.locator("iframe");
  await expect(iframe).not.toHaveAttribute("height", "480");
  const desktopHeight = Number(await iframe.getAttribute("height"));
  await page.setViewportSize({ width: 375, height: 740 });
  await expect.poll(async () => Number(await iframe.getAttribute("height"))).toBeGreaterThan(desktopHeight);
  const widget = frame.getByRole("main");
  expect(await widget.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(calls.filter(url => url.includes("/api-proxy/"))).toEqual([]);

  const opened = page.waitForEvent("popup");
  await frame.getByRole("link", { name: /Brooklyn/ }).click();
  const checkout = await opened;
  await expect(checkout).toHaveURL(tickets + "/?event=nyc-fair-arena-2026&locale=en");
  await expect(checkout.locator(".selection-white-card")).toContainText("Brooklyn");
  expect(await checkout.evaluate(() => window.opener === null)).toBe(true);
  await checkout.reload();
  await expect(checkout.getByRole("heading", { name: /Brooklyn/ })).toBeVisible();
  await checkout.getByRole("button", { name: "Continue" }).click();
  await expect(checkout.locator(".selection-white-card")).toContainText("$60.00");
  await checkout.locator(".stepper-subbar button").first().click();
  await checkout.locator(".stepper-subbar button").first().click();
  await expect(checkout).toHaveURL(tickets + "/");
  await expect(checkout.locator(".market-hero")).toBeVisible();
});

test("SDK reads the anonymous catalog, supports single-event and button layouts and cleans up", async ({ page }) => {
  await openPartner(page);
  const result = await page.evaluate(async slug => {
    const sdk: FairTicketsSDK = window.FairTickets;
    const [event] = await sdk.listEvents({ event: slug, locale: "ja" });
    sdk.mount("main", { event: slug, locale: "ja", title: "Live" });
    return event;
  }, tokyo);
  if (!result) throw new Error("Expected one catalog event.");
  expect(result).toMatchObject({
    slug: tokyo, entry: "lottery", priceFromMinor: 8800, currency: "JPY", decimals: 0,
    url: tickets + "/?event=" + tokyo + "&locale=ja"
  });
  const frame = page.frameLocator("iframe");
  await expect(frame.getByRole("link")).toHaveCount(1);
  await expect(frame.getByRole("link")).toContainText("8,800");
  await expect(frame.getByRole("link")).toHaveAttribute("href", result.url.slice(tickets.length));
  await expect(frame.getByRole("main")).toHaveAttribute("lang", "ja");
  await page.evaluate(slug => {
    const instance = window.FairTickets.mount("main", { event: slug, layout: "button", title: "Buy tickets" });
    document.addEventListener("cleanup", instance.destroy, { once: true });
  }, savannah);
  await expect(page.locator("iframe")).toHaveAttribute("title", "Buy tickets");
  await expect(frame.getByRole("link")).toContainText("Savannah");
  await expect(frame.getByRole("list")).toHaveCount(0);
  await page.evaluate(() => document.dispatchEvent(new Event("cleanup")));
  await expect(page.locator("iframe")).toHaveCount(0);
});

test("only the public fields cross origins and disabled features stay hidden", async ({ request, page }) => {
  const response = await request.get(branded + "/embed/v1/events");
  expect(response.status()).toBe(200);
  expect(response.headers()["access-control-allow-origin"]).toBe("*");
  expect(response.headers()["access-control-allow-credentials"]).toBeUndefined();
  expect(response.headers()["set-cookie"]).toBeUndefined();
  const { events } = await response.json();
  expect(events).toHaveLength(1);
  expect(Object.keys(events[0]).sort()).toEqual([
    "artwork", "city", "currency", "decimals", "entry", "name", "priceFromMinor", "slug", "startsAt", "venueName"
  ]);
  expect(events[0]).toMatchObject({ slug: savannah, artwork: "/branding/show.png", entry: "waitlist" });
  const home = await request.get(branded);
  expect(home.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
  await openPartner(page, branded);
  const frame = page.frameLocator("iframe");
  await expect(frame.getByRole("heading", { level: 1 })).toContainText("Événements à venir");
  await expect(frame.getByRole("link")).toHaveCount(1);
  await expect(frame.getByRole("link")).toContainText("Liste d’attente");
  await expect(frame.locator("header")).toHaveCSS("background-color", "rgb(16, 62, 66)");
  await page.goto(branded + "/?event=" + tokyo);
  await expect(page.getByRole("status")).toContainText("indisponible");
  await expect(page.locator(".selection-white-card")).toHaveCount(0);
  expect(await (await request.get(disabled + "/embed/v1/events")).json()).toEqual({ events: [] });
  await page.goto(disabled + "/embed?event=" + savannah);
  await expect(page.getByRole("status")).toHaveText("This event is unavailable.");
  await expect(page.getByRole("link")).toHaveCount(0);
  await page.goto(disabled + "/?event=" + savannah);
  await expect(page.locator(".home-hero")).toBeVisible();
  await expect(page.locator(".selection-white-card")).toHaveCount(0);
});

test("bad filters fail closed and event slugs cannot control the destination", async ({ page, request }) => {
  for (const filter of ["limit=0", "limit=21", "limit=1.5", "offset=-1", "event=", "event=one&event=two"]) {
    expect((await request.get("/embed/v1/events?" + filter)).status()).toBe(400);
  }
  await page.goto("/embed?layout=button");
  await expect(page.getByRole("status")).toHaveText("This event is unavailable.");
  await openPartner(page);
  const names = await page.evaluate(async () =>
    (await window.FairTickets.listEvents({ offset: 1, limit: 2 })).map(event => event.slug)
  );
  expect(names).toEqual(["nyc-fair-arena-2026", "paris-accor-fair-night-2026"]);
  const slug = "https://example.invalid/?locale=de&next=/other";
  const url = new URL(await page.evaluate(value => window.FairTickets.eventUrl(value), slug));
  expect(url.origin).toBe(tickets);
  expect(url.searchParams.get("event")).toBe(slug);
  expect(url.searchParams.has("next")).toBe(false);
  await expect(page.evaluate(() => window.FairTickets.listEvents({ limit: 100 }))).rejects.toThrow(/limit/);
  await page.goto("/embed?event=unknown&locale=constructor");
  await expect(page.getByRole("status")).toHaveText("This event is unavailable.");
});
