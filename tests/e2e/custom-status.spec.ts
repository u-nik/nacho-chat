import type { Locator, Page } from "@playwright/test";
import { confirmAlert, createSpace, expectInSpace, memberRow, openView, railItem } from "./support/app.ts";
import {
  conversationLink,
  messageAt,
  openConversation,
  openDirect,
  ownMemberId,
  postMessages,
  spaceWithTwo,
} from "./support/chat.ts";
import { expectField } from "./support/composer.ts";
import { expect, test } from "./support/fixtures.ts";
import { suggestion } from "./support/interaction.ts";
import { expectNotice } from "./support/quiet.ts";
import { fieldsAt } from "./support/schedule.ts";
import { openStatusForm, ownStatus, saveStatus, statusIn, statusOffer } from "./support/status.ts";

const MEETING = "In einer Besprechung";

/** The tooltip of a status opens with keyboard focus, says this, and closes with Escape. */
async function expectByKeyboard(page: Page, opener: Locator, says: RegExp): Promise<void> {
  // A key first: the browser shows focus as that of the keyboard.
  await page.keyboard.press("Tab");
  await opener.focus();
  const details = page.getByTestId("custom-status-details");
  await expect(details).toHaveText(says);
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`a status shows live wherever the name stands and goes at its end (${colorScheme})`, async ({
    page,
    newSession,
  }) => {
    // Before the page sets a timer: all of them follow the clock when it is moved forward.
    await page.clock.install();
    const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
    await page.emulateMedia({ colorScheme });
    await bensPage.emulateMedia({ colorScheme });
    const bensId = await ownMemberId(bensPage, space);
    await postMessages(bensPage, main, ["Bin gleich da"]);
    await openDirect(page, space, [bensId]);
    const author = messageAt(page, 1);
    const link = conversationLink(page, ben.name);
    await expect(author).toBeVisible();
    await expect(link).toBeVisible();
    await expect(statusIn(author)).toHaveCount(0);

    // Ben takes a suggestion, which fills the form.
    const form = await openStatusForm(bensPage);
    await statusOffer(form, MEETING).click();
    await expect(form.getByTestId("custom-status-text")).toHaveValue(MEETING);
    await expect(form.getByTestId("custom-status-end")).toHaveValue("hour");
    await expect(statusOffer(form, MEETING)).toHaveAttribute("aria-pressed", "true");
    await saveStatus(bensPage, form, MEETING);
    await expect(ownStatus(bensPage)).toContainText(MEETING);

    // Anna sees it without reloading: at his message and at the direct message with him.
    await expect(statusIn(author)).toHaveAttribute("data-text", MEETING);
    await expect(statusIn(author)).toHaveAccessibleName(new RegExp(`${MEETING}.*Bis `));
    await expect(statusIn(link)).toHaveAttribute("data-emoji", "📅");
    // The tooltip opens with the keyboard too, at the mark as well as at the whole entry of the sidebar.
    for (const opener of [statusIn(author), link]) {
      await expectByKeyboard(page, opener, new RegExp(`${MEETING}\\s*Bis `));
    }

    // In the suggestions for a mention it stands next to the name in full.
    const input = page.getByTestId("composer-input");
    await input.pressSequentially(`@${ben.name.slice(0, 6)}`);
    await expect(suggestion(page, `member:${bensId}`)).toContainText(MEETING);
    await input.press("Escape");
    await input.fill("");
    await expectField(input).toHaveValue("");

    // In the member list, and with its text in the header of the direct message.
    await openView(page, "members");
    await expect(statusIn(memberRow(page, ben))).toHaveAttribute("data-text", MEETING);
    await openConversation(page, ben.name);
    const header = page.getByTestId("conversation-header");
    await expect(statusIn(header)).toContainText(MEETING);

    // An hour later it is gone, whether or not the server has said so yet.
    await openConversation(page, main.name);
    await expect(statusIn(author)).toBeVisible();
    await page.clock.fastForward("01:01:00");
    await expect(statusIn(author)).toHaveCount(0);
    await expect(statusIn(link)).toHaveCount(0);
    await expect(author).toBeVisible();
  });
}

test("a status is changed, offered again, cleared and set by command", async ({ page, newSession }) => {
  const { ben, bensPage } = await spaceWithTwo(page, newSession);
  await openView(page, "members");
  const row = memberRow(page, ben);
  await expect(row).toBeVisible();

  // Nothing is no status, and an end has to lie ahead.
  let form = await openStatusForm(bensPage);
  await form.getByTestId("custom-status-submit").click();
  await expect(form.getByTestId("custom-status-text-error")).toHaveAttribute("data-code", "required");
  await form.getByTestId("custom-status-text").fill("Zahnarzt");
  await form.getByTestId("custom-status-end").selectOption("custom");
  const past = await fieldsAt(bensPage, { days: -1, hours: 12, minutes: 0 });
  await form.getByTestId("schedule-date").fill(past.date);
  await expect(form.getByTestId("schedule-time-error")).toHaveAttribute("data-code", "past");
  const until = await fieldsAt(bensPage, { days: 1, hours: 23, minutes: 47 });
  await form.getByTestId("schedule-date").fill(until.date);
  await form.getByTestId("schedule-time").fill(until.time);
  await saveStatus(bensPage, form, "Zahnarzt");
  // Without an emoji of one's own there is a speech bubble.
  await expect(statusIn(row)).toHaveAttribute("data-emoji", "💬");
  await expect(statusIn(row)).toHaveAccessibleName(/Zahnarzt.*morgen, 23:47/);

  // The form starts with what is there; another text keeps the end.
  form = await openStatusForm(bensPage);
  await expect(form.getByTestId("custom-status-text")).toHaveValue("Zahnarzt");
  await expect(form.getByTestId("schedule-time")).toHaveValue(until.time);
  await form.getByTestId("custom-status-text").fill("Beim Zahnarzt");
  await saveStatus(bensPage, form, "Beim Zahnarzt");
  await expect(statusIn(row)).toHaveAccessibleName(/Beim Zahnarzt.*morgen, 23:47/);

  // Cleared, it is gone for everybody, and the form offers what was used last.
  await ownStatus(bensPage).click();
  await expect(bensPage.getByTestId("own-status-current")).toContainText("23:47");
  await bensPage.getByTestId("own-status-clear").click();
  await expect(ownStatus(bensPage)).toHaveText(/Anwesend/);
  await expect(statusIn(row)).toHaveCount(0);
  form = await openStatusForm(bensPage);
  await expect(form.getByTestId("custom-status-offer").first()).toHaveAttribute("data-text", "Beim Zahnarzt");
  await expect(form.getByTestId("custom-status-offer").nth(1)).toHaveAttribute("data-text", "Zahnarzt");
  await form.getByTestId("custom-status-cancel").click();
  await expect(form).toHaveCount(0);

  // The command sets one without an end, and takes it back.
  const input = bensPage.getByTestId("composer-input");
  await input.fill("/status 🌴 Im Urlaub");
  await input.press("Enter");
  await expect(statusIn(row)).toHaveAttribute("data-text", "Im Urlaub");
  await expect(statusIn(row)).toHaveAttribute("data-emoji", "🌴");
  await expect(ownStatus(bensPage)).toContainText("Im Urlaub");
  await expectField(input).toHaveValue("");
  await input.fill("/status clear");
  await input.press("Escape");
  await input.press("Enter");
  await expect(statusIn(row)).toHaveCount(0);
  await expect(ownStatus(bensPage)).toHaveText(/Anwesend/);
});

test("a status pauses the notifications until it ends, and clearing it ends the pause", async ({
  page,
  newSession,
}) => {
  const { ben, bensPage } = await spaceWithTwo(page, newSession);
  await openView(page, "members");
  const row = memberRow(page, ben);
  await expect(row).toBeVisible();

  let form = await openStatusForm(bensPage);
  const pause = form.getByTestId("custom-status-pause");
  await expect(pause, "without an end there is nothing to pause until").toBeDisabled();
  await statusOffer(form, MEETING).click();
  await pause.click();
  await expect(pause).toHaveAttribute("aria-checked", "true");
  await saveStatus(bensPage, form, MEETING);
  await expectNotice(bensPage, "paused");
  await expect(row.getByTestId("notifications-paused")).toHaveCount(1);

  // The form knows of the pause: taking it away leaves the status.
  form = await openStatusForm(bensPage);
  await expect(form.getByTestId("custom-status-pause")).toHaveAttribute("aria-checked", "true");
  await form.getByTestId("custom-status-pause").click();
  await saveStatus(bensPage, form, MEETING);
  await expect(row.getByTestId("notifications-paused")).toHaveCount(0);
  await expect(statusIn(row)).toHaveCount(1);
  await expectNotice(bensPage, null);

  form = await openStatusForm(bensPage);
  await form.getByTestId("custom-status-pause").click();
  await saveStatus(bensPage, form, MEETING);
  await expect(row.getByTestId("notifications-paused")).toHaveCount(1);
  await ownStatus(bensPage).click();
  await bensPage.getByTestId("own-status-clear").click();
  await expect(row.getByTestId("notifications-paused")).toHaveCount(0);
  await expect(statusIn(row)).toHaveCount(0);
  await expectNotice(bensPage, null);
});

test("the form for a status goes with the Space it was opened in", async ({ page, newSession, guard }) => {
  guard.allowLosingAccess();
  const { ben, space, bensPage } = await spaceWithTwo(page, newSession);
  const own = await createSpace(bensPage);
  await railItem(bensPage, space.slug).click();
  await expectInSpace(bensPage, space);
  const form = await openStatusForm(bensPage);
  await form.getByTestId("custom-status-text").fill("Beim Zahnarzt");

  await openView(page, "members");
  await memberRow(page, ben).getByTestId("member-menu").click();
  await page.getByTestId("member-remove").click();
  await confirmAlert(page);
  await expect(form).toHaveCount(0);
  await railItem(bensPage, own.slug).click();
  await expectInSpace(bensPage, own);
  await expect(ownStatus(bensPage)).toBeVisible();
  await expect(form, "what was typed there is not for this Space").toHaveCount(0);
});
