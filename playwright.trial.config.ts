import { defineConfig } from "@playwright/test";
import { rehearsalServer } from "./playwright.config";

// A separate entry point keeps human trials out of CI and disables browser recordings.
export default defineConfig({
  testDir: "./e2e",
  projects: [
    { name: "scripted", testMatch: "**/onboarding.spec.mts", timeout: 60_000, use: { headless: true } },
    { name: "participant", testMatch: "**/onboarding.participant.mts" }
  ],
  workers: 1,
  retries: 0,
  timeout: 35 * 60_000,
  reporter: "list",
  use: { headless: false, trace: "off", video: "off", screenshot: "off" },
  webServer: rehearsalServer
});
