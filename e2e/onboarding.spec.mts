import { expect, test, type Page } from "@playwright/test";
import { messagesFor } from "../apps/web/src/lib/operations-messages";
import { outcome, runTrial } from "./onboarding.mts";

test("the publication target is strictly under 15 minutes and requires public confirmation", () => {
  expect(outcome(undefined, false, false)).toBe("incomplete");
  expect(outcome(1_000, false, true)).toBe("check site or event details");
  expect(outcome(1_000, true, false)).toBe("check site or event details");
  expect(outcome(899_999, true, true)).toBe("under 15 minutes");
  expect(outcome(900_000, true, true)).toBe("15 minutes or longer");
  expect(outcome(900_001, true, true)).toBe("15 minutes or longer");
});

async function rehearse(studio: Page, brief: Page, capacity = "40") {
  const t = messagesFor("en");
  const button = (name: string) => studio.getByRole("button", { name, exact: true });
  await studio.getByLabel(t.email, { exact: true }).fill("organizer@example.invalid");
  await button(t.requestCode).click();
  await expect(brief.locator("#code")).toHaveText(/^\d{6}$/);
  await brief.reload();
  await expect(brief.locator("#start")).toBeHidden();
  await studio.getByLabel(t.code, { exact: true }).fill(await brief.locator("#code").innerText());
  await button(t.signIn).click();
  await studio.getByRole("radio", { name: /Community/ }).check();
  await studio.getByLabel(t.websiteName).fill("Harbor Hall");
  await button(t.openEditor).click();
  await button(t.save).click();
  await button(t.publish).click();
  await button(t.confirmPublish).click();
  await studio.getByRole("button", { name: /Continue to event/ }).click();
  const form = studio.locator(".work-create");
  await form.getByLabel(t.eventName).fill("Open day");
  await form.getByLabel(t.slug).fill("open-day");
  await form.getByLabel(t.city, { exact: true }).fill("London");
  await form.getByLabel(t.venue).fill("Harbor Hall");
  await form.getByLabel(t.start).fill("2090-02-01T14:00");
  await form.getByLabel(t.capacity).fill(capacity);
  await form.getByLabel(t.policy).selectOption("UK_FACE_VALUE_CAP");
  await form.getByLabel(t.emailOnly).check();
  await button(t.publishEvent).click();
  await expect(studio.getByText(t.eventLive, { exact: false })).toBeVisible();
  await studio.reload();
  await studio.getByLabel(t.staffEmail).fill("gate@example.invalid");
  await studio.getByLabel(t.gate, { exact: true }).fill("WEST-01");
  await button(t.invite).click();
  await expect(studio.getByRole("heading", { name: t.inviteReady })).toBeVisible();
  await brief.getByRole("button", { name: "Finish or stop trial" }).click();
}

for (const viewport of [
  { width: 1366, height: 900 },
  { width: 390, height: 844 }
]) {
  test(`scripted organizer rehearsal at ${viewport.width}px verifies a guest-visible first event and assigned gate`, async ({
    browser
  }) => {
    test.setTimeout(60_000);
    const result = await runTrial(browser, viewport, rehearse);
    expect(result).toMatchObject({
      mode: "scripted",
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
    rehearse(studio, brief, "4")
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
    await brief.getByRole("button", { name: "Finish or stop trial" }).click();
  });
  expect(result).toMatchObject({ publication: "incomplete", branded: false, gate: false, help: ["signin"] });
});
