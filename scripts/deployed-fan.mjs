// A fresh, private browser context owns the deployment access cookie. Keep
// email, codes, Stripe URLs and the returned reconciliation IDs out of logs.
import { sessionCookieName } from "@ihatestubhub/core";

function check(ok) {
  if (!ok) throw new Error("Unexpected ticket pilot state.");
}

function one(rows) {
  check(rows?.length === 1);
  return rows[0];
}

export async function buyTicket({ page, origin, eventName, email, readCode, checkout, restart, stage, beforePurchase }) {
  const api = origin + "/api-proxy";
  const timeout = 45000;
  let step, signedIn = false;
  const at = label => {
    step = label;
    stage(label);
  };
  const get = async path => {
    const response = await page.request.get(api + path, { maxRedirects: 0, timeout });
    check(response.status() === 200);
    return response.json();
  };
  const target = async () => {
    const [health, ready, pilot] = await Promise.all(["/health", "/ready", "/api/pilot"].map(get));
    check(health.service === "ihatestubhub-api" && health.status === "ok" && ready.status === "ready" &&
      health.dbDriver === "postgres" && health.coordinator === "redis" && health.demoSandboxMode === false &&
      health.paymentProvider === "stripe" && pilot.origin === origin && pilot.email && pilot.stripe);
  };
  const postFromUI = async (path, button, status = 200) => {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url() === api + path && r.request().method() === "POST", { timeout }),
      button.click({ timeout })
    ]);
    check(response.status() === status && response.headers()["cache-control"]?.includes("no-store"));
    return response;
  };
  const home = async () => {
    const [, response] = await Promise.all([
      page.waitForResponse(r => r.url() === api + "/api/events" && r.ok(), { timeout }),
      page.goto(origin + "/?locale=en", { waitUntil: "domcontentloaded", timeout })
    ]);
    check(response?.ok() && new URL(page.url()).origin === origin);
  };
  const nav = page.locator(".nav-links:visible, .mobile-bottom-nav:visible");
  const account = async () => (await get("/api/auth/session")).identity;
  try {
    at("fan pilot readiness and clean session");
    check(origin.startsWith("https://") && URL.parse(origin)?.origin === origin && eventName &&
      typeof readCode === "function" && typeof checkout === "function" && typeof restart === "function");
    await target();
    check(await account() === null);
    const event = one((await get("/api/events")).events.filter(item => item.name === eventName));
    const tier = one(event.tiers);
    check(event.allocation === "DIRECT" && event.currency === "USD" && tier.faceValueCents === 100 &&
      event.policyConfig.identityVerificationLevel === "EMAIL_ONLY" && Date.parse(event.startsAt) > Date.now());

    at("fan marketplace and ticket selection");
    await home();
    await nav.getByRole("button", { name: "Marketplace", exact: true }).click({ timeout });
    await page.locator(".market-search-input").fill(eventName);
    await page.locator(".event-poster-card").filter({
      has: page.getByText(eventName, { exact: true })
    }).click({ timeout });
    const selection = page.locator(".selection-white-card");
    check(await selection.getByRole("combobox").inputValue() === tier.id);
    check((await selection.locator(".qty-stepper strong").innerText()).trim() === "1");
    await selection.getByRole("button", { name: "Buy tickets", exact: true }).click();
    await selection.getByRole("button", { name: "Sign in to continue" }).click();

    at("fan email request without a code preview");
    check(new URL(page.url()).origin === origin);
    await page.locator("form input[type=email]").fill(email);
    const sent = await postFromUI("/api/auth/fan/request", page.getByRole("button", { name: "Request code" }), 201);
    const challenge = await sent.json();
    check(Object.keys(challenge).sort().join() === "challengeId,expiresAt" && challenge.challengeId &&
      Date.parse(challenge.expiresAt) > Date.now());
    at("customer inbox delivery");
    const field = page.getByLabel("Sign-in code");
    await field.waitFor({ timeout });
    const code = await readCode();
    check(/^\d{6}$/.test(code) && new URL(page.url()).origin === origin);

    at("fan verification and secure session");
    await field.fill(code);
    await postFromUI("/api/auth/otp/verify", page.getByRole("button", { name: "Sign in", exact: true }));
    signedIn = true;
    const cookie = one((await page.context().cookies(origin)).filter(c =>
      c.name === sessionCookieName() || c.name.startsWith(sessionCookieName() + "_")));
    check(cookie.secure && cookie.httpOnly && cookie.sameSite === "Lax");
    const fan = await account();
    check(fan.id && fan.role === "FAN" && fan.verificationLevel === "EMAIL_ONLY" &&
      fan.email === email.trim().toLowerCase());
    at("fan code replay rejection");
    const replay = await page.request.post(api + "/api/auth/otp/verify", {
      headers: { origin }, data: { challengeId: challenge.challengeId, code },
      maxRedirects: 0, timeout
    });
    check(replay.status() === 400 && !replay.headers()["set-cookie"] &&
      replay.headers()["cache-control"]?.includes("no-store") &&
      (await replay.json()).error === "Invalid or already consumed OTP challenge.");
    check((await account()).id === fan.id);
    const empty = await get("/api/wallet");
    check(empty.tickets.length === 0 && !empty.direct?.length);

    at("one dollar reservation and Stripe Checkout redirect");
    let destination;
    const rememberCheckout = request => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame() &&
          URL.parse(request.url())?.origin === "https://checkout.stripe.com")
        destination ??= request.url().split("#")[0];
    };
    page.on("request", rememberCheckout);
    beforePurchase();
    const purchase = await postFromUI("/api/events/" + encodeURIComponent(event.id) + "/purchase",
      selection.getByRole("button", { name: /^Buy tickets.*\$1\.00$/ }), 202);
    const order = purchase.request().postDataJSON();
    check(order.tierId === tier.id && order.quantity === 1 && order.currency === "USD" && order.amountCents === 100);
    await page.waitForURL(url => url.origin === "https://checkout.stripe.com" && !url.username && !url.password,
      { waitUntil: "domcontentloaded", timeout });
    page.off("request", rememberCheckout);
    const pending = await get("/api/wallet");
    const sale = one(pending.direct);
    check(pending.tickets.length === 0 && sale.status === "PENDING" && !sale.orderId &&
      sale.eventId === event.id && sale.tierId === tier.id && sale.quantity === 1 &&
      sale.currency === "USD" && sale.amountCents === 100 && sale.id);
    const ids = { checkoutId: sale.id, eventId: event.id, tierId: tier.id, identityId: fan.id };

    at("hosted test payment");
    await checkout(page, destination, { ...ids });
    at("fan browser return and one paid wallet ticket");
    await page.waitForURL(url => url.origin === origin && !url.searchParams.has("checkout"), { timeout: 300000 });
    const walletTicket = async () => {
      await page.locator(".gameday-pass-cap").getByText(eventName, { exact: true }).waitFor({ timeout });
      await page.locator(".qr-security-box img").waitFor({ timeout });
      const wallet = await get("/api/wallet");
      const paid = one(wallet.direct), ticket = one(wallet.tickets);
      check(paid.id === sale.id && paid.status === "PAID" && paid.orderId && paid.eventId === event.id &&
        paid.tierId === tier.id && paid.quantity === 1 && paid.currency === "USD" && paid.amountCents === 100);
      check(ticket.id && ticket.status === "ACTIVE" && ticket.ownerIdentityId === fan.id &&
        ticket.eventId === event.id && ticket.tierId === tier.id && ticket.orderId === paid.orderId &&
        ticket.faceValueCents === 100);
      return ticket;
    };
    const ticket = await walletTicket();
    const evidence = { ...ids, orderId: ticket.orderId, ticketId: ticket.id };
    at("deployment restart with an issued ticket");
    await restart({ ...evidence });
    at("restored fan session and matching wallet ticket");
    await target();
    check((await account()).id === fan.id);
    await home();
    await nav.getByRole("button", { name: /^Tickets\b/ }).click({ timeout });
    const restored = await walletTicket();
    check(restored.id === ticket.id && restored.orderId === ticket.orderId);

    at("fan logout and wallet access revocation");
    await page.locator(".nav-avatar-btn").click();
    await postFromUI("/api/auth/logout", page.getByRole("button", { name: "Sign out" }));
    await page.getByRole("button", { name: "Request code" }).waitFor({ timeout });
    check(await account() === null);
    check((await page.request.get(api + "/api/wallet", { maxRedirects: 0, timeout })).status() === 401);
    signedIn = false;
    return evidence;
  } catch {
    if (signedIn) await page.request.post(api + "/api/auth/logout", {
      headers: { origin }, maxRedirects: 0, timeout: 10000
    }).catch(() => {});
    throw new Error("Fan trial incomplete at " + step);
  }
}
