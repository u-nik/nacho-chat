import type { Locator } from "@playwright/test";
import { createSpace, openView, signUp } from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/keycloak.ts";

// Workflows on a schedule (docs/specification.md 3.25): set up every Monday at nine in the editor, the next run shows
// in the reader's own time, and another time zone moves it.

/** When a time is in a zone, as weekday and time of day: "Monday 09:00". */
function wallClock(iso: string, zone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    weekday: "long",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
    .format(new Date(iso))
    .replace(",", "");
}

/** The time the editor says the workflow runs next, once it says so. */
async function nextRun(editor: Locator): Promise<string> {
  const note = editor.getByTestId("workflow-schedule-note");
  await expect(note).toHaveAttribute("data-kind", "next");
  const at = await note.getByRole("status").getAttribute("data-at");
  expect(at).not.toBeNull();
  return at ?? "";
}

/** Saves the editor's form and waits for the saved record: its version changes, and nothing is left unsaved. */
async function save(editor: Locator): Promise<void> {
  const form = editor.getByTestId("workflow-form");
  const before = (await form.getAttribute("data-etag")) ?? "";
  await editor.getByTestId("workflow-save").click();
  await expect(form).not.toHaveAttribute("data-etag", before);
  await expect(form).not.toHaveAttribute("data-unsaved");
}

test("a weekly workflow shows its next run, and another time zone moves it", async ({ page }) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await openView(page, "workflows");
  await page.getByTestId("workflow-create").click();
  const dialog = page.getByTestId("create-workflow-dialog");
  await dialog.getByTestId("workflow-name-input").fill("Wochenplan");
  await dialog.getByTestId("workflow-bot-name-input").fill("Planer");
  await dialog.getByTestId("create-workflow-submit").click();
  const editor = page.getByTestId("workflow-editor");
  await expect(editor.getByTestId("workflow-form")).toBeVisible();
  await editor.getByTestId("workflow-time-zone").selectOption("Europe/Berlin");

  // "On a schedule" starts every Monday at nine, in the time zone of "About", which stands next to the time.
  await editor.getByTestId("workflow-trigger-kind").selectOption("schedule");
  const schedule = editor.getByTestId("trigger-schedule");
  await expect(schedule.getByTestId("trigger-repeat")).toHaveValue("weekly");
  await expect(schedule.getByTestId("trigger-time")).toHaveValue("09:00");
  await expect(schedule.locator('[data-testid="trigger-weekday"][data-day="monday"]')).toBeChecked();
  await expect(schedule.locator('[data-testid="trigger-weekday"][data-day="friday"]')).not.toBeChecked();
  await expect(schedule.getByTestId("trigger-time-zone")).toHaveAttribute("data-zone", "Europe/Berlin");
  await expect(editor.getByTestId("workflow-schedule-note")).toHaveAttribute("data-kind", "draft");
  // Saving a draft plans nothing: no line says it would.
  await expect(editor.getByTestId("workflow-schedule-unsaved")).toHaveCount(0);

  // Without a weekday it is not published; the error stands at the weekdays.
  await schedule.locator('[data-testid="trigger-weekday"][data-day="monday"]').click();
  await editor.getByTestId("workflow-step-add").click();
  await page.locator('[data-testid="workflow-step-type"][data-type="send_message"]').click();
  const card = editor.getByTestId("workflow-step");
  const text = card.getByTestId("step-text");
  await text.fill("Was steht diese Woche an? ");
  // What a schedule provides and nothing else: nobody started the run.
  await card.getByTestId("step-insert-variable").click();
  await expect(page.locator('[data-testid="step-variable"][data-name="trigger.member"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="step-variable"][data-name="trigger.channel"]')).toBeVisible();
  // trigger.time is the time the run was planned for, and the menu says so (one name for every field, useVariableNames).
  const planned = page.locator('[data-testid="step-variable"][data-name="trigger.time"]');
  await expect(planned).toContainText("Geplante Zeit des Laufs");
  await expect(planned).not.toContainText("Start des Laufs");
  await planned.click();
  await expect(text).toHaveValue("Was steht diese Woche an? {{trigger.time}}");
  await save(editor);
  await editor.getByTestId("workflow-publish").click();
  await expect(schedule.getByTestId("trigger-weekdays-error")).toHaveAttribute("data-code", "required");

  await schedule.locator('[data-testid="trigger-weekday"][data-day="monday"]').click();
  await save(editor);
  await editor.getByTestId("workflow-publish").click();
  await expect(page.getByTestId("toast-workflow-published")).toBeVisible();
  const berlin = await nextRun(editor);
  expect(wallClock(berlin, "Europe/Berlin")).toBe("Monday 09:00");
  expect(new Date(berlin).getTime()).toBeGreaterThan(Date.now());

  // "Change" next to the time leads to the time zone; New York moves the next run to Monday at nine there.
  await schedule.getByTestId("trigger-time-zone-change").click();
  await expect(editor.getByTestId("workflow-time-zone")).toBeFocused();
  await editor.getByTestId("workflow-time-zone").selectOption("America/New_York");
  await expect(schedule.getByTestId("trigger-time-zone")).toHaveAttribute("data-zone", "America/New_York");
  // Until it is saved, the published workflow shows the next run it has, and says that saving works it out anew.
  await expect(editor.getByTestId("workflow-schedule-note").getByRole("status")).toHaveAttribute("data-at", berlin);
  await expect(editor.getByTestId("workflow-schedule-unsaved")).toBeVisible();
  await save(editor);
  await expect
    .poll(async () => editor.getByTestId("workflow-schedule-note").getByRole("status").getAttribute("data-at"))
    .not.toBe(berlin);
  const york = await nextRun(editor);
  expect(wallClock(york, "America/New_York")).toBe("Monday 09:00");

  // The list shows it as well.
  await openView(page, "workflows");
  await expect(page.locator('[data-testid="workflow-row"][data-name="Wochenplan"]')).toHaveAttribute(
    "data-next-run-at",
    york,
  );
});
