import { expect, test, type Page } from "@playwright/test";
import { messagesFor } from "../apps/web/src/lib/operations-messages";
import { outcome, publicationAssistance, runTrial } from "./onboarding.mts";

test.use({ trace: "off", screenshot: "off", video: "off" });

test("the publication target is strictly under 15 minutes and requires public confirmation", () => {
  expect(outcome(undefined, false, false)).toBe("incomplete");
  expect(outcome(1_000, false, true)).toBe("check site or event details");
  expect(outcome(1_000, true, false)).toBe("check site or event details");
  expect(outcome(899_999, true, true)).toBe("under 15 minutes");
  expect(outcome(900_000, true, true)).toBe("15 minutes or longer");
  expect(outcome(900_001, true, true)).toBe("15 minutes or longer");
});

test("missing feedback and help with gate invitations are separate from publishing help", () => {
  expect(publicationAssistance(null)).toBe("unknown");
  expect(publicationAssistance([])).toBe("independent");
  expect(publicationAssistance(["gate"])).toBe("independent");
  for (const step of ["signin", "website", "event"]) {
    expect(publicationAssistance([step, "gate"])).toBe("assisted");
  }
});

async function signIn(studio: Page, brief: Page, locale: "en" | "zh-TW" = "en") {
  const t = messagesFor(locale);
  const button = (name: string) => studio.getByRole("button", { name, exact: true });
  await expect(studio.locator(".work-session select")).toHaveValue(locale);
  await expect(studio).toHaveTitle(t.studio);
  await expect(studio.locator("title")).toHaveCount(1);
  await expect(studio).toHaveURL(/\/organizer$/);
  await studio.getByLabel(t.email, { exact: true }).fill("organizer@example.invalid");
  await button(t.requestCode).click();
  await expect(brief.locator("#code")).toHaveText(/^\d{6}$/);
  await brief.reload();
  await expect(brief.locator("#start")).toBeHidden();
  await expect(brief.locator("#language")).toHaveValue(locale);
  await expect(brief.locator("#language")).toBeDisabled();
  await expect(brief).toHaveTitle(locale === "zh-TW" ? "任務及模擬收件箱" : "Task and test inbox");
  await expect(brief.locator("#code")).toHaveText(/^\d{6}$/);
  expect(await brief.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await studio.getByLabel(t.code, { exact: true }).fill(await brief.locator("#code").innerText());
  await button(t.signIn).click();
  await expect(studio.getByRole("radio", { name: t.communityTemplate })).toBeVisible();
  return { t, button };
}

async function openEditor(studio: Page, brief: Page, locale: "en" | "zh-TW" = "en") {
  const { t, button } = await signIn(studio, brief, locale);
  await studio.getByRole("radio", { name: t.communityTemplate }).check();
  await studio.getByLabel(t.websiteName).fill("Harbor Hall");
  await button(t.openEditor).click();
  await expect(button(t.save)).toBeEnabled();
  await expect(button(t.publish)).toHaveCount(0);

  async function publishWebsite() {
    await button(t.save).click();
    await expect(studio.getByRole("status")).toHaveText(t.saved);
    await button(t.publish).click();
    await button(t.confirmPublish).click();
    await studio.getByRole("button", { name: t.nextEvent }).click();
  }
  return { button, t, publishWebsite };
}

async function publishEvent(studio: Page, t: ReturnType<typeof messagesFor>, capacity: string, fromTeam = false) {
  const form = studio.locator(".work-create");
  if (fromTeam) await form.locator("summary").click();
  await form.getByLabel(t.eventName).fill("Open day");
  if (fromTeam) {
    await form.getByLabel(t.slug).fill("open-day");
    await form.locator('[name="price"]').fill("0");
  } else {
    await expect(form.getByLabel(t.slug)).toHaveValue("open-day");
    await expect(form.getByLabel(t.tier)).toBeHidden();
  }
  await form.getByLabel(t.city, { exact: true }).fill("London");
  await form.getByLabel(t.venue).fill("Harbor Hall");
  await form.getByLabel(t.start).fill("2090-02-01T14:00");
  await form.getByLabel(t.capacity).fill(capacity);
  await form.getByLabel(t.policy).selectOption("UK_FACE_VALUE_CAP");
  await expect(form.getByLabel(t.emailOnly)).not.toBeChecked();
  await form.getByLabel(t.emailOnly).check();
  expect(await studio.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await form.getByRole("button", { name: t.publishEvent, exact: true }).click();
}

async function rehearse(
  studio: Page,
  brief: Page,
  { capacity = "40", locale = "en", invite = true }: {
    capacity?: string;
    locale?: "en" | "zh-TW";
    invite?: boolean;
  } = {}
) {
  const { t, button, publishWebsite } = await openEditor(studio, brief, locale);
  await publishWebsite();
  await publishEvent(studio, t, capacity);
  await expect(studio.getByText(t.eventLive, { exact: false })).toBeVisible();
  const live = studio.getByRole("link", { name: t.viewLive });
  await expect(live).toBeVisible();
  await expect(live).toHaveAttribute("href", "/");
  if (!invite) {
    const opened = studio.waitForEvent("popup");
    await live.click();
    const homepage = await opened;
    await expect(homepage.locator(".poster-title")).toHaveText("Open day");
    await homepage.close();
    await brief.getByRole("button", { name: locale === "zh-TW" ? "完成或停止測試" : "Finish or stop trial" }).click();
    return;
  }
  await studio.reload();
  await expect(studio).toHaveTitle(t.studio);
  await studio.getByLabel(t.staffEmail).fill("GATE@example.invalid");
  await studio.getByLabel(t.gate, { exact: true }).fill("WEST-01 ");
  await button(t.invite).click();
  await expect(studio.getByRole("heading", { name: t.inviteReady })).toBeVisible();
  await brief.locator("#review button").click();
}

test("mobile publication in Traditional Chinese can finish before a gate invitation", async ({ browser }) => {
  const result = await runTrial(browser, { width: 390, height: 844, language: "zh-TW" }, (studio, brief) =>
    rehearse(studio, brief, { locale: "zh-TW", invite: false })
  );
  expect(result).toMatchObject({ publication: "under 15 minutes", locale: "zh-TW", gate: false });
  expect(result.elapsedMs.gate).toBeUndefined();
});

test("a first event created before the website is timed only after the branded listing appears", async ({ browser }) => {
  const result = await runTrial(browser, { width: 1366, height: 900 }, async (studio, brief) => {
    const { button, t, publishWebsite } = await openEditor(studio, brief);
    await button(t.team).click();
    await publishEvent(studio, t, "40", true);
    await expect(studio.locator(".work-create").getByRole("status")).toHaveText(t.created);
    await button(t.getStarted).click();
    await publishWebsite();
    await brief.locator("#review button").click();
  });
  expect(result).toMatchObject({ publication: "under 15 minutes", branded: true, eventMatchesTask: true });
  expect(result.elapsedMs.website).toBeGreaterThan(result.elapsedMs.eventCreated!);
  expect(result.elapsedMs.publicEvent).toBeGreaterThanOrEqual(result.elapsedMs.website!);
});

test("the guide catches hidden events, offers a recovery path and preserves manual addresses", async ({ browser }) => {
  const result = await runTrial(browser, { width: 390, height: 844 }, async (studio, brief) => {
    const { button, t, publishWebsite } = await openEditor(studio, brief);
    const features = studio.getByText(t.region, { exact: true });
    await features.click();
    await studio.getByLabel(t.lottery, { exact: true }).uncheck();
    await publishWebsite();
    await expect(studio.getByText(t.hiddenListing)).toBeVisible();
    await expect(studio.locator(".guide p")).toContainText(t.lottery);
    await expect(button(t.publishEvent)).toHaveCount(0);
    await studio.locator(".guide-links button").first().click();
    await features.click();
    await studio.getByLabel(t.lottery, { exact: true }).check();
    await publishWebsite();
    const form = studio.locator(".work-create");
    const name = form.getByLabel(t.eventName);
    const slug = form.getByLabel(t.slug);
    await name.fill("社區開放日");
    await expect(slug).toHaveValue("event");
    await slug.fill("custom-2027");
    await name.fill("  Café & Live! ");
    await expect(slug).toHaveValue("custom-2027");
    await button(t.suggestSlug).click();
    await expect(slug).toHaveValue("cafe-live");
    await form.locator(".guide-tickets summary").click();
    await expect(form.getByLabel(t.tier)).toBeEditable();
    await expect(form.locator("[name=price]")).toHaveValue("0");
    await expect(form.locator("[name=price]")).not.toBeEditable();
    await brief.getByRole("button", { name: "Finish or stop trial" }).click();
  });
  expect(result.publication).toBe("incomplete");
});

for (const viewport of [
  { width: 1366, height: 900, language: "en" },
  { width: 390, height: 844, language: "en" },
  { width: 1366, height: 900, language: "zh-TW" }
] as const) {
  test(`${viewport.language} organizer rehearsal at ${viewport.width}px verifies a guest-visible first event and assigned gate`, async ({
    browser
  }) => {
    test.setTimeout(60_000);
    const result = await runTrial(browser, viewport, (studio, brief) =>
      rehearse(studio, brief, { locale: viewport.language })
    );
    expect(result).toMatchObject({
      mode: "scripted",
      locale: viewport.language,
      publicationAssistance: "scripted",
      publication: "under 15 minutes",
      branded: true,
      eventMatchesTask: true,
      gate: true,
      help: []
    });
    const times = result.elapsedMs;
    expect(times.signedIn).toBeGreaterThan(0);
    expect(times.draft).toBeGreaterThanOrEqual(times.signedIn!);
    expect(times.website).toBeGreaterThanOrEqual(times.draft!);
    expect(times.eventCreated).toBeGreaterThanOrEqual(times.website!);
    expect(times.publicEvent).toBeGreaterThanOrEqual(times.eventCreated!);
    expect(times.gate).toBeGreaterThanOrEqual(times.eventCreated!);
  });
}

test("a fast publication with the wrong capacity misses the trial target", async ({ browser }) => {
  const result = await runTrial(browser, { width: 1366, height: 900 }, (studio, brief) =>
    rehearse(studio, brief, { capacity: "4" })
  );
  expect(result.elapsedMs.publicEvent).toBeGreaterThan(0);
  expect(result).toMatchObject({
    publication: "check site or event details",
    branded: true,
    eventMatchesTask: false,
    gate: true
  });
});

test("a participant stopping at sign-in stays incomplete and can record help", async ({ browser }) => {
  const result = await runTrial(browser, { width: 1366, height: 900 }, async (_, brief) => {
    await brief.getByLabel("Signing in").check();
    await brief.reload();
    await expect(brief.getByLabel("Signing in")).toBeChecked();
    await brief.getByRole("button", { name: "Finish or stop trial" }).click();
  });
  expect(result).toMatchObject({ publication: "incomplete", branded: false, gate: false, help: ["signin"] });
});
