import { test } from "@playwright/test";
import { fanTrial } from "./fan.mts";

test("record a first-time fan attempt on a local mobile layout", async ({ browser }) => {
  await fanTrial(browser, 390);
});
