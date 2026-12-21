import { expect, type Browser, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { getRequestListener } from "@hono/node-server";
import { createApp } from "../apps/api/dist/app.js";
import { createDatabase } from "../apps/api/dist/db/client.js";
import { directSales, orders, tickets } from "../apps/api/dist/db/schema.js";
import { DefaultIdentityAdapter } from "../apps/api/dist/adapters/identity.js";
import { signStripeWebhookPayload } from "../apps/api/dist/services/webhook.service.js";
import { checkoutFixture } from "./checkout-fixture.mts";
import { httpsSite } from "./loopback.mts";

export function outcome(elapsedMs: number | null, paid: boolean, correct: boolean) {
  if (!paid || elapsedMs === null) return "incomplete";
  if (!correct) return "incorrect";
  return elapsedMs <= 180_000 ? "within-target" : "over-target";
}

type Driver = (page: Page, inbox: Page) => Promise<void>;
const host = "127.0.0.1";

// No public network access, real addresses or provider accounts. One new company
// database, simulated inbox, browser profile and checkout ledger per attempt.
export async function withFanSite<T>(browser: Browser, width: number, run: (site: {
  page: Page; origin: string; inbox: Page; provider: ReturnType<typeof checkoutFixture>;
  store: Awaited<ReturnType<typeof createDatabase>>; eventId: string; tierId: string; confirm: () => Promise<void>;
}) => Promise<T>) {
  const previous = process.env.NODE_ENV;
  const server = httpsSite();
  const backend = createServer();
  const store = await createDatabase();
  const context = await browser.newContext({
    ignoreHTTPSErrors: true, serviceWorkers: "block", viewport: { width, height: 844 }
  });
  try {
    process.env.NODE_ENV = "production";
    server.listen(0, host);
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing loopback port");
    const origin = "https://" + host + ":" + address.port;
    const provider = checkoutFixture(origin, [2500, 5000, 7500, 3000, 6000, 9000, 12000]);
    const secret = randomUUID();
    const inbox = await context.newPage();
    const page = await context.newPage();
    const failures: string[] = [];
    page.on("pageerror", err => failures.push(err.name));
    page.on("console", msg => {
      if (msg.type() === "error" && !msg.text().startsWith("Failed to load resource:")) failures.push(msg.type());
    });
    await context.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin === origin) return route.continue();
      if (url.origin === "https://fonts.googleapis.com")
        return route.fulfill({ contentType: "text/css", body: "" });
      return route.abort();
    });
    const addressForTest = "guest@example.invalid";
    let code = "";
    await inbox.route(origin + "/task", route => route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><title>Trial inbox</title><main style="font:18px/1.5 system-ui;margin:2em">
        <h1>Match day</h1><p>Buy one East Stand ticket for the Cup final. Find it in your wallet.
        Use only this trial email. The payment page is simulated. Return to this tab to report help and finish.</p>
        <strong>${addressForTest}</strong><p>Inbox</p><strong id="code">${code}</strong>
        <p><button id="start" onclick="this.hidden=true">Start trial</button></p>
        <label><input type="checkbox" id="help">I received help</label>
        <p><button id="stop" onclick="this.hidden=true">Finish or give up</button></p></main>`
    }));
    await inbox.goto(origin + "/task");
    const { app, services } = createApp({
      db: store.db, webhookSecret: secret, paymentAdapter: provider.adapter,
      identityAdapter: new DefaultIdentityAdapter(randomUUID()),
      deliverCode: async (email, value) => {
        if (email !== addressForTest) throw new Error("Use the trial inbox.");
        code = value;
        await inbox.locator("#code").evaluate((el, text) => { el.textContent = text; }, value);
      }
    });
    const { event, tiers } = await services.ticketing.createEvent({
      slug: "cup-final", name: "Cup final", city: "Hong Kong", venueName: "Harbour Stadium",
      startsAt: new Date(Date.now() + 7 * 86400000), timeZone: "Asia/Hong_Kong", allocation: "DIRECT",
      currency: "USD", policyConfig: { identityVerificationLevel: "EMAIL_ONLY", maxTicketsPerIdentity: 4 },
      tiers: [
        { name: "West Stand", faceValueCents: 3000, totalCapacity: 4 },
        { name: "East Stand", faceValueCents: 2500, totalCapacity: 3 }
      ]
    });
    backend.on("request", getRequestListener(app.fetch));
    backend.listen(4431, host);
    await once(backend, "listening");
    const confirm = async () => {
      const body = provider.complete();
      const response = await app.request("/webhooks/stripe", {
        method: "POST", body, headers: { "stripe-signature": signStripeWebhookPayload(body, secret) }
      });
      expect(response.status).toBe(200);
    };
    await page.route(provider.url, route => route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><title>Simulated checkout</title>
        <main style="font:18px/2 system-ui;margin:2em"><h2>Test payment</h2>
        <a href="${provider.cancel}">Cancel</a><br><a href="${provider.success}">Return without paying</a><br>
        <a href="${provider.url}/pay">Pay $${(provider.amount / 100).toFixed(2)}</a></main>`
    }));
    await page.route(provider.url + "/pay", async route => {
      await confirm();
      await route.fulfill({ status: 303, headers: { location: provider.success } });
    });
    expect((await (await page.request.get(origin + "/api-proxy/api/auth/session")).json()).identity).toBeNull();
    const result = await run({ page, origin, inbox, provider, store, eventId: event.id, tierId: tiers[1]!.id, confirm });
    expect(failures).toEqual([]);
    return result;
  } finally {
    await context.close();
    for (const listener of [server, backend]) {
      listener.close();
      listener.closeAllConnections();
    }
    await store.close();
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
}

export async function fanTrial(browser: Browser, width: number, drive?: Driver) {
  return withFanSite(browser, width, async ({ page, inbox, origin, provider, store, eventId, tierId, confirm }) => {
    await inbox.bringToFront();
    if (drive) await inbox.locator("#start").click();
    await inbox.locator("#start").waitFor({ state: "hidden", timeout: 240_000 });
    await page.bringToFront();
    await page.goto(origin + "/events/cup-final", { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "Cup final" }).waitFor();
    const start = performance.now();
    const times: Record<string, number> = {};
    let inboxRequested = 0;
    let checkoutRequested = 0;
    let waitingMs = 0;
    page.on("request", request => {
      const path = new URL(request.url()).pathname;
      if (path.endsWith("/auth/fan/request")) inboxRequested = elapsed();
      if (path.endsWith("/purchase")) checkoutRequested = elapsed();
    });
    const elapsed = () => Math.ceil(performance.now() - start);
    page.on("response", response => {
      const path = new URL(response.url()).pathname;
      if (path.endsWith("/auth/fan/request")) {
        times.inbox = elapsed();
        waitingMs += times.inbox - inboxRequested;
      }
      if (path.endsWith("/otp/verify") && response.ok()) times.signedIn = elapsed();
      if (path.endsWith("/purchase") && response.ok()) {
        times.checkout = elapsed();
        waitingMs += times.checkout - checkoutRequested;
      }
    });
    const card = page.locator(".gameday-pass-card");
    // Time stays outside the browser through retries, checkout redirects and reloads.
    const visible = card.waitFor({ state: "visible", timeout: 600_000 }).then(elapsed, () => null);
    if (drive) await drive(page, inbox);
    const stop = inbox.locator("#stop").waitFor({ state: "hidden", timeout: 600_000 }).then(() => null, () => null);
    const elapsedMs = await Promise.race([visible, stop]);
    const [sales, payments, issued] = await Promise.all([
      store.db.select().from(directSales), store.db.select().from(orders), store.db.select().from(tickets)
    ]);
    const paid = payments.length === 1 && payments[0]?.status === "PAID" &&
      sales.some(sale => sale.status === "PAID" && sale.orderId === payments[0].id);
    const correct = elapsedMs !== null && issued.length === 1 && issued[0]?.status === "ACTIVE" &&
      issued[0].eventId === eventId && issued[0].tierId === tierId && issued[0].orderId === payments[0]?.id &&
      (await card.innerText()).includes(issued[0].seatLabel) && (await card.innerText()).includes("Cup final");
    const result = outcome(elapsedMs, paid, correct);
    if (!drive && elapsedMs !== null) {
      await inbox.bringToFront();
      await stop;
    }
    const assisted = await inbox.locator("#help").isChecked();
    console.log("Fan trial", JSON.stringify({ mode: drive ? "scripted" : "participant",
      services: "simulated", width, times, waitingMs, elapsedMs, result, assisted }));
    if (drive && elapsedMs !== null && correct) {
      expect(provider.creations).toBe(1);
      await confirm();
      expect(await store.db.select().from(tickets)).toHaveLength(1);
      expect(await store.db.select().from(orders)).toHaveLength(1);
      await expect(card).toContainText("QR available from");
      await page.getByRole("button", { name: "View ticket", exact: true }).click();
      await expect(card).toBeInViewport();
      if (process.env.FAN_SCREENSHOTS) await page.screenshot({ path: process.env.FAN_SCREENSHOTS + "/wallet-" + width + ".png" });
    }
    return result;
  });
}
