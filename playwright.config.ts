import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { defineConfig } from "@playwright/test";

const host = "127.0.0.1";
const api = "http://" + host + ":4417";
const web = "http://" + host + ":3417";

const example = JSON.parse(readFileSync("site.example.json", "utf8"));

type CompanyRoute = { id: string; host: string; api: string };
function webServer(port: number, config: object = {}, upstream = api, registry: string | CompanyRoute[] = "") {
  return {
    command: `node node_modules/next/dist/bin/next start apps/web -H ${host} -p ${port}`,
    env: {
      COMPANY_ROUTES_FILE: typeof registry === "string" ? registry : "",
      COMPANY_ROUTES_JSON: Array.isArray(registry) ? JSON.stringify(registry) : "",
      API_INTERNAL_URL: upstream, NODE_ENV: "production", SITE_CONFIG_JSON: JSON.stringify(config)
    },
    ...(registry ? { port } : { url: `http://${host}:${port}` }),
    reuseExistingServer: false
  };
}

function sandbox(port: number, company = "", demo = true) {
  return {
    command: "node apps/api/dist/index.js",
    env: {
      HOST: host, PORT: String(port), COMPANY_ID:company, NODE_ENV: "test", PAYMENT_PROVIDER: "mock",
      SEED_DEMO_DATA: String(demo), DEMO_SANDBOX_MODE: String(demo), PROVIDER_PILOT: "false",
      IDENTITY_SMS_URL: "", IDENTITY_SMS_TOKEN: "", IDENTITY_KYC_URL: "", IDENTITY_KYC_TOKEN: "",
      OTP_DELIVERY_URL: "", OTP_DELIVERY_TOKEN: "",
      SITE_CONFIG_JSON: "", DATABASE_URL: "", PGLITE_DATA_DIR: "", REDIS_URL: ""
    },
    url: `http://${host}:${port}/health`,
    reuseExistingServer: false
  };
}

// Each HTTPS rehearsal owns the private API on 4431 for the duration of its test.
export const rehearsalServer = webServer(3431, {}, `http://${host}:4431`);

// Site publishing changes global state. Give the organizer suite its own data
// and rate-limit buckets without relaxing any server-side protections.
export default defineConfig({
  testDir: "./e2e",
  workers: 1,
  use: { baseURL: web, viewport: { width: 1366, height: 900 } },
  webServer: [
    {
      command: "node scripts/demo-companies.mjs 3424",
      url: "http://127.0.0.1:3424/api-proxy/ready",
      reuseExistingServer: false
    },
    sandbox(4426, "hall"),
    sandbox(4427, "other"),
    webServer(3426, {}, api, resolve("test-results/companies.local.json")),
    // The export tests start two private APIs with separate hosting ledgers.
    webServer(3432, {}, "", [
      { id: "alpha", host, api: "http://127.0.0.1:4432" },
      { id: "beta", host: "localhost", api: "http://127.0.0.1:4433" }
    ]),
    rehearsalServer,
    sandbox(4428, "", false),
    webServer(3428, {}, `http://${host}:4428`),
    sandbox(4417),
    // Scanner account switches, keyboard flows and time fixtures share a
    // disposable site independent of the purchase suite's OTP budget.
    sandbox(4436),
    webServer(3436, {}, `http://${host}:4436`),
    sandbox(4422),
    // Gate rehearsals open multiple staff sessions and reconnect after outages.
    sandbox(4434),
    webServer(3434, {}, `http://${host}:4434`),
    // Run translated sign-in flows against an independent rate-limit bucket.
    sandbox(4423),
    webServer(3423, {}, `http://${host}:4423`),
    webServer(3422, {}, `http://${host}:4422`),
    webServer(3417),
    // Keep the branded sites independent of the checkout suite's resets and OTP quota.
    sandbox(4429),
    webServer(3418, {
      ...example,
      site: {
        ...example.site, locale: "fr", currency: "EUR", url: "https://tickets.example.invalid",
        logo: "/branding/logo.png", favicon: "/branding/icon.png"
      },
      home: { ...example.home, banner: "/branding/banner.png" },
      eventArtwork: { "banana-ball-savannah-2026": "/branding/show.png" },
      navigation: ["home", "marketplace", "tickets", "account", "ops", { label: "Info", href: "/info" }],
      footer: { ...example.footer, social: [{ label: "Social", href: "https://social.example.invalid/" }] },
      features: { ...example.features, wallet: false, lottery: false }
    }, `http://${host}:4429`),
    webServer(3421, { features: { marketplace: false, venueOps: false, lottery: false } }, `http://${host}:4429`)
  ]
});
