import type { Locator, Page } from "@playwright/test";
import { confirmAlert } from "./support/app.ts";
import { history, sendMessage, spaceWithTwo } from "./support/chat.ts";
import { expectField, projectComposer } from "./support/composer.ts";
import { expect, test } from "./support/fixtures.ts";
import { alsoChoice, holdSend, inHistory, mainInput, openThread, thread, threadInput } from "./support/interaction.ts";
import { unique } from "./support/unique.ts";

// The scheduled messages go out on the server's clock: a test that waits for one waits for real minutes.
const ARRIVAL_TIMEOUT_MS = 180_000;
// Sending now runs through the same worker as a due message; it does not wait for a minute.
const SENT_NOW_TIMEOUT_MS = 30_000;

/** What the date field and the time field of the page hold for an instant, and the instant itself. */
interface Fields {
  date: string;
  time: string;
  iso: string;
}

/**
 * The fields for a time in the page's time zone: `ahead` milliseconds from the page's now, rounded up to the next full
 * minute, since a time field takes no seconds. With `days`, `hours` and `minutes`: that many days from today, at that
 * time.
 */
async function fieldsAt(
  page: Page,
  at: { ahead: number } | { days: number; hours: number; minutes: number },
): Promise<Fields> {
  return page.evaluate((wanted): Fields => {
    const now = new Date();
    let instant: Date;
    if ("ahead" in wanted) {
      instant = new Date(now.getTime() + wanted.ahead);
      if (instant.getSeconds() !== 0 || instant.getMilliseconds() !== 0) {
        instant.setSeconds(60, 0);
      }
    } else {
      instant = new Date(now.getFullYear(), now.getMonth(), now.getDate() + wanted.days, wanted.hours, wanted.minutes);
    }
    const pad = (value: number) => String(value).padStart(2, "0");
    return {
      date: `${instant.getFullYear()}-${pad(instant.getMonth() + 1)}-${pad(instant.getDate())}`,
      time: `${pad(instant.getHours())}:${pad(instant.getMinutes())}`,
      iso: instant.toISOString(),
    };
  }, at);
}

/** Fills the open form with day and time and submits it. */
async function pickTime(page: Page, form: Locator, fields: Fields): Promise<void> {
  await form.getByTestId("schedule-date").fill(fields.date);
  await form.getByTestId("schedule-time").fill(fields.time);
  await form.getByTestId("schedule-submit").click();
}

/** The row of a scheduled message in the "Scheduled" view, found by its text. */
function scheduledRow(page: Page, text: string): Locator {
  return page.getByTestId("scheduled-row").filter({ hasText: text });
}

/** The point in time of a row, as the server stores it. */
async function sendAtOf(row: Locator): Promise<number> {
  return Date.parse((await row.getAttribute("data-send-at")) ?? "");
}

/** A message from the history of the page, found by its text. */
function received(page: Page, text: string): Locator {
  return history(page).getByTestId("message-body").filter({ hasText: text });
}

/** Opens "Send later" at a composer and picks one of the suggested times. */
async function scheduleSuggested(
  page: Page,
  composer: Locator,
  text: string,
  kind: "inOneHour" | "tomorrow",
): Promise<void> {
  const input = composer.getByTestId("composer-input");
  await input.fill(text);
  const menu = await holdSend(page, composer);
  await menu.locator(`[data-testid="send-later-option"][data-kind="${kind}"]`).click();
  await expect(page.getByTestId("toast-scheduled").last()).toBeVisible();
  await expectField(input).toHaveValue("");
  // Work goes on in the field, not at the disabled button.
  await expect(input).toBeFocused();
}

test("a message scheduled for a picked time reaches the others at that time", async ({ page, newSession }) => {
  test.setTimeout(240_000);
  // No test clock: the server sends on its own, real clock, and the page has to agree with it about "in a minute".
  const { bensPage } = await spaceWithTwo(page, newSession);
  const text = `Später ${unique()}`;

  await mainInput(page).fill(text);
  await holdSend(page, page.getByTestId("composer"));
  await page.getByTestId("send-later-custom").click();
  const dialog = page.getByTestId("schedule-dialog");
  await expect(dialog).toBeVisible();

  // A time less than a minute ahead is refused by the dialog already; the text stays in the composer.
  const tooSoon = await fieldsAt(page, { ahead: 0 });
  await pickTime(page, dialog, tooSoon);
  await expect(dialog.getByTestId("schedule-time-error")).toHaveAttribute("data-code", "too_soon");
  await expect(dialog).toBeVisible();
  await expectField(mainInput(page)).toHaveValue(text);

  // A little more than a minute ahead, to the full minute.
  const due = await fieldsAt(page, { ahead: 65_000 });
  await pickTime(page, dialog, due);
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("toast-scheduled")).toBeVisible();
  await expectField(mainInput(page)).toHaveValue("");
  await expect(mainInput(page)).toBeFocused();
  await expect(page.getByTestId("composer-scheduled")).toHaveAttribute("data-count", "1");
  await expect(page.getByTestId("nav-scheduled")).toHaveAttribute("data-count", "1");
  // Only the person who scheduled it sees it.
  await expect(bensPage.getByTestId("nav-scheduled")).toHaveAttribute("data-count", "0");
  await expect(received(bensPage, text)).toHaveCount(0);

  await expect(received(bensPage, text)).toBeVisible({ timeout: ARRIVAL_TIMEOUT_MS });
  // Not before its time; a second of tolerance for the clocks of test and server.
  expect(Date.now()).toBeGreaterThanOrEqual(Date.parse(due.iso) - 1_000);
  await expect(received(page, text)).toBeVisible();
  await expect(page.getByTestId("nav-scheduled")).toHaveAttribute("data-count", "0");
  await expect(page.getByTestId("composer-scheduled")).toBeHidden();
});

test("holding Send, a right click and the shortcut offer to send later, and only a click sends", async ({
  page,
  newSession,
}) => {
  await spaceWithTwo(page, newSession);
  const composer = page.getByTestId("composer");
  const input = mainInput(page);
  const send = composer.getByTestId("composer-send");
  const menu = page.getByTestId("composer-send-later-content");
  const custom = page.getByTestId("send-later-custom");
  // Send says so itself, for whoever does not see it: with the shortcut in words.
  await expect(send).toHaveAccessibleName("Senden");
  await expect(send).toHaveAccessibleDescription(/^Gedrückt halten oder .+ drücken, um später zu senden\.$/);

  // Released again, the button sends nothing; Escape leads back to the text.
  await input.fill("Bleibt stehen");
  await holdSend(page, composer);
  await expect(menu).toHaveAccessibleName("Später senden");
  await expect(custom).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(input).toBeFocused();
  await expectField(input).toHaveValue("Bleibt stehen");

  // The dialog for a time of one's own gives focus back to the button it came from.
  await holdSend(page, composer);
  await custom.click();
  await expect(page.getByTestId("schedule-dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("schedule-dialog")).toHaveCount(0);
  await expect(send).toBeFocused();

  await send.click({ button: "right" });
  await expect(custom).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  // From the field, the shortcut opens the menu without a new line in the text, and closes it without a pick.
  await input.focus();
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await expect(custom).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await expect(menu).toHaveCount(0);
  await expect(input).toBeFocused();
  await expectField(input).toHaveValue("Bleibt stehen");
  await expect(page.getByTestId("nav-scheduled")).toHaveAttribute("data-count", "0");
  await expect(history(page).getByTestId("message")).toHaveCount(0);

  // A command goes out now or not at all: the shortcut does nothing, and holding is an ordinary, long click.
  await input.fill("/shrug egal");
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await expectField(input).toHaveValue("/shrug egal");
  await expect(menu).toHaveCount(0);
  await send.hover();
  await page.mouse.down();
  await page.waitForTimeout(700);
  await expect(menu).toHaveCount(0);
  await page.mouse.up();
  await expect(received(page, "egal")).toBeVisible();

  // A short click sends, and so does the keyboard on the button; work goes on in the field.
  await input.fill("Mit einem Klick");
  await send.click();
  await expect(received(page, "Mit einem Klick")).toBeVisible();
  await expect(input).toBeFocused();
  await input.fill("Mit der Tastatur");
  await send.focus();
  await page.keyboard.press("Enter");
  await expect(received(page, "Mit der Tastatur")).toBeVisible();
  await expect(input).toBeFocused();

  // So it does after a click while focus is on a button: on Send, where the closed dialog left it.
  await input.fill("Doch gleich");
  await holdSend(page, composer);
  await custom.click();
  await expect(page.getByTestId("schedule-dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(send).toBeFocused();
  await send.click();
  await expect(received(page, "Doch gleich")).toBeVisible();
  await expect(input).toBeFocused();

  // From rest, the keyboard goes on in the field, and so does a screen reader, whose click Chromium passes on as a
  // mouse that presses nothing.
  await input.fill("Aus der Ruhe mit der Tastatur");
  await input.blur();
  await expect(composer).toHaveAttribute("data-active", "false");
  await send.focus();
  await page.keyboard.press("Enter");
  await expect(received(page, "Aus der Ruhe mit der Tastatur")).toBeVisible();
  await expect(input).toBeFocused();
  await input.fill("Vorgelesen");
  await input.blur();
  await expect(composer).toHaveAttribute("data-active", "false");
  await send.evaluate((button: HTMLButtonElement) => {
    button.focus();
    for (const type of ["pointerdown", "pointerup"]) {
      button.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "mouse" }));
    }
    button.click();
  });
  await expect(received(page, "Vorgelesen")).toBeVisible();
  await expect(input).toBeFocused();

  // At rest, scheduling leaves the composer at rest, like sending does.
  await input.fill("Aus der Ruhe");
  await input.blur();
  await expect(composer).toHaveAttribute("data-active", "false");
  await holdSend(page, composer);
  await page.getByTestId("send-later-option").first().click();
  await expect(page.getByTestId("nav-scheduled")).toHaveAttribute("data-count", "1");
  await expectField(input).toHaveValue("");
  await expect(input).not.toBeFocused();
  await expect(composer).toHaveAttribute("data-active", "false");

  // Also when the menu was closed with a press next to it before, which leaves focus on Send.
  await input.fill("Beim zweiten Mal");
  await input.blur();
  await expect(composer).toHaveAttribute("data-active", "false");
  await holdSend(page, composer);
  await page.mouse.click(5, 5);
  await expect(menu).toHaveCount(0);
  await holdSend(page, composer);
  await page.getByTestId("send-later-option").first().click();
  await expect(page.getByTestId("nav-scheduled")).toHaveAttribute("data-count", "2");
  await expect(composer).toHaveAttribute("data-active", "false");

  // With the shortcut from another button of the composer, focus goes on in the field instead of getting lost.
  await input.fill("Vom Anhang aus");
  await input.blur();
  await composer.getByTestId("composer-attach").focus();
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await expect(custom).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("nav-scheduled")).toHaveAttribute("data-count", "3");
  await expect(input).toBeFocused();
});

test("scheduling again after the answer got lost stores the message once", async ({ page, newSession, guard }) => {
  // The browser reports the answer the test drops.
  guard.allowConsole(/net::ERR_FAILED/);
  await spaceWithTwo(page, newSession);
  const composer = page.locator('[data-testid="composer"][data-thread="false"]');
  const input = composer.getByTestId("composer-input");
  const text = `Einmal ${unique()}`;
  const scheduleInOneHour = async () => {
    const menu = await holdSend(page, composer);
    await menu.locator('[data-testid="send-later-option"][data-kind="inOneHour"]').click();
  };
  // The first answer gets lost on its way back: the server has the message, the page does not know it.
  let lost = false;
  await page.route(/\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/scheduled-messages$/, async (route) => {
    if (route.request().method() !== "POST" || lost) {
      await route.fallback();
      return;
    }
    lost = true;
    await route.fetch();
    await route.abort("failed");
  });
  await input.fill(text);
  await scheduleInOneHour();
  await expect(composer.getByTestId("composer-schedule-error")).toBeVisible();
  await expectField(input).toHaveValue(text);

  // Asked again, the server knows the message by its client ID and keeps one.
  await scheduleInOneHour();
  await expect(page.getByTestId("toast-scheduled").last()).toBeVisible();
  await expectField(input).toHaveValue("");
  await page.getByTestId("nav-scheduled").click();
  await expect(page.getByTestId("scheduled-list")).toHaveAttribute("data-count", "1");
  await expect(scheduledRow(page, text)).toHaveCount(1);
});

test("the scheduled view edits the text, changes the time, sends now and deletes", async ({ page, newSession }) => {
  const { bensPage } = await spaceWithTwo(page, newSession);
  const conversationComposer = page.locator('[data-testid="composer"][data-thread="false"]');
  const first = `Erste ${unique()}`;
  const edited = `Geändert ${unique()}`;
  const reply = `Antwort ${unique()}`;

  await scheduleSuggested(page, conversationComposer, first, "inOneHour");
  // A reply in a thread, scheduled from the thread's composer.
  const root = await sendMessage(page, `Wurzel ${unique()}`);
  await openThread(page, root);
  await scheduleSuggested(page, thread(page).getByTestId("composer"), reply, "tomorrow");
  await expectField(threadInput(page)).toHaveValue("");
  await expect(page.getByTestId("nav-scheduled")).toHaveAttribute("data-count", "2");
  // The conversation's notice counts the replies in its threads too.
  await expect(conversationComposer.getByTestId("composer-scheduled")).toHaveAttribute("data-count", "2");
  await expect(thread(page).getByTestId("composer-scheduled")).toHaveCount(0);

  await page.getByTestId("nav-scheduled").click();
  await expect(page.getByTestId("scheduled-list")).toHaveAttribute("data-count", "2");
  await expect(scheduledRow(page, reply).getByTestId("scheduled-reply")).toBeVisible();
  await expect(scheduledRow(page, first).getByTestId("scheduled-reply")).toHaveCount(0);
  // The next one due comes first.
  await expect(page.getByTestId("scheduled-row").first()).toContainText(first);

  // Edit the text.
  await scheduledRow(page, first).getByTestId("scheduled-edit").click();
  const editDialog = page.getByTestId("scheduled-edit-dialog");
  await expect(editDialog).toBeVisible();
  const editInput = editDialog.getByTestId("scheduled-edit-input");
  await expectField(editInput).toHaveValue(first);
  await expect(editInput).toBeFocused();
  await editInput.fill(edited);
  const rich = projectComposer() === "rich";
  if (rich) {
    // The field is the composer's: a format comes from its toolbar, without a Markdown character.
    await editInput.press("ControlOrMeta+a");
    await editDialog
      .getByTestId("scheduled-edit-toolbar")
      .locator('[data-testid="format-button"][data-format="format.bold"]')
      .click();
  }
  await editDialog.getByTestId("scheduled-edit-save").click();
  await expect(editDialog).toBeHidden();
  await expect(page.getByTestId("toast-scheduled-saved")).toBeVisible();
  const editedRow = scheduledRow(page, edited);
  await expect(editedRow).toBeVisible();
  if (rich) {
    await expect(editedRow.locator("strong")).toHaveText(edited);
  }
  await expect(scheduledRow(page, first)).toHaveCount(0);

  // Change the time: the day after tomorrow, after the reply.
  await editedRow.getByTestId("scheduled-reschedule").click();
  const rescheduleDialog = page.getByTestId("reschedule-dialog");
  await expect(rescheduleDialog).toBeVisible();
  const later = await fieldsAt(page, { days: 2, hours: 10, minutes: 30 });
  await pickTime(page, rescheduleDialog, later);
  await expect(rescheduleDialog).toBeHidden();
  await expect(page.getByTestId("toast-scheduled-rescheduled")).toBeVisible();
  await expect.poll(() => sendAtOf(editedRow)).toBe(Date.parse(later.iso));
  await expect(page.getByTestId("scheduled-row").first()).toContainText(reply);

  // Send now: the message reaches Ben right away, and the entry leaves the list.
  await editedRow.getByTestId("scheduled-send-now").click();
  await expect(page.getByTestId("toast-scheduled-sending")).toBeVisible();
  await expect(received(bensPage, edited)).toBeVisible({ timeout: SENT_NOW_TIMEOUT_MS });
  await expect(editedRow).toHaveCount(0, { timeout: SENT_NOW_TIMEOUT_MS });
  await expect(page.getByTestId("nav-scheduled")).toHaveAttribute("data-count", "1");

  // Delete after confirming.
  await scheduledRow(page, reply).getByTestId("scheduled-delete").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-scheduled-deleted")).toBeVisible();
  await expect(page.getByTestId("scheduled-empty")).toBeVisible();
  await expect(page.getByTestId("nav-scheduled")).toHaveAttribute("data-count", "0");
});

test("a reply scheduled in a thread goes to the channel as well if chosen", async ({ page, newSession }) => {
  const { bensPage } = await spaceWithTwo(page, newSession);
  const plain = `Nur im Thread ${unique()}`;
  const both = `Auch im Channel ${unique()}`;
  await openThread(page, await sendMessage(page, "Frage"));
  const composer = thread(page).getByTestId("composer");
  await threadInput(page).click();
  await alsoChoice(page).click();
  await scheduleSuggested(page, composer, both, "inOneHour");
  await expectField(threadInput(page)).toHaveValue("");
  await expect(alsoChoice(page)).toHaveAttribute("data-state", "unchecked");
  await scheduleSuggested(page, composer, plain, "tomorrow");

  await page.getByTestId("nav-scheduled").click();
  await expect(page.getByTestId("scheduled-list")).toHaveAttribute("data-count", "2");
  await expect(scheduledRow(page, both).getByTestId("scheduled-reply")).toHaveAttribute("data-also", "true");
  await expect(scheduledRow(page, plain).getByTestId("scheduled-reply")).toHaveAttribute("data-also", "false");
  await scheduledRow(page, both).getByTestId("scheduled-send-now").click();
  await expect(inHistory(bensPage, 2).getByTestId("message-body")).toHaveText(both, { timeout: SENT_NOW_TIMEOUT_MS });
  await expect(inHistory(bensPage, 2).getByTestId("message-replied-text")).toHaveText("Frage");
});
