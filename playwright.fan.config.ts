import { defineConfig } from "@playwright/test";
import trial from "./playwright.trial.config";

export default defineConfig({
  ...trial,
  projects: [
    { name: "scripted", testMatch: "**/fan.spec.mts", timeout: 30000, use: { headless: true } },
    { name: "participant", testMatch: "**/fan.participant.mts" }
  ]
});
