import { expect, test, type Page } from "@playwright/test";

const harbor = "http://127.0.0.1:3424";
const orchard = "http://localhost:3424";
const proxy = "/api-proxy/api";

async function signIn(page: Page, origin: string, title: string) {
  await page.goto(origin + "/organizer");
  await page.getByText("Use demo organizer", { exact: true }).click();
  await page.getByRole("button", { name: "Request code", exact: true }).click();
  const code = await page.getByText("Test code").locator("strong").innerText();
  await page.getByLabel("Sign-in code").fill(code);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByLabel("Site name")).toHaveValue(title);
}

test("unknown hosts cannot reach pages, private API routes or public widgets", async ({ request }) => {
  for (const path of ["/", "/staff", "/organizer", "/embed", "/embed/v1/events", proxy + "/events"]) {
    const res = await request.get(harbor + path, {
      headers: { host: "absent.example.invalid", "x-forwarded-host": "localhost:3424" }
    });
    expect(res.status()).toBe(421);
    expect(res.headers()["cache-control"]).toContain("no-store");
  }
  const unknown = await request.post(harbor + proxy + "/organizer/site", {
    headers: { host: "absent.example.invalid", "x-forwarded-host": "localhost:3424" },
    data: { action: "publish", revision: 0 }
  });
  expect(unknown.status()).toBe(421);
  expect(unknown.headers()["cache-control"]).toContain("no-store");
  const actual = await request.get(harbor + proxy + "/site", {
    headers: { "x-forwarded-host": "localhost:3424", "x-company-id": "orchard" }
  });
  expect(await actual.json()).toMatchObject({ defaults: { site: { title: "Harbor Hall" } } });
  expect((await request.get(harbor + "/api-proxy/companies/orchard/api/site")).status()).toBe(400);
});

test("one browser can manage two independent sites with distinct drafts, media, sessions and widgets", async ({
  page,
  context,
  request
}) => {
  await context.route("https://fonts.**/*", (route) => route.fulfill({ body: "", contentType: "text/css" }));
  for (const base of [harbor, orchard]) {
    const health = await (await request.get(base + "/api-proxy/health")).json();
    expect(health).toMatchObject({ demoSandboxMode: true, dbDriver: "pglite", paymentProvider: "mock-psp" });
    expect((await request.post(base + proxy + "/demo/reset")).ok()).toBe(true);
  }
  const other = await context.newPage();
  await signIn(page, harbor, "Harbor Hall");
  expect((await context.request.get(orchard + proxy + "/organizer/site")).status()).toBe(401);
  await signIn(other, orchard, "Orchard Theatre");

  const api = context.request;
  const privatePage = proxy + "/organizer/site";
  const uploaded = await api.post(harbor + proxy + "/organizer/images", {
    data: {
      data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    }
  });
  expect(uploaded.status()).toBe(201);
  const logo = (await uploaded.json()).path;
  expect((await api.get(orchard + logo)).status()).toBe(404);
  expect((await request.get(harbor + logo)).status()).toBe(401);
  const save = await api.post(harbor + privatePage, {
    data: {
      action: "save",
      revision: 0,
      config: { site: { title: "Harbor Premiere", currency: "EUR", logo } }
    }
  });
  expect(save.ok()).toBe(true);
  expect(await (await api.get(orchard + privatePage)).json()).toMatchObject({ revision: 0, draft: null });
  expect((await api.post(harbor + privatePage, { data: { action: "publish", revision: 1 } })).ok()).toBe(
    true
  );
  expect((await request.get(harbor + logo)).status()).toBe(200);
  expect((await request.get(orchard + logo)).status()).toBe(401);

  // Reusing a slug and a staff email in two companies must be safe.
  await Promise.all(
    [
      [harbor, "Harbor Show", "EUR"],
      [orchard, "Orchard Show", "GBP"]
    ].map(async ([base, name, currency]) => {
      const event = await api.post(base + proxy + "/events", {
        data: {
          name,
          slug: "opening-night",
          venueName: "Main Hall",
          city: "London",
          startsAt: "2090-08-01T18:00:00Z",
          policyConfig: {},
          tiers: [{ name: "General", totalCapacity: 80, faceValueCents: 2000 }]
        }
      });
      expect(event.status()).toBe(201);
      expect((await event.json()).event.currency).toBe(currency);
    })
  );
  await Promise.all(
    Array.from({ length: 10 }, async (_, i) => {
      const a = i % 2 === 0;
      const base = a ? harbor : orchard;
      const title = a ? "Harbor Premiere" : "Orchard Theatre";
      const event = a ? "Harbor Show" : "Orchard Show";
      const [site, widget, listing] = await Promise.all([
        request.get(base + "/"),
        request.get(base + "/embed?event=opening-night"),
        request.get(base + "/embed/v1/events?event=opening-night")
      ]);
      const html = await site.text();
      expect(html).toContain(`<title>${title}</title>`);
      expect(html).not.toContain("/companies/");
      expect(html).not.toContain(a ? "Orchard Theatre" : "Harbor Premiere");
      expect(await widget.text()).toContain(event);
      expect(await listing.json()).toMatchObject({ events: [{ name: event, slug: "opening-night" }] });
    })
  );
  await other.reload();
  await expect(other.getByLabel("Site name")).toHaveValue("Orchard Theatre");
  await page.reload();
  await expect(page.getByLabel("Site name")).toHaveValue("Harbor Premiere");
  await page.getByRole("button", { name: "Gate team" }).click();
  await page.getByText("Create an event", { exact: true }).click();
  await expect(page.locator(".work-create").getByLabel("Currency")).toHaveValue("EUR");
  await page.getByRole("button", { name: "Site editor" }).click();
  await page.getByRole("button", { name: "Roll back" }).click();
  await page.getByRole("button", { name: "Confirm rollback" }).click();
  await expect(page.getByRole("status")).toHaveText("Previous site restored.");
  await expect(page.getByLabel("Site name")).toHaveValue("Harbor Hall");
  expect((await request.get(harbor + logo)).status()).toBe(401);
  const after = await request.get(harbor + "/embed/v1/events?event=opening-night");
  expect((await after.json()).events[0].currency).toBe("EUR");
  for (const [tab, currency] of [
    [page, "USD"],
    [other, "GBP"]
  ] as const) {
    await tab.getByRole("button", { name: "Gate team" }).click();
    await tab.getByText("Create an event", { exact: true }).click();
    await expect(tab.locator(".work-create").getByLabel("Currency")).toHaveValue(currency);
  }
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByLabel("Work email")).toBeVisible();
  expect((await api.get(harbor + privatePage)).status()).toBe(401);
  expect((await api.get(orchard + privatePage)).status()).toBe(200);
});
