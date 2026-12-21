// The actual PGlite API, studio proxy, operator ledger and Chromium run locally.
// Both the SDK transport and hosted payment pages use synthetic fixtures.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { serve } from "@hono/node-server";
import { chromium, expect } from "@playwright/test";
import { sessionCookieName, parseSiteConfig } from "@ihatestubhub/core";
import { createApp } from "../apps/api/dist/app.js";
import { createDatabase } from "../apps/api/dist/db/client.js";
import { provisionOperator } from "../apps/api/dist/services/staff.service.js";
import { changeMember } from "../apps/api/dist/services/members.service.js";
import { DefaultIdentityAdapter } from "../apps/api/dist/adapters/identity.js";
import { MockPaymentAdapter } from "../apps/api/dist/adapters/payment.js";
import { fixture, simulator } from "./collection-fixture.mjs";
import { studioServer, studioWeb } from "./collection-studio.mjs";

const id = "venue";
const origin = "http://127.0.0.1:4526";
const snapshots = process.argv.includes("--screenshots") ? mkdtempSync(join(tmpdir(), "hosting-qa-")) : null;
const { provider, state, payments } = simulator();
const database = await createDatabase({ companyId: id });
const { db } = database;
let app;
const api = serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => app.fetch(req) });
await once(api, "listening");
async function exercise({ file, locked, ledger, run, read }) {
  const { project } = JSON.parse(readFileSync(ledger, "utf8"));
  const venue = createApp({
    db,
    siteDefaults: parseSiteConfig(),
    hosting: { project, file: ledger },
    identityAdapter: new DefaultIdentityAdapter(randomUUID()),
    paymentAdapter: new MockPaymentAdapter()
  });
  app = venue.app;
  const admin = await provisionOperator(db, "admin@example.invalid", "ORGANIZER_ADMIN");
  const finance = await changeMember(db, admin.id, { role: "FINANCE", email: "finance@example.invalid" });
  const cookie = async (actor) =>
    sessionCookieName(id) + "=" + (await venue.services.auth.mintSession(actor.id)).sessionToken;
  const {
    invoices: [invoice]
  } = await read("subscribe", id, "community", "USD", "1900", "4", "7");
  const studio = await studioServer(file, id, locked, provider);
  const web = studioWeb(studio);
  let browser;
  try {
    const hosting = origin + "/api-proxy/api/organizer/hosting";
    for (let i = 0; i < 100; i++) {
      if (web.exitCode !== null) throw new Error("Studio exited. Check the build and port 4526.");
      if (
        await fetch(origin + "/api-proxy/health").then(
          (r) => r.ok,
          () => false
        )
      )
        break;
      await sleep(130);
    }
    const financial = await cookie(finance);
    const statement = await (await fetch(hosting, { headers: { cookie: financial } })).json();
    assert.ok(statement.hosting && !statement.collection);
    const post = (origin, cookie) =>
      fetch(hosting, {
        method: "POST",
        headers: { "content-type": "application/json", origin, cookie },
        body: "{}"
      });
    assert.equal((await post(origin, financial)).status, 403);
    assert.equal((await post("https://other.invalid", await cookie(admin))).status, 403);
    assert.equal((await fetch(hosting)).status, 401);
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
    const errorTypes = [];
    page.on("console", (m) => {
      if (["error", "warning"].includes(m.type())) errorTypes.push(m.type());
    });
    page.on("pageerror", () => errorTypes.push("pageerror"));
    const token = await venue.services.auth.mintSession(admin.id);
    await page
      .context()
      .addCookies([
        { name: sessionCookieName(id), value: token.sessionToken, url: origin, httpOnly: true, secure: true }
      ]);
    const back = origin + "/organizer?hosting=return";
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin === origin) return route.continue();
      if (url.hostname === "checkout.stripe.com" || url.hostname === "invoice.stripe.com") {
        return route.fulfill({
          contentType: "text/html",
          body: '<a href="' + back + '">Return to studio</a>'
        });
      }
      return route.fulfill({ status: 200, body: "", contentType: "text/css" });
    });
    const button = (name) => page.getByRole("button", { name, exact: true });
    const text = (value) => page.getByText(value, { exact: false });
    const panel = page.locator("main.hosting");
    async function capture(name, width) {
      await page.setViewportSize({ width, height: 900 });
      await expect(panel).toBeVisible();
      await expect(page.locator("nextjs-portal [data-nextjs-dialog-overlay]")).toHaveCount(0);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (snapshots) await page.screenshot({ fullPage: true, path: join(snapshots, name + ".png") });
    }
    page.setDefaultTimeout(10000);
    await page.goto(origin + "/organizer");
    await button("Hosting").click();
    await expect(page).toHaveTitle(/Organizer/i);
    await expect(text("Manual payments")).toBeVisible();
    await button("Set up with Stripe").click();
    await expect(page).toHaveURL(/^https:\/\/checkout\.stripe\.com\//);
    await page.getByRole("link").click();
    await expect(text("This setup cannot be approved")).toBeVisible();
    await expect(panel.getByRole("checkbox")).toHaveCount(0);
    await button("Cancel").click();
    await expect(button("Set up with Stripe")).toBeVisible();
    async function enroll(label, last4) {
      await button(label).click();
      await expect(page).toHaveURL(/^https:\/\/checkout\.stripe\.com\//);
      state.completeSetup(last4);
      await page.getByRole("link").click();
      await expect(page).toHaveURL(back);
      const approve = button("Approve monthly payments");
      await expect(approve).toBeDisabled();
      const checkbox = panel.getByRole("checkbox");
      await expect(checkbox).toHaveAccessibleName(/19.00 USD/);
      await expect(checkbox).toHaveAccessibleName(new RegExp(last4));
      await checkbox.check();
      if (last4 === "4242") await capture("approval", 1366);
      await approve.click();
      await expect(checkbox).toHaveCount(0);
      await expect(text("•••• " + last4)).toBeVisible();
    }
    await enroll("Set up with Stripe", "4242");
    state.outcome = "failed";
    await run("billing-run");
    await button("Refresh").click();
    await expect(text("Payment declined")).toBeVisible();
    await enroll("Update card", "0005");
    state.outcome = "action";
    await button("Retry payment").click();
    await expect(button("Authenticate with Stripe")).toBeVisible();
    await capture("authentication", 390);
    await button("Authenticate with Stripe").click();
    await expect(page).toHaveURL(/^https:\/\/invoice\.stripe\.com\//);
    state.finish(state.invoices[0], "paid");
    await page.getByRole("link").click();
    await button("Check payment status").click();
    await expect(button("Request refund")).toBeVisible();
    state.disputes.push({
      id: "dp_sandbox",
      object: "dispute",
      livemode: false,
      amount: 1900,
      currency: "usd",
      payment_intent: "pi_" + state.invoices[0].id,
      status: "needs_response"
    });
    state.disputeError = 403;
    await button("Check payment status").click();
    await expect(text("Dispute detected")).toBeVisible();
    await expect(text("Manual payments")).toBeVisible();
    await expect(button("Request refund")).toHaveCount(0);
    await expect(button("Set up with Stripe")).toHaveCount(0);
    state.disputeError = undefined;
    await button("Check payment status").click();
    await expect(text("Dispute open")).toBeVisible();
    await expect(text("Manual payments")).toBeVisible();
    await expect(button("Request refund")).toHaveCount(0);
    await expect(button("Set up with Stripe")).toHaveCount(0);
    state.disputes[0].status = "won";
    await button("Check payment status").click();
    await expect(text("Dispute won")).toBeVisible();
    await expect(text("Manual payments")).toBeVisible();
    await enroll("Set up with Stripe", "1234");
    await button("Request refund").click();
    await button("Send full refund request").click();
    await expect(text("Refund requested")).toBeVisible();
    assert.equal(state.refunds.length, 0);
    await run("collection-refund", id, invoice.id);
    await button("Refresh").click();
    await expect(text("Refunded ·")).toBeVisible();
    await button("Turn off automatic payments").click();
    await expect(text("Manual payments")).toBeVisible();
    await capture("refund", 1366);
    assert.equal(payments().length, 2);
    assert.equal(state.invoices.length, 1);
    assert.equal(state.refunds.length, 1);
    assert.deepEqual(errorTypes, []);
    console.log(
      "Organizer sandbox passed. Admin consent, finance isolation, card replacement, authentication, dispute, refund and withdrawal verified locally."
    );
    if (snapshots) console.log("Screenshots saved in " + snapshots);
  } finally {
    await browser?.close();
    if (web.exitCode === null && web.signalCode === null) {
      web.kill("SIGTERM");
      await once(web, "exit");
    }
    studio.server.close();
  }
}
try {
  await fixture(provider, exercise, "venue.sandbox.invalid", "http://127.0.0.1:" + api.address().port);
} finally {
  api.close();
  await database.close();
}
