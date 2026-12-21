import { chromium, test } from "@playwright/test";
import { runTrial } from "./onboarding.mts";

test("record one local trial with a first-time organizer", async ({ browser }) => {
  // The participant sees only the brief and studio. Public verification stays in the background.
  const guest = await chromium.launch({ headless: true });
  try {
    await runTrial(browser, { width: 1366, height: 900 }, undefined, guest);
  } finally {
    await guest.close();
  }
});
