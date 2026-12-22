// Render the actual plugin and theme section. Playwright serves their output
// from a partner origin and routes ticket requests to the local web build.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium, expect } from "@playwright/test";
import { localDocker } from "./company-stack.mjs";
import { portNumber } from "./install-fixture.mjs";

const tickets = "https://tickets.example";
const partner = "https://store.example";
const event = "banana-ball-savannah-2026";
const title = 'Tickets & "Offers"';
const cases = {
  list: {},
  button: { event, title, locale: "zh-TW", layout: "button", origin: "https://other.example" },
  details: { event, limit: 1, locale: "ja" },
  special: { event: 'away?locale=de&other=1#two', title: 'x" onload="alert(1)' },
  missing: { layout: "button" },
  large: { limit: 21 },
  long: { event: "x".repeat(161) },
  unknown: { locale: "en&other=1" }
};

function render(file, script, options, image, command) {
  // Only these two public files enter the container. No host filesystem mount.
  const archive = execFileSync("tar", ["--format=ustar", "-cf", "-", "examples/" + file, "scripts/storefronts/" + script], {
    env: { PATH: process.env.PATH, COPYFILE_DISABLE: "1" }
  });
  const output = execFileSync("docker", [
    "run", "--rm", "--read-only", "--user", "65534", "--cap-drop=ALL", "--tmpfs", "/tmp",
    "-i", "-e", "TEST_CASES=" + JSON.stringify(cases), ...options, "--entrypoint", "sh", image,
    "-c", "cd /tmp && tar xf - && " + command + " scripts/storefronts/" + script
  ], {
    env: localDocker(), input: archive, encoding: "utf8", timeout: 180000
  });
  const html = JSON.parse(output);
  for (const name of ["missing", "large", "long", "unknown"]) assert.equal(html[name], "");
  return html;
}

const samples = {
  wordpress: render("wordpress/fair-tickets.php", "wordpress.php",
    ["--network", "none"], "wordpress:7.2-php8.3-fpm-alpine", "php"),
  shopify: render("shopify/fair-tickets.liquid", "shopify.rb", ["-e", "GEM_HOME=/tmp/gems", "-e", "HOME=/tmp"],
    "ruby:3.4-alpine", "gem install liquid -v 5.14.1 --no-document --conservative >/dev/null && ruby")
};

const host = "127.0.0.1";
const children = [];
async function start(args, port, settings, path) {
  const child = spawn(process.execPath, args, {
    env: { PATH: process.env.PATH, HOST: host, PORT: String(port), ...settings },
    stdio: "ignore"
  });
  children.push(child);
  const origin = "http://" + host + ":" + port;
  for (let i = 0; i < 150 && child.exitCode === null; i++) {
    const ready = await fetch(origin + path, { signal: AbortSignal.timeout(2000) }).catch(() => null);
    await ready?.body?.cancel();
    if (ready?.ok) return origin;
    await sleep(200);
  }
  throw new Error("Local test service unavailable. Run npm run build first.");
}

async function check(browser, name, rendered, web) {
  const context = await browser.newContext({ viewport: { width: 375, height: 740 } });
  const page = await context.newPage();
  let blocked = false;
  const requests = [];
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin === partner && Object.hasOwn(rendered, url.pathname.slice(1))) {
      const html = rendered[url.pathname.slice(1)];
      return route.fulfill({ contentType: "text/html", body: '<!doctype html><meta charset="utf-8">' + html });
    }
    if (url.origin !== tickets) return route.abort();
    requests.push(url.pathname);
    if (url.pathname === "/embed") {
      assert.equal(route.request().headers().referer, undefined);
      if (blocked) return route.abort();
    }
    const response = await route.fetch({ url: web + url.pathname + url.search, maxRedirects: 0 });
    await route.fulfill({ response });
  });
  const frame = page.frameLocator("iframe");
  const fallback = page.getByRole("link");
  await page.goto(partner + "/list");
  await expect(frame.getByRole("link")).toHaveCount(3);
  await expect(fallback).toHaveAttribute("href", tickets + "/?locale=en");
  assert.ok(await frame.getByRole("main").evaluate(el => el.scrollWidth <= el.clientWidth));

  await page.goto(partner + "/details");
  await expect(frame.getByRole("main")).toHaveAttribute("lang", "ja");
  await expect(frame.getByRole("listitem")).toHaveCount(1);
  await page.goto(partner + "/special");
  await expect(page.locator("[onload]")).toHaveCount(0);
  await expect(frame.getByRole("status")).toBeVisible();
  const encoded = new URL(await page.locator("iframe").getAttribute("src"));
  assert.equal(encoded.origin, tickets);
  assert.equal(encoded.searchParams.get("event"), cases.special.event);
  assert.equal(encoded.searchParams.has("other"), false);

  await page.goto(partner + "/button");
  await expect(page.locator("iframe")).toHaveAttribute("title", title);
  await expect(fallback).toHaveText(title);
  await expect(fallback).toHaveAttribute("href", tickets + "/?locale=zh-TW&event=" + event);
  await expect(fallback).toHaveAttribute("rel", "noopener noreferrer");
  await expect(frame.getByRole("main")).toHaveAttribute("lang", "zh-TW");
  await expect(frame.getByRole("link")).toContainText("Savannah");
  await expect(frame.getByRole("list")).toHaveCount(0);
  assert.ok(!requests.some(path => path.startsWith("/api-proxy/")));
  async function checkSelection(link) {
    const [popup] = await Promise.all([page.waitForEvent("popup"), link.click()]);
    await expect(popup.locator(".selection-white-card")).toContainText("Savannah");
    assert.equal(new URL(popup.url()).origin, tickets);
    assert.equal(new URL(popup.url()).searchParams.get("locale"), "zh-TW");
    assert.equal(await popup.evaluate(() => window.opener === null), true);
    await popup.close();
  }
  await checkSelection(frame.getByRole("link"));
  blocked = true;
  await Promise.all([page.waitForEvent("requestfailed", req => new URL(req.url()).pathname === "/embed"), page.reload()]);
  await checkSelection(fallback);
  await context.close();
  console.log(name + " passed list, details, input handling, ticket selection and blocked-frame fallback.");
}

let browser;
try {
  const api = await start(["apps/api/dist/index.js"], await portNumber(), {
    NODE_ENV: "test", PAYMENT_PROVIDER: "mock", SEED_DEMO_DATA: "true", DEMO_SANDBOX_MODE: "true"
  }, "/health");
  const port = await portNumber();
  const web = await start(["node_modules/next/dist/bin/next", "start", "apps/web", "-H", host, "-p", String(port)], port, {
    NODE_ENV: "production", API_INTERNAL_URL: api, NEXT_TELEMETRY_DISABLED: "1"
  }, "/embed/v1/events");
  browser = await chromium.launch();
  for (const [name, rendered] of Object.entries(samples)) await check(browser, name, rendered, web);
} finally {
  await browser?.close();
  for (const child of children) child.kill();
}
