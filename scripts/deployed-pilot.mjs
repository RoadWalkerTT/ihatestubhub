// The browser and provider client stay on the operator's machine. An isolated
// installer owns the stack, fixture, private relay and database assertions.
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";
import Stripe from "stripe";
import { z } from "zod";
import { stripeMode } from "../apps/api/dist/readiness.js";
import { verifyForwardingAccount } from "./provider-checks.mjs";
import { stripeCli } from "./stripe-sandbox.mjs";
import { withTicketEndpoint } from "./ticket-endpoint.mjs";
import { expireUnpaid, sessionFor } from "./ticket-hosted-sale.mjs";
import { waitFor } from "./ticket-public-gateway.mjs";
import { resend, withVerifiedTunnel } from "./ticket-public.mjs";
import { ticketCredentials } from "./ticket-sandbox.mjs";
import { pendingSale, prepareSale, saleEvidence } from "./deployed-evidence.mjs";
import { buyTicket } from "./deployed-fan.mjs";
import { deploymentGateway } from "./deployed-gateway.mjs";
import { withDeployment } from "./deployed-stack.mjs";

function check(value) {
  if (!value) throw new Error("Unexpected deployment trial state.");
}

export function deploymentSettings(env) {
  const { key } = ticketCredentials(env);
  const email = z.email().parse(env.PILOT_INBOX?.trim().toLowerCase());
  const url = env.PILOT_OTP_DELIVERY_URL;
  const site = URL.parse(url);
  const token = env.PILOT_OTP_DELIVERY_TOKEN?.trim();
  check(stripeMode(key) === "test");
  check(site?.protocol === "https:" && !site.username && !site.password && !site.hash && !site.search &&
    typeof token === "string" && token.trim() && token !== key);
  return { email, mail: { url, token } };
}

function localDeployment(options, run) {
  check(options.mail);
  return withDeployment(options, async ({ port, compose, restart }) => {
    const fixture = prepareSale({ compose });
    return run({
      fixture, port, restart,
      pending: () => pendingSale({ compose, eventId: fixture.eventId }),
      evidence: args => saleEvidence({ ...args, email: options.email, eventId: fixture.eventId, compose })
    });
  });
}

export async function verifySession({ stripe, origin, sale }, paid) {
  const session = await sessionFor(stripe, sale);
  const back = origin + "/?checkout=" + sale.id;
  check(session.success_url === back && session.cancel_url === back + "&cancelled=1");
  if (!paid) {
    const url = URL.parse(session.url);
    check(session.status === "open" && session.payment_status === "unpaid" &&
      url?.origin === "https://checkout.stripe.com" && !url.username && !url.password);
    return session.url;
  }
  const intent = session.payment_intent;
  check(session.status === "complete" && session.payment_status === "paid" &&
    intent?.id?.startsWith("pi_") && intent.status === "succeeded" && intent.livemode === false &&
    intent.amount_received === 100 && intent.currency === "usd" && intent.metadata?.checkoutId === sale.id);
  return intent.id;
}

async function exercise({ target, stripe, server, key, secret, origin, endpointId,
  headless, email, stage, readCode, pay, signal }) {
  const { fixture, port, pending, evidence, restart } = target;
  const access = server.bind({ origin, port, secret });
  const env = {};
  for (const name of ["PATH", "HOME", "TMPDIR", "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "SystemRoot"])
    if (process.env[name]) env[name] = process.env[name];
  stage("private Chromium profile");
  const browser = await chromium.launch({ headless, env });
  const close = () => browser.close().catch(() => {});
  signal.addEventListener("abort", close, { once: true });
  let sale, receipt, started = false;
  try {
    signal.throwIfAborted();
    const page = await browser.newPage({ locale: "en-US", viewport: { width: 1280, height: 900 } });
    await page.context().addCookies([access]);
    await buyTicket({
      page, origin, eventName: fixture.eventName, email, stage,
      readCode: () => readCode(target.receive, signal),
      beforePurchase() { started = true; },
      async checkout(page, destination, ids) {
        const reservation = await pending();
        check(reservation?.checkoutId === ids.checkoutId && ids.eventId === fixture.eventId && ids.tierId === fixture.tierId);
        sale = { id: ids.checkoutId, sessionId: reservation.sessionId };
        server.expect(reservation);
        const hosted = await verifySession({ stripe, origin, sale }, false);
        // Match the first navigation to the provider's opaque URL, even if
        // Stripe has since redirected the page within its hosted checkout.
        check(destination === hosted.split("#")[0]);
        signal.throwIfAborted();
        await pay(page, signal);
      },
      async restart() {
        stage("registered signed payment and HTTPS return");
        const eventId = await waitFor(server.completed, signal);
        check(server.returned());
        const paymentIntentId = await verifySession({ stripe, origin, sale }, true);
        receipt = { paymentIntentId, sessionId: sale.sessionId };
        stage("one PostgreSQL order, seat and ticket before restart");
        await evidence(receipt);
        stage("restart production API and web");
        await restart();
        await evidence(receipt);
        stage("provider redelivery after restart");
        await sleep(1200, undefined, { signal });
        server.armRedelivery();
        await resend({ key, eventId, endpointId, signal });
        await waitFor(server.redelivered, signal);
        await evidence(receipt);
      }
    });
    stage("revoked PostgreSQL session and unique issuance");
    await evidence({ ...receipt, loggedOut: true });
  } finally {
    signal.removeEventListener("abort", close);
    await close();
    if (started && !receipt) {
      try {
        if (!sale) {
          const reservation = await pending();
          check(reservation?.sessionId && reservation.checkoutId);
          sale = { id: reservation.checkoutId, sessionId: reservation.sessionId };
        }
        await expireUnpaid(stripe, sale);
      } catch {
        stage("unconfirmed reservation cleanup, inspect the sandbox");
        throw new Error("Check the dedicated test reservation.");
      }
    }
  }
}

export async function deployedPilot({
  env, email, mail, readCode, pay, stage, signal = AbortSignal.timeout(20 * 60 * 1000),
  binary, headless = false, deploy = localDeployment
}) {
  stage("dedicated ticket sandbox and deployment inputs");
  const { key, account } = ticketCredentials(env);
  check(stripeMode(key) === "test" && z.email().safeParse(email).success && typeof readCode === "function" && typeof pay === "function");
  if (deploy === localDeployment) check(mail?.url && mail.token);
  const stripe = new Stripe(key, { timeout: 15000, maxNetworkRetries: 1 });
  await verifyForwardingAccount(stripe, account);
  execFileSync(stripeCli, ["--version"], { timeout: 5000, env: { PATH: process.env.PATH }, stdio: "pipe" });
  const server = await deploymentGateway();
  try {
    await withVerifiedTunnel({ server, stage, signal, binary }, async origin => {
      await withTicketEndpoint({ stripe, origin, stage }, ({ secret, endpointId }) =>
        deploy({ origin, key, secret, email, mail, stage }, target =>
          exercise({ target, stripe, server, key, secret, origin, endpointId,
            headless, email, stage, readCode, pay, signal })));
      stage("temporary Stripe endpoint removed");
    });
  } finally {
    server.close();
  }
}
