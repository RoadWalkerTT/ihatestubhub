import { errors, expect, type Browser, type BrowserContext, type Page, type Request, type Response } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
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
import { LOCALES } from "../apps/web/src/lib/i18n";

export function outcome(elapsedMs: number | null, paid: boolean, correct: boolean) {
  if (!paid || elapsedMs === null) return "incomplete";
  if (!correct) return "incorrect";
  return elapsedMs <= 180_000 ? "within-target" : "over-target";
}

type Driver = (page: Page, inbox: Page) => Promise<void>;
const host = "127.0.0.1";
const timeout = 10 * 60_000;
type FanSite = {
  page: Page; origin: string; inbox: Page; provider: ReturnType<typeof checkoutFixture>;
  store: Awaited<ReturnType<typeof createDatabase>>; eventId: string; tierId: string;
  confirm: (url?: string) => Promise<void>;
};

// No public network access, real addresses or provider accounts. One new company
// database, simulated inbox, browser profile and checkout ledger per attempt.
export async function withFanSite<T>(browser: Browser, width: number, run: (site: FanSite) => Promise<T>) {
  const previous = process.env.NODE_ENV;
  const server = httpsSite();
  const backend = createServer();
  const store = await createDatabase();
  let context: BrowserContext | undefined;
  try {
    context = await browser.newContext({
      ignoreHTTPSErrors: true, serviceWorkers: "block", viewport: { width, height: 844 }
    });
    process.env.NODE_ENV = "production";
    server.listen(0, host);
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing loopback port");
    const origin = "https://" + host + ":" + address.port;
    const provider = checkoutFixture(origin, [2500, 5000, 7500, 3000, 6000, 9000, 12000]);
    const secret = randomUUID();
    const [inbox, page] = await Promise.all([context.newPage(), context.newPage()]);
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
    const brief = readFileSync(new URL("./fan-brief.html", import.meta.url), "utf8");
    await inbox.route(origin + "/task", route => route.fulfill({
      contentType: "text/html",
      headers: { "Cache-Control": "no-store" },
      body: brief.replace("{{CODE}}", code)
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
    const confirm = async (url?: string) => {
      const body = provider.complete(url);
      const response = await app.request("/webhooks/stripe", {
        method: "POST", body, headers: { "stripe-signature": signStripeWebhookPayload(body, secret) }
      });
      expect(response.status).toBe(200);
    };
    await page.route(provider.checkoutRoute, async route => {
      const session = provider.session(route.request().url());
      if (!session || session.expired) return route.fulfill({ status: 410, body: "Checkout unavailable." });
      const zh = await inbox.locator("#language").inputValue() === "zh-TW";
      const title = zh ? "模擬付款" : "Simulated checkout";
      await route.fulfill({
        contentType: "text/html",
        headers: { "Cache-Control": "no-store" },
        body: `<!doctype html><html lang="${zh ? "zh-TW" : "en"}"><meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
          <style>body{background:#f1f6f5;color:#172c2e;font:17px/1.5 system-ui,sans-serif;margin:0}
          main{margin:5vh auto;max-width:26rem;padding:1.5rem;background:white;border-radius:1rem}
          a{display:block;color:#005354;padding:.75rem 0}a:first-of-type{background:#005354;color:white;
          padding:.8rem;text-align:center;border-radius:.5rem;text-decoration:none}</style>
          <main><h1>${title}</h1><p>${zh ? "本機測試，不會扣款。" : "Local trial. No money will be charged."}</p>
          <a href="${session.url}/pay">${zh ? "支付" : "Pay"} $${(session.amount / 100).toFixed(2)}</a>
          <a href="${session.cancel}">${zh ? "取消" : "Cancel"}</a>
          <a href="${session.success}">${zh ? "未付款返回" : "Return without paying"}</a></main></html>`
      });
    });
    await page.route(provider.paymentRoute, async route => {
      const session = provider.session(route.request().url());
      if (!session || session.expired) return route.fulfill({ status: 410, body: "Checkout unavailable." });
      await confirm(session.url);
      await route.fulfill({ status: 303, headers: { location: session.success } });
    });
    expect((await (await page.request.get(origin + "/api-proxy/api/auth/session")).json()).identity).toBeNull();
    const result = await run({ page, origin, inbox, provider, store, eventId: event.id, tierId: tiers[1]!.id, confirm });
    expect(failures).toEqual([]);
    return result;
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
    // A disconnected browser must not strand the API port or the test database.
    const shutdown = await Promise.allSettled([
      ...[server, backend].map(async listener => {
        if (!listener.listening) return;
        const closed = once(listener, "close");
        listener.close();
        listener.closeAllConnections();
        await closed;
      }),
      store.close(),
      context?.close()
    ]);
    for (const result of shutdown) if (result.status === "rejected") throw result.reason;
  }
}

function measureRequests(page: Page, elapsed: () => number) {
  const times: Record<string, number> = {};
  const pending = new Map<Request, { step: string; start: number }>();
  let waitingMs = 0;
  const begin = (request: Request) => {
    if (request.method() !== "POST") return;
    const path = new URL(request.url()).pathname;
    const step = path.endsWith("/auth/fan/request") ? "inbox"
      : path.endsWith("/otp/verify") ? "signedIn" : path.endsWith("/purchase") ? "checkout" : null;
    if (step) pending.set(request, { step, start: elapsed() });
  };
  const finish = (request: Request, ok: boolean) => {
    const item = pending.get(request);
    if (!item) return;
    const end = elapsed();
    pending.delete(request);
    if (ok) times[item.step] ??= end;
    if (item.step !== "signedIn") waitingMs += end - item.start;
  };
  const response = (res: Response) => finish(res.request(), res.ok());
  const failed = (req: Request) => finish(req, false);
  page.on("request", begin);
  page.on("response", response);
  page.on("requestfailed", failed);
  return () => {
    page.off("request", begin);
    page.off("response", response);
    page.off("requestfailed", failed);
    for (const item of pending.values()) if (item.step !== "signedIn") waitingMs += elapsed() - item.start;
    return { times, waitingMs };
  };
}

// A CSS-visible card can be below the fold or in a background tab. Capture
// what the fan can see before switching tabs or giving control back to a driver.
async function observeWallet({ page, store, eventId, tierId }: FanSite, elapsed: () => number) {
  const card = page.locator(".gameday-pass-card");
  await card.waitFor({ state: "visible", timeout });
  const evidence = await page.waitForFunction(() => {
    const pass = document.querySelector(".gameday-pass-card");
    const heading = pass?.querySelector<HTMLElement>(".gameday-pass-cap");
    if (!pass || !heading || document.hidden || !document.hasFocus()) return false;
    const box = heading.getBoundingClientRect();
    if (!box.height || !box.width || box.top < 0 || box.bottom > innerHeight ||
      box.left < 0 || box.right > innerWidth || !heading.contains(
        document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      )) return false;
    return {
      stand: heading.children[0]?.textContent?.trim(),
      event: heading.children[1]?.textContent?.trim(),
      labels: Array.from(pass.querySelectorAll(".pass-meta-row strong"), el => el.textContent?.trim())
    };
  }, undefined, { timeout });
  const shown = await evidence.jsonValue();
  if (!shown) return null;
  const [sales, payments, issued] = await Promise.all([
    store.db.select().from(directSales), store.db.select().from(orders), store.db.select().from(tickets)
  ]);
  const order = payments[0];
  const sale = sales.find(s => s.status === "PAID" && s.orderId === order?.id);
  if (!sale || !order || order.status !== "PAID") return null;
  const ticket = issued[0];
  const correct = payments.length === 1 && issued.length === 1 && ticket.status === "ACTIVE" &&
    sale.eventId === eventId && sale.tierId === tierId && sale.quantity === 1 && sale.currency === "USD" &&
    sale.amountCents === 2500 && sale.amountCents === order.totalChargedCents &&
    sale.paymentIntentId === order.paymentIntentId && sale.identityId === order.identityId &&
    ticket.ownerIdentityId === order.identityId && ticket.eventId === eventId && ticket.tierId === tierId &&
    ticket.orderId === order.id && shown.event === "Cup final" && shown.stand === "East Stand" &&
    shown.labels.includes(ticket.seatLabel);
  return { elapsedMs: elapsed(), correct };
}

async function readFeedback(inbox: Page) {
  try {
    await inbox.locator("#done").waitFor({ state: "visible", timeout });
    const help = await inbox.locator("#review input:checked")
      .evaluateAll(items => items.map(item => (item as HTMLInputElement).value));
    return { help, timedOut: false };
  } catch (error) {
    if (!inbox.isClosed() && !(error instanceof errors.TimeoutError)) throw error;
    return { help: null, timedOut: error instanceof errors.TimeoutError };
  }
}

export async function fanTrial(browser: Browser, width: number, drive?: Driver, language: "en" | "zh-TW" = "en") {
  return withFanSite(browser, width, async site => {
    const { page, inbox, origin, provider, store, confirm } = site;
    await inbox.bringToFront();
    if (drive) {
      await inbox.locator("#language").selectOption(language);
      await inbox.locator("#start").click();
    }
    await inbox.locator("#review").waitFor({ timeout: 240_000 });
    const locale = await inbox.locator("#language").inputValue() === "zh-TW" ? "zh-TW" : "en";
    await page.bringToFront();
    await page.goto(origin + "/events/cup-final?locale=" + locale, { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "Cup final" }).waitFor();

    // The same clock runs across selection, code retries, payment and redirects.
    const start = performance.now();
    const elapsed = () => Math.ceil(performance.now() - start);
    const stopRequests = measureRequests(page, elapsed);
    const feedback = readFeedback(inbox);
    const wallet = observeWallet(site, elapsed).catch(error => {
      if (page.isClosed() || error instanceof errors.TimeoutError) return null;
      throw error;
    });
    const measurement = Promise.race([wallet, feedback.then(() => null)]).then(ticket => ({
      ticket, ...stopRequests()
    }));
    const [{ ticket, times, waitingMs }] = await Promise.all([measurement, drive?.(page, inbox)]);
    if (drive && !inbox.isClosed() && await inbox.locator("#stop").isVisible()) {
      await inbox.locator("#stop").click();
    }
    const { help, timedOut } = await feedback;
    const elapsedMs = ticket?.elapsedMs ?? null;
    const result = outcome(elapsedMs, !!ticket, ticket?.correct ?? false);
    if (drive && ticket?.correct) {
      // Re-delivery must never add another order or wallet ticket.
      await confirm();
      expect(await store.db.select().from(tickets)).toHaveLength(1);
      expect(await store.db.select().from(orders)).toHaveLength(1);
      const card = page.locator(".gameday-pass-card");
      await expect(card).toContainText(LOCALES[locale].qrUnlocksInPrefix);
      if (process.env.FAN_SCREENSHOTS) await page.screenshot({ path: process.env.FAN_SCREENSHOTS + "/wallet-" + width + ".png" });
    }
    const report = {
      mode: drive ? "scripted" : "participant", services: "simulated", width, locale, times, waitingMs, elapsedMs,
      result, timedOut, assisted: help === null ? null : help.length > 0, help, checkoutRequests: provider.creations
    };
    console.log("Fan trial", JSON.stringify(report));
    return report;
  });
}
