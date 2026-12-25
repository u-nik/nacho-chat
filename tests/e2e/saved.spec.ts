import type { Locator, Page } from "@playwright/test";
import { expectShell, signOut } from "./support/app.ts";
import {
  call,
  expectConversation,
  messageAt,
  openMessageMenu,
  postMessages,
  sendMessage,
  spaceWithTwo,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import {
  clickNotification,
  fakeBrowser,
  recordIn,
  type ShownNotification,
  setLooking,
  shownIn,
  workerOf,
} from "./support/notifications.ts";
import { fieldsAt, pickTime } from "./support/schedule.ts";
import { signIn } from "./support/sign-in.ts";
import { unique } from "./support/unique.ts";

// Saved messages (docs/specification.md 3.31): a member's own list of messages for later, with a reminder.

// A reminder comes up on the server's clock: a test that waits for one waits for real minutes.
const DUE_TIMEOUT_MS = 180_000;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

/** The entry of a message in the "Saved" view, found by its text. */
function savedRow(page: Page, text: string): Locator {
  return page.getByTestId("saved-row").filter({ hasText: text });
}

/** The mark on a message in the history that the person saved it. */
function markOn(message: Locator): Locator {
  return message.getByTestId("message-saved");
}

/** The entry of the sidebar with what it knows: how many messages are saved and how many of them are due. */
async function expectSaved(page: Page, count: number, due: number, timeout?: number): Promise<void> {
  const link = page.getByTestId("nav-saved");
  const waiting = timeout === undefined ? {} : { timeout };
  await expect(link).toHaveAttribute("data-due", String(due), waiting);
  await expect(link).toHaveAttribute("data-count", String(count));
}

/** Presses a key until the element has focus: how many steps that takes depends on what is on the way. */
async function pressUntilFocused(page: Page, key: string, target: Locator): Promise<void> {
  await expect(async () => {
    if (!(await target.evaluate((element) => element === document.activeElement))) {
      await page.keyboard.press(key);
    }
    await expect(target).toBeFocused({ timeout: 100 });
  }).toPass();
}

test("a message is saved for oneself alone, and its deletion takes the entry along", async ({ page, newSession }) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const [first, second] = await postMessages(page, main, [`Erst ${unique()}`, `Dann ${unique()}`]);
  const texts = [first?.body ?? "", second?.body ?? ""] as const;
  const message = messageAt(bensPage, first?.seq ?? 0);
  await expectSaved(bensPage, 0, 0);

  // Saved through the menu of the message; the mark is there, and the menu offers the way back instead.
  await openMessageMenu(bensPage, message);
  await bensPage.getByTestId("message-save").click();
  await expect(markOn(message)).toHaveAttribute("data-due", "false");
  await expectSaved(bensPage, 1, 0);
  await openMessageMenu(bensPage, message);
  await expect(bensPage.getByTestId("message-unsave")).toBeVisible();
  await expect(bensPage.getByTestId("message-save")).toHaveCount(0);
  await bensPage.keyboard.press("Escape");
  await openMessageMenu(bensPage, messageAt(bensPage, second?.seq ?? 0));
  await bensPage.getByTestId("message-save").click();
  await expectSaved(bensPage, 2, 0);

  // Anna, who wrote the messages and owns the Space, sees nothing of it, not even after loading again.
  await page.reload();
  await expectConversation(page, main.name);
  await expectSaved(page, 0, 0);
  await expect(messageAt(page, second?.seq ?? 0)).toBeVisible();
  await expect(page.getByTestId("message-saved")).toHaveCount(0);

  // The view has the latest saved first, and each entry leads to its message.
  await bensPage.getByTestId("nav-saved").click();
  await expect(bensPage.getByTestId("saved-list")).toHaveAttribute("data-count", "2");
  await expect(bensPage.getByTestId("saved-row").first()).toContainText(texts[1]);
  await savedRow(bensPage, texts[0]).getByTestId("saved-message-link").click();
  await expect(bensPage).toHaveURL(new RegExp(`/s/${space.slug}/c/${main.id}/m/${first?.id}$`));
  await expect(message).toHaveAttribute("data-anchor", "true");

  // Anna deletes one of them: the entry goes with it, without Ben doing anything.
  await bensPage.getByTestId("nav-saved").click();
  await expect(savedRow(bensPage, texts[0])).toBeVisible();
  await call(page, "DELETE", `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/messages/${first?.id}`);
  await expect(savedRow(bensPage, texts[0])).toHaveCount(0);
  await expectSaved(bensPage, 1, 0);

  // "Remove from saved" in the menu takes the other one out again.
  await savedRow(bensPage, texts[1]).getByTestId("saved-message-link").click();
  const other = messageAt(bensPage, second?.seq ?? 0);
  await expect(markOn(other)).toBeVisible();
  await openMessageMenu(bensPage, other);
  await bensPage.getByTestId("message-unsave").click();
  await expect(markOn(other)).toHaveCount(0);
  await expectSaved(bensPage, 0, 0);
});

test("a reminder comes up at its time, though the message is read, and is done on another device", async ({
  page,
  newSession,
}) => {
  test.setTimeout(300_000);
  // No test clock: the server reminds on its own, real clock, and the page has to agree with it about "in a minute".
  const { anna, ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const text = `Bitte prüfen ${unique()}`;
  await sendMessage(page, text);
  const message = messageAt(bensPage, 1);
  // Ben sits in front of the conversation: the message is read, and a channel would not have reported it anyway.
  await expect(message).toContainText(text);
  const conversation = `/api/v1/spaces/${main.spaceId}/conversations/${main.id}`;
  await expect
    .poll(async () => (await call<{ unreadCount: number }>(bensPage, "GET", conversation)).unreadCount)
    .toBe(0);
  const messageId = (await message.getAttribute("data-message-id")) ?? "";

  // Now he looks elsewhere.
  await fakeBrowser(bensPage, { access: "granted" });
  await bensPage.reload();
  await expectConversation(bensPage, main.name);
  const worker = await workerOf(bensPage);
  await recordIn(worker);
  await setLooking(worker, false);

  // A time of his own: less than a minute ahead is refused in the dialog already.
  await openMessageMenu(bensPage, message);
  await bensPage.getByTestId("message-remind").click();
  await bensPage.getByTestId("reminder-custom").click();
  const dialog = bensPage.getByTestId("reminder-dialog");
  await expect(dialog).toBeVisible();
  await pickTime(bensPage, dialog, await fieldsAt(bensPage, { ahead: 0 }));
  await expect(dialog.getByTestId("schedule-time-error")).toHaveAttribute("data-code", "too_soon");
  const at = await fieldsAt(bensPage, { ahead: 65_000 });
  await pickTime(bensPage, dialog, at);
  await expect(dialog).toBeHidden();
  await expect(bensPage.getByTestId("toast-reminder-set")).toBeVisible();
  await expect.poll(async () => Date.parse((await markOn(message).getAttribute("data-remind-at")) ?? "")).toBe(
    Date.parse(at.iso),
  );
  await expect(markOn(message)).toHaveAttribute("data-due", "false");
  await expectSaved(bensPage, 1, 0);

  // A second device of Ben's knows the entry too; nothing is due yet.
  const elsewhere = await newSession();
  await elsewhere.goto(`/s/${space.slug}/saved?due=true`);
  await signIn(elsewhere, ben);
  await expectShell(elsewhere, ben);
  await expect(elsewhere.getByTestId("saved-empty")).toBeVisible();
  await expectSaved(elsewhere, 1, 0);
  expect(await shownIn(worker)).toEqual([]);

  // The time comes: both devices count the entry, and the browser says "Reminder" with who wrote it and where.
  await expectSaved(bensPage, 1, 1, DUE_TIMEOUT_MS);
  // Not before its time; a second of tolerance for the clocks of test and server.
  expect(Date.now()).toBeGreaterThanOrEqual(Date.parse(at.iso) - 1_000);
  await expect(markOn(message)).toHaveAttribute("data-due", "true");
  await expectSaved(elsewhere, 1, 1);
  await expect(savedRow(elsewhere, text)).toHaveAttribute("data-due", "true");
  await expect.poll(() => shownIn(worker)).toHaveLength(1);
  const [shown] = await shownIn(worker);
  expect(shown).toMatchObject({
    title: `Erinnerung: ${anna.name} in #${main.name} (${space.name})`,
    body: text,
    data: { spaceId: main.spaceId, conversationId: main.id, messageId },
  });
  expect(shown?.actions, "a reminder has nothing to mark as read").toBeUndefined();

  // A click opens the message, wherever Ben is.
  await bensPage.getByTestId("nav-saved").click();
  await expect(savedRow(bensPage, text)).toBeVisible();
  await clickNotification(worker, shown as ShownNotification);
  await expect(bensPage).toHaveURL(new RegExp(`/s/${space.slug}/c/${main.id}/m/${messageId}$`));

  // Done on the other device: the counter and the mark are gone here as well.
  await savedRow(elsewhere, text).getByTestId("saved-done").click();
  await expect(elsewhere.getByTestId("saved-empty")).toBeVisible();
  await expectSaved(elsewhere, 0, 0);
  await expectSaved(bensPage, 0, 0);
  await expect(message).toBeVisible();
  await expect(markOn(message)).toHaveCount(0);
  await signOut(elsewhere);
});

test("saving, a reminder and marking as done work with the keyboard alone", async ({ page, newSession }) => {
  await spaceWithTwo(page, newSession);
  const texts = [`Eins ${unique()}`, `Zwei ${unique()}`] as const;
  const first = await sendMessage(page, texts[0]);
  const second = await sendMessage(page, texts[1]);

  // "Save for later" in the menu; focus returns to the menu's button.
  await first.getByTestId("message-menu").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("message-copy-link")).toBeFocused();
  await pressUntilFocused(page, "ArrowDown", page.getByTestId("message-save"));
  await page.keyboard.press("Enter");
  await expect(markOn(first)).toBeVisible();
  await expect(first.getByTestId("message-menu")).toBeFocused();

  // "Remind me" opens its times beside the menu; the left arrow leads back, the right one in again.
  await second.getByTestId("message-menu").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("message-copy-link")).toBeFocused();
  const remind = page.getByTestId("message-remind");
  await pressUntilFocused(page, "ArrowDown", remind);
  await page.keyboard.press("ArrowRight");
  const options = page.getByTestId("reminder-option");
  await expect(options.first()).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(remind).toBeFocused();
  await expect(options).toHaveCount(0);
  await page.keyboard.press("ArrowRight");
  await expect(options.first()).toBeFocused();
  const inOneHour = page.locator('[data-testid="reminder-option"][data-kind="inOneHour"]');
  await pressUntilFocused(page, "ArrowDown", inOneHour);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("toast-reminder-set")).toBeVisible();
  await expect(second.getByTestId("message-menu")).toBeFocused();
  const at = Date.parse((await markOn(second).getAttribute("data-remind-at")) ?? "");
  expect(Math.abs(at - Date.now() - HOUR_MS)).toBeLessThan(MINUTE_MS);

  // The dialog for a time of one's own, and Escape out of it: focus is back at the message.
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("message-copy-link")).toBeFocused();
  await pressUntilFocused(page, "ArrowDown", remind);
  await page.keyboard.press("ArrowRight");
  await expect(options.first()).toBeFocused();
  await pressUntilFocused(page, "ArrowDown", page.getByTestId("reminder-custom"));
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("reminder-dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("reminder-dialog")).toBeHidden();
  await expect(second.getByTestId("message-menu")).toBeFocused();

  // In the view: the reminder goes away again, then both entries are done, and focus stays in the list.
  await page.getByTestId("nav-saved").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("saved-list")).toHaveAttribute("data-count", "2");
  await savedRow(page, texts[1]).getByTestId("saved-remind").focus();
  await page.keyboard.press("Enter");
  await expect(options.first()).toBeFocused();
  await pressUntilFocused(page, "ArrowDown", page.getByTestId("reminder-remove"));
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("toast-reminder-removed")).toBeVisible();
  await expect(savedRow(page, texts[1]).getByTestId("saved-reminder")).toHaveCount(0);
  await expect(savedRow(page, texts[1]).getByTestId("saved-remind")).toBeFocused();

  await pressUntilFocused(page, "Shift+Tab", savedRow(page, texts[1]).getByTestId("saved-done"));
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("saved-list")).toHaveAttribute("data-count", "1");
  const region = page.getByTestId("saved-region");
  await expect.poll(() => region.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await pressUntilFocused(page, "Tab", savedRow(page, texts[0]).getByTestId("saved-done"));
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("saved-empty")).toBeVisible();
  await expect.poll(() => region.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await expectSaved(page, 0, 0);
});
