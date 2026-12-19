import { defineConfig } from "@playwright/test";

const host = "127.0.0.1";
const api = "http://" + host + ":4417";
const web = "http://" + host + ":3417";

// Always own both servers. Tests reset only this ephemeral, mock-payment instance.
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
        DATABASE_URL: "", PGLITE_DATA_DIR: "", REDIS_URL: ""
      },
      url: api + "/health",
      reuseExistingServer: false
    },
    {
      command: "node node_modules/next/dist/bin/next start apps/web -H 127.0.0.1 -p 3417",
      env: { API_INTERNAL_URL: api, NODE_ENV: "production" },
      url: web,
      reuseExistingServer: false
    }
  ]
});
