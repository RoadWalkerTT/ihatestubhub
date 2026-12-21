import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, request } from "node:http";
import { createServer as createSecureServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getRequestListener } from "@hono/node-server";
import Stripe from "stripe";
import { ed25519 } from "@noble/curves/ed25519";
import { createApp } from "../apps/api/dist/app.js";
import { createDatabase } from "../apps/api/dist/db/client.js";
import { gateCheckins, orders } from "../apps/api/dist/db/schema.js";
import { DefaultIdentityAdapter } from "../apps/api/dist/adapters/identity.js";
import { StripePaymentAdapter } from "../apps/api/dist/adapters/payment.js";
import { provisionOperator } from "../apps/api/dist/services/staff.service.js";
import { signStripeWebhookPayload } from "../apps/api/dist/services/webhook.service.js";

const host = "127.0.0.1";
const api = "/api-proxy/api";
const checkoutSite = "https://checkout.example.invalid";

// Terminate TLS on loopback in front of the actual Next.js proxy. The browser
// must carry the production Secure cookie across both hosted checkout returns.
function httpsSite() {
  const dir = mkdtempSync(join(tmpdir(), "ticket-admission-"));
  try {
    const key = join(dir, "key.pem");
    const cert = join(dir, "cert.pem");
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=localhost",
        "-addext",
        "subjectAltName=IP:" + host,
        "-keyout",
        key,
        "-out",
        cert
      ],
      { stdio: "pipe" }
    );
    return createSecureServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
      const upstream = request(
        { hostname: host, port: 3431, method: req.method, path: req.url, headers: req.headers },
        (response) => {
          res.writeHead(response.statusCode!, response.headers);
          response.pipe(res);
        }
      );
      upstream.on("error", () => res.destroy());
      req.pipe(upstream);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Use the real Stripe adapter with in-memory SDK responses. The application's
// checkout, fulfillment, wallet, gate and payment review endpoints share one ledger.
function checkoutFixture(origin: string) {
  const id = "cs_" + randomUUID();
  let checkoutId = "";
  let paid = false;
  let creations = 0;
  let cancel = "",
    success = "";
  const httpClient = Stripe.createFetchHttpClient(async (url, init = {}) => {
    const path = new URL(url instanceof Request ? url.url : url).pathname;
    if (init.method === "POST" && path === "/v1/checkout/sessions") {
      const form = Object.fromEntries(new URLSearchParams(String(init.body)));
      checkoutId = form.client_reference_id;
      expect(form["line_items[0][price_data][unit_amount]"]).toBe("2500");
      expect(form["line_items[0][price_data][currency]"]).toBe("usd");
      expect(form["payment_intent_data[metadata][checkoutId]"]).toBe(checkoutId);
      expect(new Headers(init.headers).get("idempotency-key")).toBe("checkout:" + checkoutId);
      success = form.success_url;
      cancel = form.cancel_url;
      expect(success).toBe(origin + "/?checkout=" + checkoutId);
      expect(cancel).toBe(success + "&cancelled=1");
      creations++;
      return Response.json({ id, livemode: false });
    }
    expect(init.method).toBe("GET");
    expect(path).toBe("/v1/checkout/sessions/" + id);
    return Response.json({
      id,
      livemode: false,
      mode: "payment",
      client_reference_id: checkoutId,
      metadata: { checkoutId },
      amount_total: 2500,
      currency: "usd",
      url: checkoutSite + "/" + id,
      status: paid ? "complete" : "open",
      payment_status: paid ? "paid" : "unpaid",
      payment_intent: paid
        ? {
            id: "pi_" + checkoutId,
            metadata: { checkoutId },
            status: "succeeded",
            currency: "usd",
            amount_received: 2500
          }
        : null
    });
  });
  const client = new Stripe(randomUUID(), { httpClient, maxNetworkRetries: 0 });
  return {
    adapter: Object.assign(new StripePaymentAdapter(client, origin), { stripeLiveMode: false }),
    url: checkoutSite + "/" + id,
    get cancel() {
      return cancel;
    },
    get success() {
      return success;
    },
    get creations() {
      return creations;
    },
    complete() {
      paid = true;
      return JSON.stringify({
        id: "evt_" + randomUUID(),
        livemode: false,
        type: "checkout.session.completed",
        data: { object: { id, client_reference_id: checkoutId, payment_status: "paid" } }
      });
    }
  };
}

async function scanDisplayedPass(wallet: Page, scanner: Page) {
  const qr = wallet.locator(".qr-security-box img");
  await expect(qr).toBeVisible();
  const image = await qr.getAttribute("src");
  // Feed the wallet's actual QR pixels to the fallback camera decoder.
  await scanner.evaluate(async (src) => {
    const img = new Image();
    img.src = src!;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d")!;
    Object.defineProperty(window, "BarcodeDetector", { value: undefined });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: async () => {
        const stream = canvas.captureStream(10);
        const timer = setInterval(() => {
          if (stream.active) ctx.drawImage(img, 0, 0);
          else clearInterval(timer);
        }, 100);
        return stream;
      }
    });
  }, image);
  await scanner.getByRole("button", { name: "Start Camera" }).click();
  const input = scanner.locator("textarea");
  await expect(input).toHaveValue(/^FP1\./);
  return input.inputValue();
}

test("a resumed paid lottery claim admits one guest across callback, return and scan retries", async ({
  browser,
  playwright
}) => {
  test.setTimeout(60000);
  const previous = process.env.NODE_ENV;
  const site = httpsSite();
  const store = await createDatabase();
  const contexts: BrowserContext[] = [];
  // Stripe does not carry a customer's or organizer's session.
  const callbacks = await playwright.request.newContext({ ignoreHTTPSErrors: true, maxRedirects: 0 });
  const backend = createServer();
  try {
    process.env.NODE_ENV = "production";
    site.listen(0, host);
    await once(site, "listening");
    const address = site.address();
    if (!address || typeof address === "string") throw new Error("Missing loopback port");
    const origin = "https://" + host + ":" + address.port;
    const provider = checkoutFixture(origin);
    const secret = randomUUID();
    const mail = new Map<string, string>();
    const { app } = createApp({
      db: store.db,
      webhookSecret: secret,
      demoSandboxMode: false,
      paymentAdapter: provider.adapter,
      identityAdapter: new DefaultIdentityAdapter(randomUUID()),
      deliverCode: async (address, code) => {
        mail.set(address, code);
      }
    });
    backend.on("request", getRequestListener(app.fetch));
    backend.listen(4431, host);
    await once(backend, "listening");

    async function profile() {
      const context = await browser.newContext({ baseURL: origin, ignoreHTTPSErrors: true });
      contexts.push(context);
      await context.route("**/*", (route) =>
        new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
      );
      return context.newPage();
    }
    const [operator, buyer, staff] = await Promise.all([profile(), profile(), profile()]);
    const addressForTest = () => randomUUID() + "@example.invalid";
    const organizer = addressForTest();
    const employee = addressForTest();
    await provisionOperator(store.db, organizer, "ORGANIZER_ADMIN");
    async function post(page: Page, path: string, data: object) {
      const response = await page.request.post(api + path, { data });
      expect(response.ok(), path + " returned " + response.status()).toBe(true);
      return response.json();
    }
    async function signIn(page: Page, email: string, role: string) {
      const challenge = await post(page, role === "FAN" ? "/auth/fan/request" : "/auth/otp/request", {
        email
      });
      expect(Object.keys(challenge).sort()).toEqual(["challengeId", "expiresAt"]);
      const result = await post(page, "/auth/otp/verify", {
        challengeId: challenge.challengeId,
        code: mail.get(email)
      });
      mail.delete(email);
      expect(result.identity.role).toBe(role);
      expect(
        (await page.context().cookies()).some((c) => c.secure && c.httpOnly && c.sameSite === "Lax")
      ).toBe(true);
    }
    await signIn(operator, organizer, "ORGANIZER_ADMIN");
    const { event, tiers } = await post(operator, "/events", {
      slug: "dress-rehearsal",
      name: "Dress rehearsal",
      city: "Test City",
      venueName: "Hall",
      startsAt: new Date(Date.now() + 3600_000).toISOString(),
      currency: "USD",
      policyConfig: { identityVerificationLevel: "EMAIL_ONLY", credentialRevealHoursBeforeStart: 4 },
      tiers: [{ name: "Admission", faceValueCents: 2500, totalCapacity: 1 }]
    });
    const path = "/events/" + event.id;
    const gateId = "WEST-02";
    await post(operator, "/organizer/staff", { eventId: event.id, gateId, email: employee });
    await signIn(staff, employee, "GATE_STAFF");
    await staff.setViewportSize({ width: 390, height: 844 });
    await staff.goto("/staff");
    await staff.getByRole("button", { name: "Accept invitation" }).click();
    await staff.getByRole("button", { name: "Open scanner" }).click();
    await expect(staff.getByLabel("Gate ID")).toHaveValue(gateId);
    await signIn(buyer, addressForTest(), "FAN");
    await post(buyer, path + "/lottery/entries", { tierId: tiers[0].id, requestedQuantity: 1 });
    await post(operator, path + "/lottery/draw", { publicBeacon: randomUUID() });
    await buyer.route(provider.url, (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<a href="${provider.cancel}">Cancel</a><a href="${provider.success}">Return</a>`
      })
    );
    await buyer.goto("/");
    await buyer
      .locator(".nav-links")
      .getByRole("button", { name: /^Tickets/ })
      .click();
    const claim = buyer.getByRole("button", { name: /Claim and pay/ });
    await claim.click();
    await expect(buyer).toHaveURL(provider.url);
    await buyer.getByText("Cancel").click();
    await expect(buyer.getByRole("status").filter({ hasText: "Checkout was not completed" })).toBeVisible();
    const finance = async () => (await operator.request.get(api + "/organizer/payments?view=all")).json();
    expect((await finance()).items).toMatchObject([{ kind: "PRIMARY", status: "PENDING" }]);
    const wallet = async () => (await buyer.request.get(api + "/wallet")).json();
    expect((await wallet()).tickets).toEqual([]);
    expect(await store.db.select().from(orders)).toHaveLength(0);
    await claim.click();
    await expect(buyer).toHaveURL(provider.url);
    expect(provider.creations).toBe(1);

    const body = provider.complete();
    const deliver = async () => {
      const res = await callbacks.post(origin + "/api-proxy/webhooks/stripe", {
        data: body,
        headers: {
          "content-type": "application/json",
          "stripe-signature": signStripeWebhookPayload(body, secret)
        }
      });
      expect(res.status()).toBe(200);
      expect((await res.json()).action).toBe("CHECKOUT_CHECKED");
    };
    await Promise.all([deliver(), buyer.getByText("Return").click()]);
    await expect(buyer.getByRole("status").filter({ hasText: "Tickets added to your wallet" })).toBeVisible();
    await deliver();
    await buyer.goto(provider.success);
    await expect(buyer).toHaveURL(origin + "/");
    const { tickets } = await wallet();
    expect(tickets).toHaveLength(1);
    expect(tickets[0].status).toBe("ACTIVE");
    expect((await finance()).items).toMatchObject([
      { kind: "PRIMARY", status: "PAID", amountCents: 2500, currency: "USD" }
    ]);

    const token = await scanDisplayedPass(buyer, staff);
    const checkin = api + path + "/gate/checkin";
    expect((await buyer.request.post(checkin, { data: { gateId, token } })).status()).toBe(403);
    expect((await staff.request.post(checkin, { data: { gateId: "OTHER", token } })).status()).toBe(403);
    const scan = async () => {
      const response = staff.waitForResponse("**/gate/checkin");
      await staff.getByRole("button", { name: /Commit Entry/ }).click();
      return response;
    };
    const first = await scan();
    expect(first.status()).toBe(200);
    const result = await first.json();
    expect(result).toMatchObject({
      admitted: true,
      ticketId: tickets[0].id,
      seatLabel: tickets[0].seatLabel,
      receipt: { gateId, eventId: event.id, ticketId: tickets[0].id }
    });
    await expect(staff.locator(".ops-grid-2").getByRole("status")).toContainText(gateId);
    await staff.locator("textarea").fill(token);
    const second = await scan();
    expect(second.status()).toBe(409);
    expect(await second.json()).toMatchObject({ admitted: false, reasonCode: "DUPLICATE_SCAN" });
    await expect(staff.getByRole("status").filter({ hasText: "DUPLICATE_SCAN" })).toBeVisible();
    await expect(staff.getByText(/Ticket admitted/)).toHaveCount(0);
    await deliver();
    expect((await wallet()).tickets).toMatchObject([{ id: tickets[0].id, status: "CHECKED_IN" }]);
    expect(await store.db.select().from(orders)).toHaveLength(1);
    const records = await store.db.select().from(gateCheckins);
    expect(records).toHaveLength(1);
    expect(records[0].receiptSignatureHex === result.receipt.signatureHex).toBe(true);
    const bundle = await (await staff.request.get(api + path + "/gate/bundle")).json();
    expect(bundle.checkedInTicketIds).toEqual([tickets[0].id]);
    // Verify the published receipt format using only the staff device's public bundle.
    const { ticketId, eventId, checkedInAtUnixSec, ownerHash, signatureHex } = result.receipt;
    const contents = JSON.stringify({ ticketId, eventId, gateId, checkedInAtUnixSec, ownerHash });
    expect(ed25519.verify(signatureHex, Buffer.from(contents), bundle.eventPublicKeyHex)).toBe(true);
    const report = await (await operator.request.get(api + path + "/telemetry")).json();
    expect(report.metrics).toMatchObject({ totalActiveOrCheckedInTickets: 1, totalCheckedIn: 1 });
  } finally {
    await callbacks.dispose();
    await Promise.all(contexts.map((context) => context.close()));
    for (const server of [backend, site]) {
      server.close();
      server.closeAllConnections();
    }
    await store.close();
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});
