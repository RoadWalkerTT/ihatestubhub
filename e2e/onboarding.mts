import {
  errors,
  expect,
  type Browser,
  type BrowserContext,
  type Page,
  type Response
} from "@playwright/test";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { getRequestListener } from "@hono/node-server";
import Stripe from "stripe";
import { createApp } from "../apps/api/dist/app.js";
import { createDatabase } from "../apps/api/dist/db/client.js";
import { DefaultIdentityAdapter } from "../apps/api/dist/adapters/identity.js";
import { StripePaymentAdapter } from "../apps/api/dist/adapters/payment.js";
import { provisionOperator, listAssignments } from "../apps/api/dist/services/staff.service.js";
import type { EventRecord } from "../apps/web/src/lib/api";
import { httpsSite } from "./loopback.mts";

const host = "127.0.0.1";
const api = "/api-proxy/api";
const organizer = "organizer@example.invalid";
const staff = "gate@example.invalid";
const limit = 15 * 60_000;

type Milestones = Partial<
  Record<"signedIn" | "draft" | "website" | "eventCreated" | "publicEvent" | "gate", number>
>;
type Driver = (studio: Page, brief: Page) => Promise<void>;

export function outcome(publicMs: number | undefined, branded: boolean, eventMatchesTask: boolean) {
  if (publicMs === undefined) return "incomplete";
  if (!branded || !eventMatchesTask) return "check site or event details";
  return publicMs < limit ? "under 15 minutes" : "15 minutes or longer";
}

// Inviting staff is a separate task after publication. An unsubmitted
// questionnaire cannot establish that the organizer worked independently.
export function publicationAssistance(help: string[] | null) {
  if (help === null) return "unknown";
  return help.some(item => item !== "gate") ? "assisted" : "independent";
}

// The timer lives outside the website. Reloading, retrying and switching tabs cannot reset it.
function observe(studio: BrowserContext, visitor: Page) {
  const elapsedMs: Milestones = {};
  const started = performance.now();
  const elapsed = () => Math.floor(performance.now() - started);
  let branded = false;
  let firstEventId: string | undefined;
  const invitations = new Map<string, number>();
  let eventMatchesTask = false;
  let checks = Promise.resolve();
  let failed = false;

  async function record(response: Response, path: string, at: number) {
    if (path === "/auth/otp/verify") elapsedMs.signedIn ??= at;
    if (path === "/organizer/staff") {
      invitations.set((await response.json()).id, at);
      return;
    }
    if (path === "/organizer/site") {
      const action = response.request().postDataJSON().action;
      if (action === "save") elapsedMs.draft ??= at;
      if (action !== "publish" && action !== "rollback") return;
      elapsedMs.website ??= at;
    } else if (path === "/events" && !firstEventId) {
      elapsedMs.eventCreated = at;
      firstEventId = (await response.json()).event.id;
    } else return;

    // Staff can create an event from Gate team before publishing the site.
    // Recheck that same first event if the organizer publishes or fixes the site.
    if (!firstEventId || elapsedMs.website === undefined || (branded && elapsedMs.publicEvent !== undefined)) return;

    // A successful POST alone cannot prove that a visitor can find the listing.
    const { published } = await (await visitor.request.get(api + "/site")).json();
    const matchingSite =
      published?.site.title === "Harbor Hall" &&
      /^\/templates\/(music|arts|community)\.svg$/.test(published.home.banner);
    const catalog = await visitor.request.get(api + "/events");
    const events: EventRecord[] = (await catalog.json()).events;
    const event = events.find((item) => item.id === firstEventId);
    if (!event) return;
    eventMatchesTask =
      event.slug === "open-day" &&
      event.name === "Open day" &&
      event.city === "London" &&
      event.venueName === "Harbor Hall" &&
      Date.parse(event.startsAt) > Date.now() &&
      event.policyConfig.jurisdictionCode === "UK" &&
      event.policyConfig.identityVerificationLevel === "EMAIL_ONLY" &&
      event.tiers.length === 1 &&
      event.tiers[0]?.faceValueCents === 0 &&
      event.tiers[0].totalCapacity === 40;
    await visitor.goto("/", { waitUntil: "domcontentloaded" });
    const card = visitor.locator(`.event-poster-card[data-event-slug=${JSON.stringify(event.slug)}]`);
    const title = card.locator(".poster-title").and(visitor.getByText(event.name, { exact: true }));
    try {
      await title.waitFor({ state: "visible", timeout: 10_000 });
      const brand = visitor.locator(".brand-lockup .site-title");
      branded = matchingSite && (await brand.isVisible()) && (await brand.textContent())?.trim() === "Harbor Hall";
      // A later correction must not inherit an earlier, unbranded listing's time.
      if (branded || elapsedMs.publicEvent === undefined) elapsedMs.publicEvent = elapsed();
    } catch (error) {
      if (!(error instanceof errors.TimeoutError)) throw error;
    }
  }

  const onResponse = (response: Response) => {
    if (response.request().method() !== "POST" || !response.ok()) return;
    const path = new URL(response.url()).pathname;
    if (!path.startsWith(api + "/")) return;
    const at = elapsed();
    checks = checks
      .then(() => record(response, path.slice(api.length), at))
      .catch(() => {
        failed = true;
      });
  };
  studio.on("response", onResponse);
  return async () => {
    studio.off("response", onResponse);
    await checks;
    if (failed) throw new Error("Could not verify the trial. Discard this run.");
    return { elapsedMs, firstEventId, branded, eventMatchesTask, invitations };
  };
}

export async function runTrial(
  browser: Browser,
  { width, height, language = "en" }: { width: number; height: number; language?: "en" | "zh-TW" },
  drive?: Driver,
  guestBrowser = browser
) {
  const previous = process.env.NODE_ENV;
  const site = httpsSite();
  const backend = createServer();
  const store = await createDatabase();
  const contexts: BrowserContext[] = [];
  try {
    process.env.NODE_ENV = "production";
    site.listen(0, host);
    await once(site, "listening");
    const address = site.address();
    if (!address || typeof address === "string") throw new Error("Missing loopback port");
    const origin = "https://" + host + ":" + address.port;

    async function profile(owner: Browser) {
      const context = await owner.newContext({
        baseURL: origin,
        ignoreHTTPSErrors: true,
        viewport: { width, height },
        serviceWorkers: "block"
      });
      contexts.push(context);
      await context.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.origin === origin) return route.continue();
        // The blank site's optional web fonts are unavailable in this offline trial.
        if (url.origin === "https://fonts.googleapis.com" && route.request().resourceType() === "stylesheet")
          return route.fulfill({ contentType: "text/css", body: "" });
        return route.abort();
      });
      return context;
    }
    const visitor = await (await profile(guestBrowser)).newPage();
    const workspace = await profile(browser);
    const brief = await workspace.newPage();
    let inboxCode = "";
    let started = false;
    const task = readFileSync(new URL("./trial-brief.html", import.meta.url), "utf8");
    // Keep the inbox local to this tab, even if the participant refreshes it.
    await brief.route("/trial", (route) =>
      route.fulfill({
        contentType: "text/html",
        headers: { "Cache-Control": "no-store" },
        body: task
          .replace("Waiting for a request", inboxCode || "Waiting for a request")
          .replace('id="start"', started ? 'id="start" hidden' : 'id="start"')
          .replace('id="review" hidden', started ? 'id="review"' : 'id="review" hidden')
      })
    );
    let paymentRequests = 0;
    const client = new Stripe(randomUUID(), {
      maxNetworkRetries: 0,
      httpClient: Stripe.createFetchHttpClient(async () => {
        paymentRequests++;
        throw new Error("This free-event trial cannot initiate payments.");
      })
    });
    const { app } = createApp({
      db: store.db,
      demoSandboxMode: false,
      webhookSecret: randomUUID(),
      paymentAdapter: new StripePaymentAdapter(client, origin),
      identityAdapter: new DefaultIdentityAdapter(randomUUID()),
      deliverCode: async (address, code) => {
        if (address !== organizer) throw new Error("Unknown trial inbox");
        inboxCode = code;
        await brief.locator("#code").evaluate((el, value) => {
          el.textContent = value;
        }, code);
      }
    });
    await provisionOperator(store.db, organizer, "ORGANIZER_ADMIN");
    backend.on("request", getRequestListener(app.fetch));
    backend.listen(4431, host);
    await once(backend, "listening");

    expect((await (await visitor.request.get(api + "/events")).json()).events).toHaveLength(0);
    expect((await (await visitor.request.get(api + "/site")).json()).published).toBeNull();
    expect((await (await visitor.request.get(api + "/auth/session")).json()).identity).toBeNull();
    await brief.goto("/trial");
    await brief.bringToFront();
    if (drive) {
      await brief.locator("#language").selectOption(language);
      await brief.locator("#start").click();
    }
    await brief.locator("#review").waitFor({ timeout: 4 * 60_000 });
    started = true;
    const locale = await brief.locator("#language").inputValue();
    await brief.evaluate(value => localStorage.setItem("fairfirst.workspace.locale", value), locale);
    const studio = await workspace.newPage();
    await studio.goto("/organizer", { waitUntil: "domcontentloaded" });
    await studio.locator(".work-login input[type=email]").waitFor();
    const finish = observe(workspace, visitor);
    if (drive) await drive(studio, brief);
    let timedOut = false;
    let help: string[] | null = null;
    try {
      await brief.locator("#done").waitFor({ timeout: 30 * 60_000 });
      help = await brief.locator("#review input:checked")
        .evaluateAll(items => items.map(item => (item as HTMLInputElement).value));
    } catch (error) {
      if (drive || (!brief.isClosed() && !(error instanceof errors.TimeoutError))) throw error;
      timedOut = error instanceof errors.TimeoutError;
    }
    const { elapsedMs, firstEventId, branded, eventMatchesTask, invitations } = await finish();
    const assignments = await listAssignments(store.db);
    const gate = assignments.find(
      (item) =>
        item.eventId === firstEventId && item.email === staff && item.gateId === "WEST-01" && !item.revokedAt
    );
    if (gate) elapsedMs.gate = invitations.get(gate.id);
    expect(paymentRequests).toBe(0);
    const result = {
      mode: drive ? "scripted" : "participant",
      environment: "local simulated providers",
      width,
      locale,
      elapsedMs,
      publication: outcome(elapsedMs.publicEvent, branded, eventMatchesTask),
      timedOut,
      branded,
      eventMatchesTask,
      gate: !!gate,
      publicationAssistance: drive ? "scripted" : publicationAssistance(help),
      help
    };
    console.log("Organizer trial", JSON.stringify(result));
    return result;
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
    for (const context of contexts) await context.close();
    site.close();
    site.closeAllConnections();
    backend.close();
    backend.closeAllConnections();
    await store.close();
  }
}
