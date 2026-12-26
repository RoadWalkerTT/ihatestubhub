import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { messagesFor } from "../apps/web/src/lib/operations-messages";

const harbor = { origin: "http://127.0.0.1:3424", title: "Harbor Hall", currency: "USD" };
const orchard = { origin: "http://localhost:3424", title: "Orchard Theatre", currency: "GBP" };
const gateId = "WEST-02";
const sync = (page: Page) => page.getByRole("button", { name: /Sync 1 Offline/ });
const retire = (page: Page) => page.getByRole("button", { name: "Retire this scanner" });

async function api(client: APIRequestContext, url: string, data?: object) {
  const response = data ? await client.post(url, { data }) : await client.get(url);
  expect(response.ok(), `${new URL(url).pathname.split("/").pop()} returned ${response.status()}`).toBe(true);
  return response.json();
}

async function signIn(client: APIRequestContext, base: string, email: string, flow: "otp" | "fan" = "otp") {
  const challenge = await api(client, base + "/auth/" + flow + "/request", { email });
  return api(client, base + "/auth/otp/verify", {
    challengeId: challenge.challengeId,
    code: challenge.devPreviewCode
  });
}

async function queueScan(
  company: typeof harbor,
  admin: APIRequestContext,
  fan: APIRequestContext,
  page: Page,
  legacy = false
) {
  const { origin, title, currency } = company;
  const base = origin + "/api-proxy/api";
  const health = await api(admin, origin + "/api-proxy/health");
  expect(health).toMatchObject({ demoSandboxMode: true, dbDriver: "pglite", paymentProvider: "mock-psp" });
  await api(admin, base + "/demo/reset", {});
  expect((await api(admin, base + "/site")).defaults.site.title).toBe(title);
  await signIn(admin, base, "organizer@bananas.example");
  const { event, tiers } = await api(admin, base + "/events", {
    name: title + " Show",
    slug: "opening-night",
    venueName: title,
    city: "London",
    startsAt: new Date(Date.now() + 3600_000).toISOString(),
    allocation: "DIRECT",
    policyConfig: { identityVerificationLevel: "EMAIL_ONLY" },
    tiers: [{ name: "General", totalCapacity: 2, faceValueCents: 2000 }]
  });
  expect(event.currency).toBe(currency);
  const eventId: string = event.id;
  const eventUrl = base + "/events/" + eventId;
  const companyName = title.split(" ")[0]!.toLowerCase();
  await signIn(fan, base, companyName + "-fan@example.invalid", "fan");
  const order = await api(fan, eventUrl + "/purchase", {
    tierId: tiers[0].id, quantity: 2, amountCents: 4000, currency, requestId: randomUUID()
  });
  expect(order.status).toBe("PAID");
  const { tickets } = await api(fan, base + "/wallet");
  expect(tickets.length).toBe(2);
  for (const ticket of tickets) {
    expect(ticket.eventId === eventId && ticket.orderId === order.orderId && ticket.status === "ACTIVE").toBe(true);
  }
  const pass = (index: number) => api(fan, base + "/tickets/" + tickets[index].id + "/fairpass", {});

  const email = companyName + "-staff@example.invalid";
  const assignment = await api(admin, base + "/organizer/staff", { eventId, gateId, email });
  const { identity } = await signIn(page.request, base, email);
  await page.route("https://fonts.**/*", (route) => route.fulfill({ body: "", contentType: "text/css" }));
  await page.goto(origin + "/staff");
  await page.getByRole("button", { name: "Accept invitation" }).click();
  if (legacy) {
    const key = "fairfirst.gate.v2." + JSON.stringify([identity.id, eventId, gateId]);
    const { token } = await pass(0);
    await page.evaluate(({ key, row }) => localStorage.setItem(key, JSON.stringify([row])), {
      key, row: { gateId, eventId, ticketId: tickets[0].id, token, scanId: randomUUID(), scannedAtUnixSec: Math.floor(Date.now() / 1000) }
    });
  }
  await page.getByRole("button", { name: "Open scanner" }).click();
  await expect(page.getByLabel("Gate ID")).toHaveValue(gateId);
  await expect(page.getByText(/Gate data updated/)).toBeVisible();
  if (legacy) {
    const recover = page.getByRole("button", { name: "Recover my earlier scans for this gate" });
    await expect(recover).toBeVisible();
    await expect(sync(page)).toHaveCount(0);
    await expect(retire(page)).toBeDisabled();
    await recover.click();
    await expect(sync(page)).toBeEnabled();
    await expect.poll(async () => (await api(admin, base + "/organizer/staff")).reports[0]?.pending).toBe(1);
    await page.context().setOffline(true);
  } else {
    await expect(retire(page)).toBeEnabled();
    const { token } = await pass(0);
    await page.context().setOffline(true);
    await expect(page.getByText(messagesFor("en").offline)).toBeVisible();
    await page.locator("textarea").fill(token);
    await page.getByRole("button", { name: /Offline Verify/ }).click();
    await page.getByRole("button", { name: "Queue Offline" }).click();
  }
  const deviceId = await page.evaluate(() => localStorage.getItem("fairfirst.gate.device"));
  expect(typeof deviceId).toBe("string");
  await expect(sync(page)).toBeDisabled();
  await expect(retire(page)).toBeDisabled();

  const team = () => api(admin, base + "/organizer/staff");
  const telemetry = () => api(admin, eventUrl + "/telemetry");
  return {
    page, base, eventId, eventUrl, team, telemetry, pass, deviceId, email,
    assignmentId: assignment.id, ticketId: tickets[0].id, orderId: order.orderId
  };
}

type Scanner = Awaited<ReturnType<typeof queueScan>>;

// Check persistence as well as the visible queue. Keep pass contents in the browser.
async function savedScans(page: Page) {
  expect(await page.evaluate(() => Object.values(localStorage).some(value => value.includes("FP1.")))).toBe(false);
  return page.evaluate(() => new Promise<{ scanId: string; eventId: string; ticketId: string; gateId: string }[]>((resolve, reject) => {
    const open = indexedDB.open("fairfirst.gate");
    open.onerror = () => reject(new Error("Queue unavailable"));
    open.onsuccess = () => {
      const rows = open.result.transaction("queues").objectStore("queues").getAll();
      rows.onerror = () => reject(new Error("Read failed"));
      rows.onsuccess = () => resolve(rows.result.flat().map(({ scanId, eventId, ticketId, gateId }) =>
        ({ scanId, eventId, ticketId, gateId })));
      open.result.close();
    };
  }));
}

async function queuedScan(scanner: Scanner) {
  const { page, eventId, ticketId } = scanner;
  await expect(sync(page)).toBeDisabled();
  const queue = await savedScans(page);
  expect(queue.length).toBe(1);
  const item = queue[0]!;
  expect(item.eventId === eventId && item.ticketId === ticketId && item.gateId === gateId).toBe(true);
  expect(typeof item.scanId).toBe("string");
  return item.scanId;
}

async function verifyState(scanner: Scanner, admitted: number, retired: boolean) {
  const { eventId, ticketId, assignmentId, email } = scanner;
  const { assignments, reports } = await scanner.team();
  expect(assignments.length).toBe(1);
  const [assignment] = assignments;
  expect(assignment.id === assignmentId && assignment.eventId === eventId && assignment.email === email).toBe(true);
  expect(assignment.gateId).toBe(gateId);
  expect(Boolean(assignment.acceptedAt)).toBe(true);
  expect(Boolean(assignment.revokedAt)).toBe(retired);
  expect(reports.length).toBe(1);
  const [report] = reports;
  expect(report.assignmentId === assignmentId && report.deviceId === scanner.deviceId).toBe(true);
  expect(report.pending).toBe(0);
  expect(report.conflicts.length).toBe(0);
  expect(Boolean(report.retiredAt)).toBe(retired);
  const { metrics, recentAuditTrail, eventId: measured } = await scanner.telemetry();
  expect(measured === eventId).toBe(true);
  expect(metrics).toMatchObject({ totalActiveOrCheckedInTickets: 2, totalCheckedIn: admitted });
  const audit = (action: string) => recentAuditTrail.filter((row: { action: string }) => row.action === action);
  const synced = audit("GATE_OFFLINE_BATCH_SYNCED");
  expect(synced.length).toBe(admitted);
  if (admitted) expect(synced[0].ticketId === ticketId).toBe(true);
  const closed = audit("SCANNER_RETIRED");
  expect(closed.length).toBe(retired ? 1 : 0);
  if (retired) {
    const { metadata } = closed[0];
    expect(metadata.assignmentId === assignmentId && metadata.deviceId === report.deviceId).toBe(true);
    expect(metadata.gateId).toBe(gateId);
    expect(metadata.previousPending).toBe(0);
  }
}

async function reconcile(scanner: Scanner) {
  const { page } = scanner;
  await page.context().setOffline(false);
  await expect(page.getByText(messagesFor("en").syncReady)).toBeVisible();
  // Wait for the reconnect heartbeat before syncing so its response cannot
  // be mistaken for confirmation of an empty queue.
  await expect.poll(async () => (await scanner.team()).reports[0]?.pending).toBe(1);
  const response = page.waitForResponse(scanner.eventUrl + "/gate/sync-batch");
  await sync(page).click();
  const summary = await (await response).json();
  expect(summary.syncedCount).toBe(1);
  expect(summary.conflictCount + summary.rejectedCount).toBe(0);
  expect(summary.results[0].status).toBe("SYNCED");
  expect(summary.results[0].ticketId === scanner.ticketId).toBe(true);
  await expect(sync(page)).toHaveCount(0);
  expect((await savedScans(page)).length).toBe(0);
  await expect(retire(page)).toBeEnabled();
  await verifyState(scanner, 1, false);
}

async function retireAndCheckAccess(scanner: Scanner) {
  const { page, base, eventUrl } = scanner;
  page.once("dialog", (dialog) => dialog.accept());
  await retire(page).click();
  await expect(page.getByText("Scanner retired")).toBeVisible();
  await expect(page.locator("textarea")).toHaveCount(0);
  expect((await api(page.request, base + "/staff/assignments")).assignments.length).toBe(0);

  // Use the same authenticated session and a fresh pass for an unscanned guest.
  const { token } = await scanner.pass(1);
  const checkin = await page.request.post(eventUrl + "/gate/checkin", { data: { gateId, token } });
  expect(checkin.status()).toBe(403);
  const batch = await page.request.post(eventUrl + "/gate/sync-batch", {
    data: { scans: [{ gateId, token, scanId: randomUUID(), scannedAtUnixSec: Math.floor(Date.now() / 1000) }] }
  });
  expect(batch.status()).toBe(403);
  await page.reload();
  await expect(page.getByText(messagesFor("en").none, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open scanner" })).toHaveCount(0);
  expect((await savedScans(page)).length).toBe(0);
  await verifyState(scanner, 1, true);
}

test("the original employee can explicitly recover and synchronize an assigned v2 queue", async ({
  browser, request, context
}) => {
  const device = await browser.newPage();
  try {
    const scanner = await queueScan(harbor, request, context.request, device, true);
    await queuedScan(scanner);
    await reconcile(scanner);
    await retireAndCheckAccess(scanner);
  } finally {
    await device.close();
  }
});

for (const [first, second] of [[harbor, orchard], [orchard, harbor]] as const) {
  test(`retiring ${first.title}'s scanner preserves ${second.title}'s offline admissions`, async ({
    browser, request, context
  }) => {
    const device = () => browser.newPage({ viewport: { width: 390, height: 844 } });
    const devices = await Promise.all([device(), device()]);
    try {
      const [leaving, staying] = await Promise.all([
        queueScan(first, request, context.request, devices[0]),
        queueScan(second, request, context.request, devices[1])
      ]);
      expect(leaving.orderId !== staying.orderId && leaving.assignmentId !== staying.assignmentId).toBe(true);
      expect(leaving.deviceId !== staying.deviceId && leaving.ticketId !== staying.ticketId).toBe(true);
      const pending = await queuedScan(staying);
      expect((await queuedScan(leaving)) !== pending).toBe(true);
      await verifyState(leaving, 0, false);
      await verifyState(staying, 0, false);
      await reconcile(leaving);
      // Even with an exact reference, the organizer on this host cannot
      // revoke the other company's grant for the same gate.
      const revoke = await request.post(leaving.base + "/organizer/staff/" + staying.assignmentId + "/revoke");
      expect(revoke.status()).toBe(404);
      await retireAndCheckAccess(leaving);
      expect((await queuedScan(staying)) === pending).toBe(true);
      await verifyState(staying, 0, false);
      await reconcile(staying);
      await verifyState(leaving, 1, true);
    } finally {
      await Promise.all(devices.map((page) => page.close()));
    }
  });
}
