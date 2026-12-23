// Opt-in operator rehearsal. No real customer data, billing, or public demo API.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { get } from "node:https";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";
import { portNumber } from "./install-fixture.mjs";
import { withQuickTunnel } from "./ticket-tunnel.mjs";
import { publicSiteAgent } from "./setup-public.mjs";
import { createVenueFixture } from "./venue-fixture.mjs";
import { venueCameraGateway, venueGateway, venuePairGateway, localServer } from "./venue-gateway.mjs";
import { venueConsole } from "./venue-console.mjs";
import { venuePairConsole } from "./venue-pair-console.mjs";
import { venueCameraConsole } from "./venue-camera-console.mjs";

const args = process.argv.slice(2);
const twoPhones = args.length === 1 && args[0] === "--two-phones";
const camera = args.length === 1 && args[0] === "--camera";
if (args.length && !twoPhones && !camera) {
  console.error("Usage: npm run trial:venue [-- --two-phones | --camera]");
  process.exit(1);
}

const abort = new AbortController();
const signal = abort.signal;
const stop = () => abort.abort();
const deadline = Date.now() + 40 * 60000;
const timer = setTimeout(stop, deadline - Date.now());
let phase = "preflight";
function stage(name) {
  phase = name;
  console.log("Venue trial — " + name);
}

async function verifyTunnel(origin, proof) {
  // Give the new hostname time to propagate before caching a negative answer.
  // Keep the checked DNS addresses bound to the TLS connection.
  await sleep(15000, undefined, { signal });
  let last;
  for (let i = 0; i < 75; i++) {
    let agent;
    try {
      agent = await publicSiteAgent(new URL(origin).hostname);
      const valid = await new Promise((resolve, reject) => {
        const req = get(origin + "/probe", {
          agent, signal: AbortSignal.any([signal, AbortSignal.timeout(6000)])
        }, res => {
          let body = "";
          res.on("data", part => {
            body += part;
            if (body.length > proof.length) res.destroy(new Error());
          });
          res.on("error", reject);
          res.on("end", () => resolve(res.statusCode === 200 && body === proof));
        });
        req.on("error", reject);
      });
      if (valid) return;
    } catch {
      const step = agent ? "public TLS" : "public DNS";
      if (last !== step) console.log("Waiting for " + step + ".");
      last = step;
    } finally {
      agent?.destroy();
    }
    await sleep(4000, undefined, { signal });
  }
  throw new Error("Tunnel did not reach the trial.");
}

async function reachable(url, check) {
  let last;
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(url, { redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(4500)]) });
      if (res.ok && check(await res.text())) return;
      if (last !== res.status) console.log("Readiness returned HTTP " + res.status);
      last = res.status;
    } catch (error) {
      const code = error.cause?.code;
      if (["ENOTFOUND", "ECONNREFUSED", "ETIMEDOUT", "EAI_AGAIN"].includes(code) && code !== last)
        console.log("Waiting for readiness (" + code + ").");
      last = code;
    }
    await sleep(1000, undefined, { signal });
  }
  throw new Error("Website unavailable.");
}

async function run() {
  let fixture, web, phone, gateway, panel, browser;
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const env = {};
  for (const key of ["PATH", "HOME", "TMPDIR", "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "SystemRoot"])
    if (process.env[key]) env[key] = process.env[key];
  try {
    stage("isolated direct, lottery and offline test tickets");
    fixture = await createVenueFixture({ camera });
    const port = await portNumber();
    const webOrigin = "http://127.0.0.1:" + port;
    const createGateway = camera ? venueCameraGateway : twoPhones ? venuePairGateway : venueGateway;
    gateway = createGateway({ fixture, webOrigin });
    phone = await localServer(gateway.handle);
    stage("production staff website on loopback");
    // The only upstream for page rendering is our private gateway, which
    // declines site overrides. The staff API uses the isolated application.
    web = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "apps/web",
      "-H", "127.0.0.1", "-p", String(port)], {
      stdio: "ignore",
      env: { ...env, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1",
        API_INTERNAL_URL: phone.origin, SITE_CONFIG_JSON: "{}", COMPANY_ROUTES_FILE: "", COMPANY_ROUTES_JSON: "",
        COMPANY_REGISTRY_URL: "", COMPANY_REGISTRY_TOKEN_FILE: "" }
    });
    web.once("exit", stop);
    web.once("error", stop);
    await reachable(webOrigin + "/staff", html => html.includes("/_next/static/"));
    browser = await chromium.launch({ headless: false, env });
    browser.once("disconnected", stop);
    await withQuickTunnel({
      port: phone.port, binary: process.env.VENUE_CLOUDFLARED || "cloudflared", stage, signal
    }, async origin => {
      gateway.bind(origin);
      stage("verify that the public hostname reaches this rehearsal");
      await verifyTunnel(origin, gateway.proof);
      stage("local pairing display");
      let done;
      const createConsole = camera ? venueCameraConsole : twoPhones ? venuePairConsole : venueConsole;
      panel = await createConsole({ gateway, fixture, deadline, onFinish() { done = true; } });
      const page = await browser.newPage({ viewport: null });
      page.once("close", stop);
      await page.context().addCookies([panel.cookie]);
      await page.goto(panel.origin);
      await page.locator("img").first().waitFor({ state: "visible", timeout: 18000 });
      await page.bringToFront();
      stage(twoPhones ? "pair two separate phones at gates A and B" :
        "scan the pairing image on this computer with one phone");
      let last;
      while (!done) {
        const state = await gateway.state();
        const message = camera
          ? [state.paired ? "paired" : "waiting", "expired rejection " + state.expired,
            "renewed admission " + state.rotated, "receipts " + state.receipts, "retired " + state.retired].join(", ")
          : twoPhones
          ? state.lanes.map(row => row.gateId + (row.paired ? " paired" : " waiting")).join(", ") +
            " · admissions " + state.admitted + ", pending " + state.pending + ", conflicts " + state.conflicts +
            ", reviewed " + state.reviewed + ", retired " + state.lanes.reduce((n, row) => n + row.retired, 0)
          : (state.paired ? "paired " : "waiting ") + state.events.map(row =>
            [row.admitted, row.duplicates, row.offline, row.pending, row.conflicts, row.retired].join("/")).join(" ");
        if (last !== message) {
          console.log(message);
          last = message;
        }
        await sleep(1200, undefined, { signal });
      }
      if (!(await gateway.state()).ready) throw new Error("Unreconciled device.");
      await sleep(1600);
    });
  } finally {
    clearTimeout(timer);
    gateway?.close();
    phone?.close();
    panel?.close();
    await browser?.close().catch(() => {});
    if (web?.pid && web.exitCode === null && web.signalCode === null) {
      const exited = once(web, "exit");
      web.kill("SIGTERM");
      const force = setTimeout(() => web.kill("SIGKILL"), 4500);
      try { await exited; } finally { clearTimeout(force); }
    }
    await fixture?.close();
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

try {
  await run();
  console.log(camera
    ? "Expired QR rejected, renewed QR admitted once and scanner retired. Confirm camera permissions and lighting with the operator."
    : twoPhones
    ? "Two-gate trial passed. One signed offline admission, one reviewed duplicate, both queues cleared and both scanners retired."
    : "Venue trial passed. Three admissions, three signed receipts, duplicate denied, offline batch synced and scanner retired.");
} catch {
  console.error("Venue trial incomplete at " + phase + ". Inspect the device before repeating with new test tickets.");
  process.exitCode = 1;
}
