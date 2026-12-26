import { expect, test, type Page } from "@playwright/test";
import { once } from "node:events";
import { createServer } from "node:http";
import { build } from "esbuild";
import { eq } from "drizzle-orm";
import { ticketTiers } from "../apps/api/dist/db/schema.js";
import { fanTrial, outcome, withFanSite } from "./fan.mts";
import { messagesFor } from "../apps/web/src/lib/operations-messages";

test.use({ trace: "off", screenshot: "off", video: "off" });

test("the target includes exactly 180 seconds and requires confirmed payment and a matching wallet ticket", () => {
  expect(outcome(180000, true, true)).toBe("within-target");
  expect(outcome(180001, true, true)).toBe("over-target");
  expect(outcome(200, false, true)).toBe("incomplete");
  expect(outcome(null, true, false)).toBe("incomplete");
  expect(outcome(200, true, false)).toBe("incorrect");
});

test("a browser shutdown error still releases the trial API and restores the test environment", async ({ browser }) => {
  const previous = process.env.NODE_ENV;
  await expect(withFanSite(browser, 390, async ({ page }) => {
    const context = page.context();
    const close = context.close.bind(context);
    context.close = async () => {
      await close();
      throw new Error("Simulated browser shutdown failure");
    };
  })).rejects.toThrow("Simulated browser shutdown failure");
  expect(process.env.NODE_ENV).toBe(previous);
  const probe = createServer();
  try {
    probe.listen(4431, "127.0.0.1");
    await once(probe, "listening");
  } finally {
    if (probe.listening) await new Promise<void>(resolve => probe.close(() => resolve()));
  }
});

async function login(page: Page, inbox: Page, retry = false, locale: "en" | "zh-TW" = "en") {
  const t = messagesFor(locale);
  await page.getByRole("button", { name: t.signInContinue }).click();
  await page.locator("input[type=email]").fill("guest@example.invalid");
  await page.getByRole("button", { name: t.requestCode }).click();
  const field = page.getByLabel(t.code);
  await field.waitFor();
  if (retry) {
    await inbox.reload();
    await expect(inbox.locator("#language")).toHaveValue(locale);
    await expect(inbox.locator("#start")).toBeHidden();
    await expect(inbox.locator("#code")).toHaveText(/^\d{6}$/);
  }
  const code = await inbox.locator("#code").innerText();
  const submit = page.getByRole("button", { name: t.signIn, exact: true });
  if (retry) {
    await field.fill(code === "000000" ? "111111" : "000000");
    await submit.click();
    await expect(page.locator("form").getByRole("alert")).toHaveText(t.invalidCode);
  }
  await field.fill(code);
  await submit.click();
}

for (const locale of ["en", "zh-TW"] as const) for (const width of [390, 1366]) {
  test(locale + " first direct purchase through a simulated checkout at " + width, async ({ browser }) => {
    const t = messagesFor(locale);
    const result = await fanTrial(browser, width, async (page, inbox) => {
      await expect(page).toHaveTitle(/Cup final/);
      await expect(page.locator(".selection-white-card")).toContainText("Harbour Stadium");
      await expect(page.locator(".selection-white-card")).toContainText("GMT+8");
      await page.locator(".selection-white-card").getByRole("combobox").selectOption({ index: 1 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (process.env.FAN_SCREENSHOTS) await page.screenshot({ path: process.env.FAN_SCREENSHOTS + "/event-" + width + ".png" });
      expect(await inbox.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.getByRole("button", { name: t.buyTickets, exact: true }).click();
      await login(page, inbox, true, locale);
      await page.getByRole("button", { name: new RegExp(t.buyTickets + ".*25") }).click();
      await page.getByText(locale === "en" ? "Cancel" : "取消", { exact: true }).click();
      await expect(page.locator(".purchase-receipt")).toContainText(t.heldUntil);
      await expect(page.locator(".gameday-pass-card")).toHaveCount(0);
      await page.getByRole("button", { name: t.resumePayment, exact: true }).click();
      await page.getByText(locale === "en" ? "Pay $25.00" : "支付 $25.00").click();
      await page.getByRole("button", { name: t.showTicket, exact: true }).click();
      await expect(page.locator(".gameday-pass-cap")).toBeInViewport();
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
    }, locale);
    expect(result).toMatchObject({ result: "within-target", locale, mode: "scripted", checkoutRequests: 1, help: [] });
    expect(result.times.signedIn).toBeGreaterThanOrEqual(result.times.inbox);
    expect(result.times.checkout).toBeGreaterThanOrEqual(result.times.signedIn);
    expect(result.elapsedMs).toBeGreaterThanOrEqual(result.times.checkout);
    expect(result.waitingMs).toBeLessThanOrEqual(result.elapsedMs!);
  });
}

test("mobile selections survive a code retry, recheck changes and clear on logout", async ({ browser }) => {
  await withFanSite(browser, 360, async ({ page, inbox, origin, store, tierId }) => {
    await inbox.locator("#start").click();
    await page.goto(origin + "/?event=cup-final");
    await page.locator(".selection-white-card").getByRole("combobox").selectOption(tierId);
    await page.getByRole("button", { name: "Increase ticket quantity", exact: true }).click();
    await page.getByRole("button", { name: "Buy tickets" }).click();
    await store.db.update(ticketTiers).set({ faceValueCents: 2600 }).where(eq(ticketTiers.id, tierId));
    await login(page, inbox, true);
    await expect(page.locator(".selection-white-card").getByRole("alert")).toContainText("price or availability changed");
    await expect(page.locator(".selection-white-card")).toContainText("East Stand × 2");
    await expect(page.getByRole("button", { name: /Buy tickets.*52/ })).toBeDisabled();
    await page.locator(".stepper-subbar button").first().click();
    await expect(page.locator(".selection-white-card").getByRole("combobox")).toHaveValue(tierId);
    await page.locator(".nav-avatar-btn").click();
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.getByRole("button", { name: "Request code" }).waitFor();
    await store.db.update(ticketTiers).set({ allocatedCount: 4 }).where(eq(ticketTiers.name, "West Stand"));
    await page.goto(origin + "/events/cup-final");
    await expect(page.locator(".selection-white-card").getByRole("combobox")).not.toHaveValue(tierId);
    await expect(page.locator(".qty-stepper strong")).toHaveText("1");
    await expect(page.locator(".selection-white-card").getByRole("status")).toContainText("Sold out");
    await expect(page.getByRole("button", { name: "Buy tickets" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Join waitlist" })).toBeVisible();
    await page.goto(origin + "/events/another-company");
    await expect(page.getByRole("status")).toContainText("unavailable");
    await expect(page.locator(".selection-white-card")).toHaveCount(0);
  });
});

test("a team mounts the React package and hands off only a public selection to the chosen company", async ({ browser }) => {
  await withFanSite(browser, 390, async ({ page, origin, tierId }) => {
    const script = await build({
      bundle: true, write: false, jsx: "automatic",
      stdin: { loader: "tsx", resolveDir: process.cwd(), contents: `
        import { createRoot } from "react-dom/client";
        import { EventList, EventDetails, TicketSelection, loadEvents } from "@ihatestubhub/react";
        const props = {origin: ${JSON.stringify(origin)}, locale: "zh-TW"};
        loadEvents(props.origin).then(events => {
          createRoot(document.querySelector("main")).render(<>
            <EventList {...props} events={events} />
            <EventDetails {...props} event={events[0]} />
            <TicketSelection {...props} event={events[0]} />
          </>);
        });
      ` }
    });
    const team = createServer((req, res) => {
      if (req.url === "/team.js") {
        res.setHeader("Content-Type", "application/javascript");
        res.end(script.outputFiles[0]!.text);
      } else {
        res.setHeader("Content-Type", "text/html");
        res.end('<!doctype html><title>Team</title><main></main><script src="/team.js"></script>');
      }
    });
    team.listen(0, "127.0.0.1");
    await once(team, "listening");
    const address = team.address();
    if (!address || typeof address === "string") throw new Error("No partner port");
    const partner = "http://127.0.0.1:" + address.port;
    const calls: string[] = [];
    page.on("request", req => { if (req.url().startsWith(origin)) calls.push(req.url()); });
    try {
      await page.route(partner + "/**", route => route.continue());
      await page.goto(partner);
      await expect(page.locator(".ticket-events")).toContainText("Cup final");
    } finally {
      team.close();
      team.closeAllConnections();
    }
    await expect(page.locator(".ticket-event")).toContainText("Harbour Stadium");
    await page.getByLabel("票種").selectOption(tierId);
    await page.getByLabel("數量").selectOption("2");
    expect(calls).toEqual([origin + "/embed/v1/events?tiers=1"]);
    await page.getByRole("link", { name: /立即購票/ }).click();
    await expect(page.locator(".selection-white-card").getByRole("combobox")).toHaveValue(tierId);
    await expect(page.locator(".qty-stepper strong")).toHaveText("2");
    await expect(page).toHaveURL(origin + "/events/cup-final?locale=zh-TW");
    await expect(page.getByRole("button", { name: "立即購票" })).toBeVisible();
    await page.goto(origin + "/events/cup-final?tier=wrong-company&quantity=99");
    await expect(page.locator(".qty-stepper strong")).toHaveText("1");
    await expect(page.locator(".selection-white-card").getByRole("alert")).toContainText("price or availability changed");
  });
});

test("a pending return cannot finish the clock and an explicit cancellation releases the hold", async ({ browser }) => {
  const result = await fanTrial(browser, 390, async (page, inbox) => {
    await page.getByLabel("Seat Level / Tier").selectOption({ index: 1 });
    await page.getByRole("button", { name: "Buy tickets" }).click();
    await login(page, inbox);
    await page.getByRole("button", { name: /Buy tickets.*25/ }).click();
    await page.getByText("Return without paying").click();
    await expect(page.locator(".purchase-receipt")).toContainText("Pending");
    await expect(page.locator(".gameday-pass-card")).toHaveCount(0);
    await page.getByRole("button", { name: "Cancel reservation" }).click();
    await expect(page.locator(".purchase-receipt")).toContainText("Cancelled");
    await page.locator(".purchase-receipt a").click();
    await expect(page.getByLabel("Seat Level / Tier").locator("option:checked")).toContainText("East Stand");
    await inbox.locator('input[value="payment"]').check();
    await inbox.reload();
    await inbox.locator("#stop").click();
  });
  expect(result).toMatchObject({ result: "incomplete", elapsedMs: null, assisted: true, help: ["payment"] });
});

test("a paid ticket for another stand counts as an incorrect first attempt", async ({ browser }) => {
  const result = await fanTrial(browser, 390, async (page, inbox) => {
    await page.getByRole("button", { name: "Buy tickets" }).click();
    await login(page, inbox);
    await page.getByRole("button", { name: /Buy tickets.*30/ }).click();
    await page.getByText("Pay $30.00").click();
    await page.getByRole("button", { name: "View ticket" }).click();
    await expect(page.locator(".gameday-pass-card")).toContainText("West Stand");
  });
  expect(result.result).toBe("incorrect");
});

test("paying for two East Stand tickets misses the one-ticket task", async ({ browser }) => {
  const result = await fanTrial(browser, 390, async (page, inbox) => {
    await page.getByLabel("Seat Level / Tier").selectOption({ index: 1 });
    await page.getByRole("button", { name: "Increase ticket quantity", exact: true }).click();
    await page.getByRole("button", { name: "Buy tickets" }).click();
    await login(page, inbox);
    await page.getByRole("button", { name: /Buy tickets.*50/ }).click();
    await page.getByText("Pay $50.00").click();
    await page.getByRole("button", { name: "View ticket" }).click();
    await expect(page.locator(".purchase-receipt")).toContainText("East Stand × 2");
  });
  expect(result.result).toBe("incorrect");
});

test("releasing a reservation and buying again keeps the clock and rejects the old payment link", async ({ browser }) => {
  const result = await fanTrial(browser, 390, async (page, inbox) => {
    await page.getByLabel("Seat Level / Tier").selectOption({ index: 1 });
    const buy = page.getByRole("button", { name: "Buy tickets", exact: true });
    const confirm = page.getByRole("button", { name: /Buy tickets.*25/ });
    await buy.click();
    await login(page, inbox);
    await confirm.click();
    const pay = page.getByText("Pay $25.00");
    await pay.waitFor();
    const original = page.url();
    await page.getByText("Return without paying").click();
    await page.getByRole("button", { name: "Cancel reservation" }).click();
    await page.locator(".purchase-receipt a").click();
    await buy.click();
    await confirm.click();
    await pay.waitFor();
    const next = page.url();
    expect(next !== original).toBe(true);
    expect((await page.goto(original + "/pay"))?.status()).toBe(410);
    await page.goto(next);
    await pay.click();
    await page.getByRole("button", { name: "View ticket" }).click();
  });
  expect(result).toMatchObject({ result: "within-target", checkoutRequests: 2 });
  expect(result.elapsedMs).toBeGreaterThan(result.times.checkout);
});

test("stopping with a paid ticket below the fold stays incomplete", async ({ browser }) => {
  const result = await fanTrial(browser, 390, async (page, inbox) => {
    await page.getByLabel("Seat Level / Tier").selectOption({ index: 1 });
    await page.getByRole("button", { name: "Buy tickets" }).click();
    await login(page, inbox);
    await page.getByRole("button", { name: /Buy tickets.*25/ }).click();
    await page.setViewportSize({ width: 390, height: 280 });
    await page.getByText("Pay $25.00").click();
    const heading = page.locator(".gameday-pass-cap");
    await expect(heading).toContainText("East Stand");
    await expect(heading).not.toBeInViewport();
    await inbox.locator('input[value="wallet"]').check();
    await inbox.locator("#stop").click();
    await expect(inbox.locator("#done")).toBeVisible();
  });
  expect(result).toMatchObject({ result: "incomplete", elapsedMs: null, assisted: true, help: ["wallet"] });
});

test("closing the task without feedback cannot count as independent", async ({ browser }) => {
  const result = await fanTrial(browser, 390, async (_, inbox) => {
    await inbox.close();
  });
  expect(result).toMatchObject({ result: "incomplete", elapsedMs: null, assisted: null, help: null });
});
