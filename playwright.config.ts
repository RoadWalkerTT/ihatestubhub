import { readFileSync } from "node:fs";
import { defineConfig } from "@playwright/test";

const host = "127.0.0.1";
const api = "http://" + host + ":4417";
const web = "http://" + host + ":3417";

const example = JSON.parse(readFileSync("site.example.json", "utf8"));

function webServer(port: number, config: object = {}) {
  return {
    command: `node node_modules/next/dist/bin/next start apps/web -H ${host} -p ${port}`,
    env: { API_INTERNAL_URL: api, NODE_ENV: "production", SITE_CONFIG_JSON: JSON.stringify(config) },
    url: `http://${host}:${port}`,
    reuseExistingServer: false
  };
}

// Always own the servers. Tests reset only this ephemeral, mock-payment instance.
export default defineConfig({
  testDir: "./e2e",
  workers: 1,
  use: { baseURL: web, viewport: { width: 1366, height: 900 } },
  webServer: [
    {
      command: "node apps/api/dist/index.js",
      env: {
        HOST: host, PORT: "4417", NODE_ENV: "test", PAYMENT_PROVIDER: "mock",
        SEED_DEMO_DATA: "true", DEMO_SANDBOX_MODE: "true",
        SITE_CONFIG_JSON: "", DATABASE_URL: "", PGLITE_DATA_DIR: "", REDIS_URL: ""
      },
      url: api + "/health",
      reuseExistingServer: false
    },
    webServer(3417),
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
    }),
    webServer(3421, { features: { marketplace: false, venueOps: false, lottery: false } })
  ]
});
