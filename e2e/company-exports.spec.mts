import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { getRequestListener } from "@hono/node-server";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  hostingMonth, hostingSummary, parseSiteConfig, sessionCookieName, type HostingAccount, type TeamMember
} from "@ihatestubhub/core";
import { createApp } from "../apps/api/dist/app.js";
import { createDatabase } from "../apps/api/dist/db/client.js";
import { DefaultIdentityAdapter } from "../apps/api/dist/adapters/identity.js";
import { MockPaymentAdapter } from "../apps/api/dist/adapters/payment.js";
import { provisionOperator } from "../apps/api/dist/services/staff.service.js";
import { messagesFor } from "../apps/web/src/lib/operations-messages.js";

const t = messagesFor("en");
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const download = (page: Page) => button(page, t.exportAction);

async function checkFile(page: Page, name: string, expected: unknown) {
  const file = page.waitForEvent("download");
  await download(page).click();
  const result = await file;
  expect(result.suggestedFilename()).toBe(name);
  expect(JSON.parse(await readFile(await result.path(), "utf8"))).toEqual(expected);
  await result.delete();
}

async function company(
  id: "alpha" | "beta", admin: BrowserContext, staff: BrowserContext,
  cleanup: (() => Promise<void>)[]
) {
  const origin = id === "alpha" ? "http://127.0.0.1:3432" : "http://localhost:3432";
  const api = origin + "/api-proxy/api/organizer/";
  const dir = await mkdtemp(join(tmpdir(), "export-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "account.json");
  const now = Date.now();
  const period = hostingMonth(now);
  const plan = {
    code: id, currency: "EUR" as const, amountMinor: id === "alpha" ? 1900 : 3200, termsDays: 0, monthlyEvents: 4
  };
  const ledger: HostingAccount = {
    version: 1, company: id, project: "fairfirst-" + randomBytes(12).toString("hex"),
    changes: [{ effective: period, recordedAt: now, plan }],
    invoices: [{ id: randomUUID(), period, plan, issuedAt: now, dueAt: now, resolution: null }]
  };
  const save = () => writeFile(file, JSON.stringify(ledger));
  await save();
  const store = await createDatabase({ companyId: id });
  cleanup.push(() => store.close());
  const { app, services } = createApp({
    db: store.db,
    hosting: { file, project: ledger.project },
    siteDefaults: parseSiteConfig(JSON.stringify({ site: { title: id } })),
    identityAdapter: new DefaultIdentityAdapter(randomUUID()),
    paymentAdapter: new MockPaymentAdapter(),
    webhookSecret: randomUUID()
  });
  const server = createServer(getRequestListener(app.fetch));
  server.listen(id === "alpha" ? 4432 : 4433, "127.0.0.1");
  await once(server, "listening");
  cleanup.push(async () => {
    server.close();
    server.closeAllConnections();
    await once(server, "close");
  });
  async function signIn(context: BrowserContext, user: string) {
    const { sessionToken } = await services.auth.mintSession(user);
    await context.addCookies([{ name: sessionCookieName(id), value: sessionToken, url: origin, httpOnly: true }]);
  }
  const owner = await provisionOperator(store.db, "owner@example.invalid", "ORGANIZER_ADMIN");
  await signIn(admin, owner.id);
  const post = async (path: string, data: object) => {
    const response = await admin.request.post(api + path, { data });
    expect(response.ok(), path).toBe(true);
    return response.json();
  };
  // Identical staff addresses must not grant access on the other hostname.
  let member: TeamMember = await post("members", { email: "staff@example.invalid", role: "SITE_DESIGNER" });
  const draft = parseSiteConfig(JSON.stringify({ site: { title: id + " private" } }));
  await post("site", { action: "save", revision: 0, config: draft });
  const invoice = ledger.invoices[0]!;
  const checkInvoice = (page: Page) =>
    checkFile(page, "hosting-" + period + ".json", { ...hostingSummary(ledger, now), eventsUsed: 0 });
  const openHosting = async (page: Page) => {
    await button(page, t.hosting).click();
    await expect(page.getByText(invoice.id)).toBeVisible();
  };
  const ownerPage = await admin.newPage();
  await ownerPage.goto(origin + "/organizer");
  await checkFile(ownerPage, "site.local.json", draft);
  await openHosting(ownerPage);
  await checkInvoice(ownerPage);
  await ownerPage.close();

  const page = await staff.newPage();
  let downloads = 0;
  page.on("download", () => downloads++);
  const status = async (path: string) => (await staff.request.get(api + path)).status();
  const open = async () => {
    await signIn(staff, member.id);
    await page.goto(origin + "/organizer");
    await expect(page.getByText(t[member.role], { exact: true }).first()).toBeVisible();
  };
  await open();
  expect(await status("hosting")).toBe(403);
  await expect(button(page, t.hosting)).toHaveCount(0);
  await checkFile(page, "site.local.json", draft);
  const local = { ...draft, site: { ...draft.site, title: id + " unsaved" } };
  await page.getByLabel("Site name").fill(local.site.title);
  const checkDraft = () => checkFile(page, "site.local.json", local);

  async function denied(message: string) {
    const before = downloads;
    await download(page).click();
    await expect(page.getByRole("alert").filter({ hasText: message })).toBeVisible();
    expect(downloads).toBe(before);
  }
  async function change(role: "FINANCE" | "INACTIVE") {
    member = await post("members/" + member.id, { role, revision: member.revision });
    expect(await status("site")).toBe(401);
    expect(await status("hosting")).toBe(401);
    // No reload, focus event or wait for the periodic session check.
    await denied(t.sessionExpired);
    await expect(page.locator(".work-login")).toBeVisible();
    if (role === "FINANCE") {
      await open();
      expect(await status("site")).toBe(403);
      await expect(page.locator(".work-editor")).toHaveCount(0);
      await openHosting(page);
    }
  }
  async function switchUser() {
    const second = await post("members", { email: "second@example.invalid", role: "SITE_DESIGNER" });
    await signIn(staff, second.id);
    expect(await status("site")).toBe(200);
    await denied(t.sessionExpired);
    await open();
    await expect(page.getByLabel("Site name")).toHaveValue(id + " private");
  }
  return {
    page, checkDraft, change, switchUser, denied, checkInvoice: () => checkInvoice(page),
    async settle() {
      invoice.resolution = { kind: "paid", at: Date.now() };
      await save();
    }
  };
}

for (const first of ["alpha", "beta"] as const) {
  test("site and hosting exports stay scoped when revoking " + first, async ({ context, browser }) => {
    test.setTimeout(60000);
    const staff = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const cleanup: (() => Promise<void>)[] = [];
    try {
      for (const profile of [context, staff]) {
        await profile.route("https://**/*", (route) => route.abort());
      }
      const a = await company(first, context, staff, cleanup);
      const b = await company(first === "alpha" ? "beta" : "alpha", context, staff, cleanup);
      await a.page.route("**/api/auth/session", (route) => route.abort(), { times: 1 });
      await a.denied(t.sessionError);
      await a.checkDraft();
      await a.switchUser();
      await a.change("FINANCE");
      await b.checkDraft();
      await b.change("FINANCE");
      await b.checkInvoice();
      // A changed since the tab opened. An outage must not export the old invoice.
      await a.settle();
      await a.page.route("**/api/organizer/hosting", (route) => route.abort(), { times: 1 });
      await a.denied(t.hostingUnavailable);
      await a.checkInvoice();
      await a.change("INACTIVE");
      await b.checkInvoice();
    } finally {
      await staff.close();
      for (const close of cleanup.reverse()) await close();
    }
  });
}
