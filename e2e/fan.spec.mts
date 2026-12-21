import { expect, test, type Page } from "@playwright/test";
import { once } from "node:events";
import { createServer } from "node:http";
import { build } from "esbuild";
import { eq } from "drizzle-orm";
import { ticketTiers } from "../apps/api/dist/db/schema.js";
import { fanTrial, outcome, withFanSite } from "./fan.mts";

test("the target includes exactly 180 seconds and requires confirmed payment and a matching wallet ticket", () => {
  expect(outcome(180000, true, true)).toBe("within-target");
  expect(outcome(180001, true, true)).toBe("over-target");
  expect(outcome(200, false, true)).toBe("incomplete");
  expect(outcome(null, true, false)).toBe("incomplete");
  expect(outcome(200, true, false)).toBe("incorrect");
});

async function login(page: Page, inbox: Page, retry = false) {
  await page.getByRole("button", { name: "Sign in to continue" }).click();
  await page.locator("input[type=email]").fill("guest@example.invalid");
  await page.getByRole("button", { name: "Request code" }).click();
  const field = page.getByLabel("Sign-in code");
  await field.waitFor();
  const code = await inbox.locator("#code").innerText();
  const submit = page.getByRole("button", { name: "Sign in", exact: true });
  if (retry) {
    await field.fill(code === "000000" ? "111111" : "000000");
    await submit.click();
    await expect(page.locator("form").getByRole("alert")).toContainText("invalid");
  }
  await field.fill(code);
  await submit.click();
}

for (const width of [390, 1366]) {
  test("first direct purchase through a simulated checkout at " + width, async ({ browser }) => {
    const result = await fanTrial(browser, width, async (page, inbox) => {
      await expect(page).toHaveTitle(/Cup final/);
      await expect(page.locator(".selection-white-card")).toContainText("Harbour Stadium");
      await expect(page.locator(".selection-white-card")).toContainText("GMT+8");
      await page.locator(".selection-white-card").getByRole("combobox").selectOption({ index: 1 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (process.env.FAN_SCREENSHOTS) await page.screenshot({ path: process.env.FAN_SCREENSHOTS + "/event-" + width + ".png" });
      await page.getByRole("button", { name: "Buy tickets", exact: true }).click();
      await login(page, inbox, true);
      await page.getByRole("button", { name: /Buy tickets.*25/ }).click();
      await page.getByText("Cancel", { exact: true }).click();
      await expect(page.locator(".purchase-receipt")).toContainText("Held until");
      await expect(page.locator(".gameday-pass-card")).toHaveCount(0);
      await page.getByRole("button", { name: "Check payment", exact: true }).click();
      await page.getByText("Pay $25.00").click();
      await expect(page.locator(".gameday-pass-card")).toBeVisible();
    });
    expect(result).toBe("within-target");
  });
}

test("mobile selections survive a code retry, recheck changes and clear on logout", async ({ browser }) => {
  await withFanSite(browser, 360, async ({ page, inbox, origin, store, tierId }) => {
    await page.goto(origin + "/?event=cup-final");
    await page.locator(".selection-white-card").getByRole("combobox").selectOption(tierId);
    await page.getByRole("button", { name: "+", exact: true }).click();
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
    await inbox.locator("#help").check();
    await inbox.locator("#stop").click();
  });
  expect(result).toBe("incomplete");
});

test("a paid ticket for another stand counts as an incorrect first attempt", async ({ browser }) => {
  const result = await fanTrial(browser, 390, async (page, inbox) => {
    await page.getByRole("button", { name: "Buy tickets" }).click();
    await login(page, inbox);
    await page.getByRole("button", { name: /Buy tickets.*30/ }).click();
    await page.getByText("Pay $30.00").click();
    await expect(page.locator(".gameday-pass-card")).toContainText("West Stand");
  });
  expect(result).toBe("incorrect");
});
