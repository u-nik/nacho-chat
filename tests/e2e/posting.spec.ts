import type { Locator, Page } from "@playwright/test";
import { confirmAlert } from "./support/app.ts";
import {
  bodyAt,
  changeChannel,
  createChannel,
  expectConversation,
  joinChannel,
  memberOption,
  messageAt,
  openChannelMenu,
  openChannelSettings,
  openChannelTab,
  openConversation,
  openMessageMenu,
  saveChannelSettings,
  sendMessage,
  spaceWithTwo,
} from "./support/chat.ts";
import { expectField } from "./support/composer.ts";
import { expect, test } from "./support/fixtures.ts";
import {
  alsoChoice,
  inHistory,
  mainInput,
  openThread,
  react,
  reaction,
  replyAt,
  replyInThread,
  thread,
  threadInput,
} from "./support/interaction.ts";
import type { Person } from "./support/person.ts";
import { closeProfileCard, profileCard } from "./support/profile.ts";
import { unique } from "./support/unique.ts";

// Channels for announcements (docs/specification.md 3.5): only certain people post, everybody reads, reacts and, unless
// that is restricted too, replies in threads.

/** Who may post in the channel whose settings are open, found by name. */
function posterRow(page: Page, person: Pick<Person, "name">): Locator {
  return page.locator(`[data-testid="channel-poster-row"][data-name=${JSON.stringify(person.name)}]`);
}

/** The line in place of the conversation's composer; a thread next to it has one of its own. */
function notice(page: Page): Locator {
  return page.getByTestId("conversation").getByTestId("posting-notice");
}

/** Holds the requests of this method to this address back until the returned function is called. */
async function hold(page: Page, method: string, url: string): Promise<() => void> {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(url, async (route) => {
    if (route.request().method() === method) {
      await held;
    }
    await route.fallback();
  });
  return release;
}

test("in a channel for announcements everybody reads, reacts and replies, and whom it names posts", async ({
  page,
  newSession,
}) => {
  const { anna, ben, space, bensPage } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, `neues-${unique()}`);
  await joinChannel(bensPage, space, channel);
  await openConversation(page, channel.name);
  await openConversation(bensPage, channel.name);
  await sendMessage(page, "Ab Montag gilt der neue Plan");
  await expect(bodyAt(bensPage, 1)).toHaveText("Ab Montag gilt der neue Plan");

  await openChannelSettings(page);
  await expect(page.getByTestId("channel-posters")).toHaveCount(0);
  await expect(page.getByTestId("channel-setting-replies")).toHaveCount(0);
  await page.getByTestId("channel-setting-postingRestricted").click();
  // Everybody may still reply, and who may post is there before it is saved.
  await expect(page.getByTestId("channel-setting-replies")).toHaveAttribute("aria-checked", "true");
  await expect(posterRow(page, anna)).toHaveAttribute("data-named", "false");
  await expect(posterRow(page, ben)).toHaveCount(0);
  const restricting = page.waitForRequest((request) => request.method() === "PATCH");
  await saveChannelSettings(page);
  expect((await restricting).postDataJSON()).toEqual({ postingRestricted: true });

  // Ben's window follows at once: the line instead of the composer, with who may post.
  await expect(notice(bensPage)).toBeVisible();
  await expect(notice(bensPage).getByTestId("posting-notice-who")).toContainText(anna.name);
  await expect(notice(bensPage).getByTestId("posting-notice-draft")).toHaveCount(0);
  await expect(bensPage.getByTestId("composer")).toHaveCount(0);
  for (const view of [page, bensPage]) {
    await expect(view.getByTestId("conversation-restricted")).toBeVisible();
  }
  await expect(notice(page)).toHaveCount(0);
  await expect(mainInput(page)).toBeVisible();
  // There is nowhere to mention anybody, but writing to whoever posts still is (3.3).
  await messageAt(bensPage, 1).getByTestId("message-author").click();
  await expect(profileCard(bensPage).getByTestId("profile-message")).toBeVisible();
  await expect(profileCard(bensPage).getByTestId("profile-mention")).toHaveCount(0);
  await closeProfileCard(bensPage);

  // He reacts and replies, but neither pins nor sends his reply to the channel as well.
  await react(bensPage, inHistory(bensPage, 1), "rakete", "🚀");
  await expect(reaction(inHistory(page, 1), "🚀")).toBeVisible();
  await openMessageMenu(bensPage, inHistory(bensPage, 1));
  await expect(bensPage.getByTestId("message-copy-link")).toBeVisible();
  await expect(bensPage.getByTestId("message-pin")).toHaveCount(0);
  await bensPage.keyboard.press("Escape");
  await openThread(bensPage, inHistory(bensPage, 1));
  await threadInput(bensPage).focus();
  await expect(alsoChoice(bensPage)).toHaveCount(0);
  await replyInThread(bensPage, "Gilt das auch für Hamburg?");
  await openThread(page, inHistory(page, 1));
  await expect(replyAt(page, 1)).toContainText("Gilt das auch für Hamburg?");
  await threadInput(page).focus();
  await expect(alsoChoice(page)).toBeVisible();

  // Without replies, only those who may post still write in the thread; it stays open to read.
  await openChannelSettings(page);
  await page.getByTestId("channel-setting-replies").click();
  const closing = page.waitForRequest((request) => request.method() === "PATCH");
  await saveChannelSettings(page);
  expect((await closing).postDataJSON()).toEqual({ repliesRestricted: true });
  await expect(thread(bensPage).getByTestId("posting-notice")).toBeVisible();
  await expect(threadInput(bensPage)).toHaveCount(0);
  await expect(threadInput(page)).toBeVisible();

  // Ben sees in the channel's details who may post, and changes nothing there.
  await openChannelMenu(bensPage);
  await bensPage.getByTestId("conversation-menu-details").click();
  await openChannelTab(bensPage, "settings");
  await expect(bensPage.getByTestId("channel-setting-postingRestricted")).toBeDisabled();
  await expect(bensPage.getByTestId("channel-setting-postingRestricted-lock")).toHaveAttribute("data-lock", "right");
  await expect(posterRow(bensPage, anna)).toBeVisible();
  await expect(bensPage.getByTestId("channel-posters")).toHaveAttribute("data-editable", "false");
  await expect(bensPage.getByTestId("channel-posters-add")).toHaveCount(0);
  // Whom to ask is one click away: the card leads to the direct message, and the details close behind it.
  await posterRow(bensPage, anna).getByTestId("channel-poster-name").click();
  await profileCard(bensPage).getByTestId("profile-message").click();
  await expectConversation(bensPage, anna.name);
  await expect(bensPage.getByTestId("channel-dialog")).toHaveCount(0);
  await openConversation(bensPage, channel.name);
  await inHistory(bensPage, 1).getByTestId("thread-summary").click();
  await expect(thread(bensPage).getByTestId("posting-notice")).toBeVisible();

  // Anna names him: that holds at once, without saving.
  await openChannelSettings(page);
  await page.getByTestId("channel-posters-add").click();
  await expect(memberOption(page, anna)).toBeDisabled();
  await memberOption(page, ben).click();
  await page.getByTestId("channel-posters-submit").click();
  await expect(posterRow(page, ben)).toHaveAttribute("data-named", "true");
  // Next to input that is not saved, also on another tab, the names lead nowhere.
  const topic = page.getByTestId("channel-settings-topic");
  const named = posterRow(page, ben)
    .getByRole("button", { name: ben.name })
    .and(page.getByTestId("channel-poster-name"));
  await expect(named).toBeVisible();
  await openChannelTab(page, "info");
  await topic.fill("Nur Ansagen");
  await openChannelTab(page, "settings");
  await expect(named).toHaveCount(0);
  await expect(posterRow(page, ben).getByTestId("channel-poster-name")).toHaveText(ben.name);
  await openChannelTab(page, "info");
  await topic.fill("");
  await openChannelTab(page, "settings");
  await expect(named).toBeVisible();
  await expect(mainInput(bensPage)).toBeVisible();
  await expect(threadInput(bensPage)).toBeVisible();
  await expect(notice(bensPage)).toHaveCount(0);
  await mainInput(bensPage).fill("Auch in Hamburg");
  await mainInput(bensPage).press("Enter");
  await expect(bodyAt(page, 2)).toHaveText("Auch in Hamburg");

  // And takes the name back.
  await posterRow(page, ben).getByTestId("channel-poster-remove").click();
  await expect(posterRow(page, ben)).toHaveCount(0);
  await expect(notice(bensPage)).toBeVisible();
  // What he wrote is still his to change.
  await openMessageMenu(bensPage, messageAt(bensPage, 2));
  await expect(bensPage.getByTestId("message-edit")).toBeVisible();
  await expect(bensPage.getByTestId("message-delete")).toBeVisible();
});

test("whoever is writing when a channel becomes one for announcements keeps the text and copies it", async ({
  baseURL,
  page,
  newSession,
}) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, `neues-${unique()}`);
  await joinChannel(bensPage, space, channel);
  await openConversation(bensPage, channel.name);
  await mainInput(bensPage).click();
  await bensPage.keyboard.type("Noch nicht fertig");
  await expectField(mainInput(bensPage)).toHaveValue("Noch nicht fertig");

  // The text is there to copy, and focus went on to the line instead of the start of the page.
  await changeChannel(page, channel, { postingRestricted: true });
  await expect(notice(bensPage)).toBeFocused();
  await expect(bensPage.getByTestId("posting-notice-text")).toHaveValue("Noch nicht fertig");
  await bensPage
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], baseURL === undefined ? {} : { origin: baseURL });
  await bensPage.getByTestId("posting-notice-copy").click();
  await expect(bensPage.getByTestId("toast-draft-copied")).toBeVisible();
  expect(await bensPage.evaluate(() => navigator.clipboard.readText())).toBe("Noch nicht fertig");
  // A reload keeps it as well.
  await bensPage.reload();
  await expect(bensPage.getByTestId("posting-notice-text")).toHaveValue("Noch nicht fertig");

  // Once everybody may post again, it is back in the composer. Focus stays there, before the field: in it, a phone would
  // open its keyboard unasked.
  await bensPage.getByTestId("posting-notice-copy").focus();
  await changeChannel(page, channel, { postingRestricted: false });
  await expectField(mainInput(bensPage)).toHaveValue("Noch nicht fertig");
  await expect(notice(bensPage)).toHaveCount(0);
  await expect(bensPage.getByTestId("composer-area")).toBeFocused();
  await mainInput(bensPage).press("Enter");
  await expect(bodyAt(bensPage, 1)).toHaveText("Noch nicht fertig");

  // Focus stays there as well once the channel is archived under the line.
  await changeChannel(page, channel, { postingRestricted: true });
  await notice(bensPage).focus();
  await changeChannel(page, channel, { archived: true });
  await expect(bensPage.getByTestId("archived-notice")).toBeVisible();
  await expect(bensPage.getByTestId("composer-area")).toBeFocused();
});

test("Save names whoever is ticked but not added yet, and focus stays with the names", async ({ page, newSession }) => {
  const { ben, space, bensPage } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, `neues-${unique()}`);
  await openConversation(page, channel.name);
  await openChannelSettings(page);
  await page.getByTestId("channel-setting-postingRestricted").click();
  await page.getByTestId("channel-posters-add").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("member-search")).toBeFocused();
  await expect(memberOption(page, ben)).toHaveCount(0);

  // Whoever joins meanwhile is offered as well.
  await joinChannel(bensPage, space, channel);
  await memberOption(page, ben).click();
  await saveChannelSettings(page);
  await openConversation(bensPage, channel.name);
  await expect(mainInput(bensPage)).toBeVisible();
  await expect(bensPage.getByTestId("conversation-restricted")).toBeVisible();

  await openChannelSettings(page);
  await expect(posterRow(page, ben)).toHaveAttribute("data-named", "true");
  await posterRow(page, ben).getByTestId("channel-poster-remove").focus();
  await page.keyboard.press("Enter");
  await expect(posterRow(page, ben)).toHaveCount(0);
  await expect(page.getByTestId("channel-posters-add")).toBeFocused();
  await expect(notice(bensPage)).toBeVisible();

  // Ticking somebody is enough for "Save", without any other change.
  await expect(page.getByTestId("channel-settings-save")).toBeDisabled();
  await page.keyboard.press("Enter");
  await memberOption(page, ben).click();
  await saveChannelSettings(page);
  await expect(mainInput(bensPage)).toBeVisible();

  // While a name is being taken back, "Save" waits for it instead of doing nothing.
  await openChannelSettings(page);
  await page.getByTestId("channel-setting-replies").click();
  await expect(page.getByTestId("channel-settings-save")).toBeEnabled();
  const releaseName = await hold(page, "DELETE", "**/posting");
  await posterRow(page, ben).getByTestId("channel-poster-remove").click();
  await expect(page.getByTestId("channel-settings-save")).toBeDisabled();
  releaseName();
  await expect(posterRow(page, ben)).toHaveCount(0);

  // And while the form is being saved, nobody is chosen: the dialog closes behind it.
  const releaseChannel = await hold(page, "PATCH", `**/conversations/${channel.id}`);
  await page.getByTestId("channel-settings-save").click();
  await expect(page.getByTestId("channel-posters-add")).toBeDisabled();
  releaseChannel();
  await expect(page.getByTestId("channel-settings-form")).toHaveCount(0);

  // Whoever is ticked goes with the choice: archived meanwhile, the channel names nobody, and there is nothing to save.
  await openChannelSettings(page);
  await page.getByTestId("channel-posters-add").click();
  await memberOption(page, ben).click();
  await expect(page.getByTestId("channel-settings-save")).toBeEnabled();
  await changeChannel(page, channel, { archived: true });
  await expect(page.getByTestId("channel-posters-choosing")).toHaveCount(0);
  await expect(page.getByTestId("channel-settings-save")).toBeDisabled();
});

test("a period chosen for the messages stays while who may post is saved beside it", async ({ page, newSession }) => {
  const { ben, space, bensPage } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, `neues-${unique()}`);
  await joinChannel(bensPage, space, channel);
  await openConversation(page, channel.name);
  await openConversation(bensPage, channel.name);
  await openChannelSettings(page);
  const period = page.getByTestId("channel-retention-period");
  const save = page.getByTestId("channel-settings-save");
  await period.selectOption("90");

  // The switch and whoever is ticked are saved, and the dialog stays for the period.
  await page.getByTestId("channel-setting-postingRestricted").click();
  await page.getByTestId("channel-posters-add").click();
  await memberOption(page, ben).click();
  await save.click();
  await expect(page.getByTestId("toast-channel-saved")).toBeVisible();
  await expect(posterRow(page, ben)).toHaveAttribute("data-named", "true");
  await expect(bensPage.getByTestId("conversation-restricted")).toBeVisible();
  await expect(mainInput(bensPage)).toBeVisible();
  await expect(save).toBeDisabled();
  await expect(period).toHaveValue("90");

  // So it does where nothing but a name is saved.
  await posterRow(page, ben).getByTestId("channel-poster-remove").click();
  await expect(notice(bensPage)).toBeVisible();
  await page.getByTestId("channel-posters-add").click();
  await memberOption(page, ben).click();
  await save.click();
  await expect(posterRow(page, ben)).toHaveAttribute("data-named", "true");
  await expect(mainInput(bensPage)).toBeVisible();
  await expect(save).toBeDisabled();
  await expect(period).toHaveValue("90");

  // The period goes on from the state all that left behind, and takes back nothing of it. Saved while the names are
  // still on their way, it does not get in the way of what is saved after them.
  await posterRow(page, ben).getByTestId("channel-poster-remove").click();
  await expect(notice(bensPage)).toBeVisible();
  await page.getByTestId("channel-posters-add").click();
  await memberOption(page, ben).click();
  await page.getByTestId("channel-setting-replies").click();
  const releaseName = await hold(page, "PUT", "**/posting");
  await save.click();
  await page.getByTestId("channel-retention-save").click();
  await confirmAlert(page);
  await expect(page.getByTestId("channel-retention-state")).toHaveAttribute("data-next-days", "90");
  releaseName();
  await expect(page.getByTestId("channel-settings-form")).toHaveCount(0);
  await expect(mainInput(bensPage)).toBeVisible();
  await openChannelSettings(page);
  await expect(page.getByTestId("channel-setting-replies")).toHaveAttribute("aria-checked", "false");
  await expect(page.getByTestId("channel-retention-state")).toHaveAttribute("data-next-days", "90");
});
