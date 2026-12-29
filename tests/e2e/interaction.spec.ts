import type { Locator, Page, Request, Route } from "@playwright/test";
import {
  apiError,
  controlEvents,
  confirmAlert,
  createSpace,
  errorToast,
  expectInSpace,
  expectLayersClosed,
  expectShell,
  holdReads,
  holdResponses,
  memberRow,
  openView,
  railItem,
  signUp,
  takeFromRole,
} from "./support/app.ts";
import {
  bodyAt,
  changeChannel,
  conversationLink,
  createChannel,
  expectConversation,
  fillWith,
  history,
  joinChannel,
  mainChannel,
  memberOption,
  messageAt,
  numbered,
  openConversation,
  openDirect,
  openMessageMenu,
  ownMemberId,
  postMessages,
  postReplies,
  postUntilAtEdge,
  railUnread,
  readThread,
  removeFromChannel,
  sendMessage,
  spaceWithTwo,
  storedMessages,
} from "./support/chat.ts";
import { expectField, writeMarkdown } from "./support/composer.ts";
import { expect, test } from "./support/fixtures.ts";
import { createGroup } from "./support/groups.ts";
import {
  afterDeferredWork,
  alsoChoice,
  chooseSkinTone,
  emojiOption,
  inHistory,
  mainInput,
  openThread,
  pickEmoji,
  presence,
  react,
  reaction,
  replyAt,
  replyInThread,
  replyToBoth,
  shortcut,
  suggestion,
  switcherItem,
  thread,
  threadInput,
} from "./support/interaction.ts";
import { toggleAway } from "./support/status.ts";
import { expectSignInPage, newPerson, signIn } from "./support/sign-in.ts";
import { fakeBrowser, recordIn, setLooking, shownIn, workerOf } from "./support/notifications.ts";
import { unique } from "./support/unique.ts";

// The request that runs a slash command.
const COMMAND_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/commands$/;
// The list of a Space's commands.
const COMMAND_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/commands$/;
// The members of a Space: their list and the search in it.
const MEMBERS_PATH = /^\/api\/v1\/spaces\/[^/]+\/members$/;
// The threads a member follows, of a Space or of one of its conversations.
const THREAD_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/threads$/;
// The replies of a thread.
const REPLY_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/messages\/[^/]+\/replies$/;
// What the web client keeps of a thread's replies at most: 20 pages of 50 (apps/web/src/constants/chat.ts).
const REPLIES_PAGE = 50;
const REPLIES_KEPT = 20 * REPLIES_PAGE;
// Where the account keeps the keyboard shortcuts, one key for macOS and one for the other systems.
const SHORTCUTS_SETTING_PATH = /^\/api\/v1\/account\/client-settings\/hotkeys-(mac|other)$/;
// The conversations of a member in a Space.
const CONVERSATION_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations$/;
// The counters of the account, which the page asks for again after `threads.changed`.
const UNREAD_PATH = "/api/v1/account/unread";
// The public channels of a Space: browsing, searching and looking up references.
const CHANNELS_PATH = /^\/api\/v1\/spaces\/[^/]+\/channels$/;

/** The entry is selected in the suggestion list, and the input names it as the active one to assistive technology. */
async function expectActiveSuggestion(input: Locator, entry: Locator): Promise<void> {
  await expect(entry).toHaveAttribute("aria-selected", "true");
  const id = await entry.getAttribute("id");
  expect(id).toBeTruthy();
  await expect(input).toHaveAttribute("aria-activedescendant", id ?? "");
}

/** The replies of the open thread that are in the document, and where the topmost one in view stands. */
interface RepliesView {
  count: number;
  first: number;
  last: number;
  /** The first reply that is not above the view, with its distance from the top of the view. */
  top: { seq: number; y: number };
}

async function repliesView(page: Page): Promise<RepliesView> {
  return thread(page)
    .getByTestId("thread-scroller")
    .evaluate((scroller) => {
      const edge = scroller.getBoundingClientRect().top;
      const replies = [...scroller.querySelectorAll('[data-testid="thread-replies"] [data-testid="message"]')];
      const seqOf = (reply: Element | undefined) => Number(reply?.getAttribute("data-seq"));
      const top = replies.find((reply) => reply.getBoundingClientRect().bottom > edge);
      return {
        count: replies.length,
        first: seqOf(replies[0]),
        last: seqOf(replies.at(-1)),
        top: { seq: seqOf(top), y: (top?.getBoundingClientRect().top ?? Number.NaN) - edge },
      };
    });
}

/** Where this reply of the open thread stands, as its distance from the top of the view. */
async function replyY(page: Page, seq: number): Promise<number> {
  const edge = (await thread(page).getByTestId("thread-scroller").boundingBox())?.y ?? Number.NaN;
  return ((await replyAt(page, seq).boundingBox())?.y ?? Number.NaN) - edge;
}

/**
 * Loads a page of older replies through the button above them and checks that the reply that was at the top of the
 * view is still where it was. Returns the replies afterwards.
 */
async function loadOlderReplies(page: Page): Promise<RepliesView> {
  const button = thread(page).getByTestId("thread-load-older");
  await button.scrollIntoViewIfNeeded();
  const before = await repliesView(page);
  await button.click();
  const first = Math.max(1, before.first - REPLIES_PAGE);
  await expect(thread(page).getByTestId("thread-scroller")).toHaveAttribute("data-first-seq", String(first));
  await expect.poll(async () => Math.abs((await replyY(page, before.top.seq)) - before.top.y)).toBeLessThanOrEqual(2);
  return repliesView(page);
}

async function widthOf(locator: Locator): Promise<number> {
  return (await locator.boundingBox())?.width ?? 0;
}

/** Drags a handle between two columns with the mouse by this many pixels to the right (negative: to the left). */
async function drag(page: Page, handle: Locator, by: number): Promise<void> {
  const box = await handle.boundingBox();
  if (box === null) {
    throw new Error("the handle is not visible");
  }
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + by, y, { steps: 8 });
  await page.mouse.up();
}

test("a reaction appears for both at once, can be taken back, and shows who reacted", async ({ page, newSession }) => {
  const { ben, bensPage } = await spaceWithTwo(page, newSession);
  const annas = await sendMessage(page, "Wer ist dabei?");
  const bens = messageAt(bensPage, 1);
  await expect(bodyAt(bensPage, 1)).toHaveText("Wer ist dabei?");

  // Ben reacts through the picker on the message; the search uses the language of the UI.
  await react(bensPage, bens, "rakete", "🚀");
  await expect(reaction(bens, "🚀")).toHaveAttribute("data-count", "1");
  await expect(reaction(bens, "🚀")).toHaveAttribute("aria-pressed", "true");
  // One's own carries a check mark: the color alone would not say so.
  await expect(reaction(bens, "🚀").getByTestId("reaction-own")).toBeVisible();
  // Anna sees it without reloading and joins in with one click.
  await expect(reaction(annas, "🚀")).toHaveAttribute("aria-pressed", "false");
  await expect(reaction(annas, "🚀").getByTestId("reaction-own")).toHaveCount(0);
  await reaction(annas, "🚀").click();
  await expect(reaction(annas, "🚀")).toHaveAttribute("data-count", "2");
  await expect(reaction(annas, "🚀")).toHaveAttribute("aria-pressed", "true");
  await expect(reaction(annas, "🚀").getByTestId("reaction-own")).toBeVisible();
  await expect(reaction(bens, "🚀")).toHaveAttribute("data-count", "2");

  // Next to the existing ones is the picker for another emoji.
  await annas.getByTestId("reaction-add").click();
  await pickEmoji(page, "daumen", "👍");
  await expect(reaction(bens, "👍")).toHaveAttribute("data-count", "1");
  await reaction(annas, "👍").click();
  await expect(reaction(bens, "👍")).toHaveCount(0);

  // The dialog lists who reacted.
  await openMessageMenu(page, annas);
  await page.getByTestId("message-show-reactions").click();
  const dialog = page.getByTestId("reactions-dialog");
  await expect(dialog.getByTestId("reaction-members")).toHaveAttribute("data-complete", "true");
  await expect(dialog.locator('[data-testid="reaction-member"][data-emoji="🚀"]')).toHaveCount(2);
  await expect(dialog.locator(`[data-testid="reaction-member"][data-name=${JSON.stringify(ben.name)}]`)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // Ben takes his back: Anna's stays. With the last one the row disappears.
  await reaction(bens, "🚀").click();
  await expect(reaction(bens, "🚀")).toHaveAttribute("data-count", "1");
  await expect(reaction(bens, "🚀")).toHaveAttribute("aria-pressed", "false");
  await expect(reaction(annas, "🚀")).toHaveAttribute("data-count", "1");
  await reaction(annas, "🚀").click();
  await expect(annas.getByTestId("reactions")).toHaveCount(0);
  await expect(bens.getByTestId("reactions")).toHaveCount(0);
});

test("a pinned message is marked for both at once and listed in the column next to the history", async ({
  page,
  newSession,
}) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const first = await sendMessage(page, "Erster Punkt");
  await sendMessage(page, "Zweiter Punkt");
  await expect(bodyAt(bensPage, 2)).toHaveText("Zweiter Punkt");
  const annasId = await ownMemberId(page, space);
  const bensId = await ownMemberId(bensPage, space);
  const annasButton = page.getByTestId("conversation-pins");
  const bensButton = bensPage.getByTestId("conversation-pins");
  await expect(bensButton).toHaveAttribute("data-count", "0");

  // Anna pins her first message: nothing is posted, and Ben sees the mark and the number without reloading.
  await openMessageMenu(page, first);
  await page.getByTestId("message-pin").click();
  await expect(first.getByTestId("message-pinned")).toHaveAttribute("data-pinned-by", annasId);
  await expect(messageAt(bensPage, 1)).toHaveAttribute("data-pinned", "true");
  await expect(messageAt(bensPage, 1).getByTestId("message-pinned")).toHaveAttribute("data-pinned-by", annasId);
  await expect(bensButton).toHaveAttribute("data-count", "1");
  await expect(messageAt(bensPage, 2)).toHaveAttribute("data-pinned", "false");
  await expect(bensPage.getByTestId("message")).toHaveCount(2);

  // Ben opens the list from the header and pins the second message as well: the newest pin comes first.
  await bensButton.click();
  await expect(bensButton).toHaveAttribute("aria-pressed", "true");
  const bensColumn = bensPage.getByTestId("pins");
  const bensPins = bensColumn.getByTestId("pin-link");
  await expect(bensPins).toHaveCount(1);
  await openMessageMenu(bensPage, messageAt(bensPage, 2));
  await bensPage.getByTestId("message-pin").click();
  await expect(bensPins).toHaveCount(2);
  await expect(bensPins.first()).toContainText("Zweiter Punkt");
  await expect(bensPins.first().getByTestId("pin-by")).toHaveAttribute("data-pinned-by", bensId);
  await expect(annasButton).toHaveAttribute("data-count", "2");

  // An entry leads to the message's permalink; the column stays open next to the history.
  const firstId = await first.getAttribute("data-message-id");
  await bensColumn.locator(`[data-testid="pin-link"][data-message-id="${firstId}"]`).click();
  await expect(bensPage).toHaveURL(new RegExp(`/m/${firstId}\\?pins=true$`));
  await expect(messageAt(bensPage, 1)).toHaveAttribute("data-anchor", "true");
  await expect(bensPins).toHaveCount(2);

  // The keyboard shortcut opens the list, which then has focus, and closes it again; from inside the column, focus
  // continues at the button.
  await page.keyboard.press("ControlOrMeta+Shift+L");
  const annasColumn = page.getByTestId("pins");
  await expect(annasColumn).toBeFocused();
  await expect(annasColumn.getByTestId("pin-link")).toHaveCount(2);
  await page.keyboard.press("ControlOrMeta+Shift+L");
  await expect(annasColumn).toHaveCount(0);
  await expect(annasButton).toBeFocused();

  // Anna unpins the first message: the mark goes for both, and Ben's list keeps the second one.
  await openMessageMenu(page, first);
  await page.getByTestId("message-unpin").click();
  await expect(messageAt(bensPage, 1)).toHaveAttribute("data-pinned", "false");
  await expect(messageAt(bensPage, 1).getByTestId("message-pinned")).toHaveCount(0);
  await expect(bensPins).toHaveCount(1);
  await expect(bensButton).toHaveAttribute("data-count", "1");

  // Deleting a pinned message takes its pin with it.
  await openMessageMenu(page, messageAt(page, 2));
  await page.getByTestId("message-delete").click();
  await confirmAlert(page);
  await expect(messageAt(bensPage, 2)).toHaveAttribute("data-deleted", "true");
  await expect(bensButton).toHaveAttribute("data-count", "0");
  await expect(bensColumn.getByTestId("pins-empty")).toBeVisible();

  // Closing from inside the column leads to the button in the header.
  await bensColumn.getByTestId("pins-close").click();
  await expect(bensColumn).toHaveCount(0);
  await expect(bensButton).toBeFocused();
  await expect(bensButton).toHaveAttribute("aria-pressed", "false");
});

test("replies appear in the thread, count for those who follow it, and drop when read", async ({
  page,
  newSession,
}) => {
  const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const rail = railItem(page, space.slug);
  await sendMessage(page, "Wann treffen wir uns?");
  await expect(bodyAt(bensPage, 1)).toHaveText("Wann treffen wir uns?");
  await expect(page.getByTestId("nav-threads")).toHaveAttribute("data-unread", "0");
  await expect(page.getByTestId("nav-threads")).toHaveCSS("font-weight", "400");

  // With a mouse, clicks on the message select its text and open no thread, as a tap does on a touch screen: the
  // button on it does.
  await expect(messageAt(bensPage, 1)).toHaveAttribute("data-starts-thread", "false");
  await bodyAt(bensPage, 1).dblclick();
  await expect.poll(() => bensPage.evaluate(() => window.getSelection()?.toString() ?? "")).not.toBe("");
  await expect(thread(bensPage)).toHaveCount(0);

  // Ben replies in the thread. The history does not show the reply, only the reply count on the root message.
  await openThread(bensPage, messageAt(bensPage, 1));
  await expect(thread(bensPage).getByTestId("thread-replies-count")).toHaveAttribute("data-count", "0");
  await replyInThread(bensPage, "Um zehn");
  await expect(inHistory(bensPage, 1).getByTestId("thread-summary")).toHaveAttribute("data-replies", "1");
  await expect(history(bensPage).getByTestId("message")).toHaveCount(1);
  await expect(messageAt(page, 1).getByTestId("thread-summary")).toHaveAttribute("data-replies", "1");
  // The summary names who replied, also for those who do not see the circles with initials.
  await expect(messageAt(page, 1).getByTestId("thread-participants")).toHaveAttribute("data-names", ben.name);

  // Anna wrote the root message: with the first reply she follows the thread, and it counts as unread. The channel
  // itself does not count replies.
  await expect(page.getByTestId("nav-threads")).toHaveAttribute("data-unread", "1");
  await expect(page.getByTestId("threads-unread")).toHaveText("1");
  // Like a conversation, "Threads" is semibold while it reports something unread; counters are always semibold.
  await expect(page.getByTestId("nav-threads")).toHaveCSS("font-weight", "600");
  await expect(page.getByTestId("threads-unread")).toHaveCSS("font-weight", "600");
  await expect(conversationLink(page, main.name)).toHaveAttribute("data-unread", "0");
  // The Space rail counts it too: otherwise it would show nothing although something is waiting in the Space.
  await expect(rail).toHaveAttribute("data-threads", "1");
  await expect(rail).toHaveAttribute("data-unread", "0");
  await expect(railUnread(rail)).toHaveText("1");

  // The "Threads" view lists it; from there it opens next to its conversation.
  await page.getByTestId("nav-threads").click();
  const link = page.getByTestId("thread-link");
  await expect(link).toHaveCount(1);
  await expect(link).toHaveAttribute("data-unread", "1");
  await link.click();
  await expectConversation(page, main.name);
  await expect(replyAt(page, 1).getByTestId("message-body")).toHaveText("Um zehn");
  await expect(thread(page).getByTestId("thread-follow")).toHaveAttribute("data-following", "true");
  // Read: the counter drops, and the entry is in normal weight again.
  await expect(page.getByTestId("nav-threads")).toHaveAttribute("data-unread", "0");
  await expect(page.getByTestId("nav-threads")).toHaveCSS("font-weight", "400");
  await expect(rail).toHaveAttribute("data-threads", "0");
  await expect(railUnread(rail)).toHaveCount(0);

  // Anna's reply appears at once in Ben's open thread.
  await replyInThread(page, "Passt");
  await expect(replyAt(bensPage, 2).getByTestId("message-body")).toHaveText("Passt");
  await expect(inHistory(bensPage, 1).getByTestId("thread-summary")).toHaveAttribute("data-replies", "2");

  // The open thread is in the URL and survives a reload.
  await expect(page).toHaveURL(/[?&]thread=/);
  await page.reload();
  await expectConversation(page, main.name);
  await expect(replyAt(page, 2).getByTestId("message-body")).toHaveText("Passt");

  // For whoever stops following, a new reply no longer counts.
  await thread(page).getByTestId("thread-follow").click();
  await expect(thread(page).getByTestId("thread-follow")).toHaveAttribute("data-following", "false");
  await thread(page).getByTestId("thread-close").click();
  await expect(thread(page)).toHaveCount(0);
  await expect(page).not.toHaveURL(/[?&]thread=/);
  await replyInThread(bensPage, "Bis dann");
  await expect(messageAt(page, 1).getByTestId("thread-summary")).toHaveAttribute("data-replies", "3");
  // Asked fresh from the server: "Threads" lists none any more, and nothing is counted.
  await page.reload();
  await expectConversation(page, main.name);
  await page.getByTestId("nav-threads").click();
  await expect(page.getByTestId("threads-empty")).toBeVisible();
  await expect(page.getByTestId("nav-threads")).toHaveAttribute("data-unread", "0");
  await expect(rail).toHaveAttribute("data-threads", "0");
});

test("arrow up in a thread's empty composer opens one's last reply, not a message of the channel", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const own = await sendMessage(page, "Annas Frage");
  await openThread(page, own);
  const input = threadInput(page);
  const editor = page.getByTestId("message-editor");

  // Her message that starts the thread is none of its replies, and there are none yet.
  await input.press("ArrowUp");
  await expect(input).toBeFocused();
  await expect(editor).toHaveCount(0);
  // While she is editing it there, the key leads back into its field, with what she typed.
  const root = thread(page).getByTestId("thread-root").getByTestId("message");
  await openMessageMenu(page, root);
  await page.getByTestId("message-edit").click();
  await expect(root.getByTestId("message-editor-input")).toBeFocused();
  await page.keyboard.type(" an Ben");
  await input.click();
  await input.press("ArrowUp");
  await expect(root.getByTestId("message-editor-input")).toBeFocused();
  await expectField(root.getByTestId("message-editor-input")).toHaveValue("Annas Frage an Ben");
  await page.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);
  await expect(input).toBeFocused();

  const reply = await replyInThread(page, "Annas Antwor");
  await openThread(bensPage, messageAt(bensPage, 1));
  await replyInThread(bensPage, "Bens Antwort");
  await expect(replyAt(page, 2)).toHaveAttribute("data-own", "false");
  await input.press("ArrowUp");
  await expect(reply.getByTestId("message-editor-input")).toBeFocused();
  await expect(editor).toHaveCount(1);
  await page.keyboard.type("t");
  await page.keyboard.press("Enter");
  await expect(editor).toHaveCount(0);
  await expect(reply.getByTestId("message-body")).toHaveText("Annas Antwort");
  await expect(reply).toHaveAttribute("data-edited", "true");
  await expect(input).toBeFocused();
  await page.keyboard.type("Noch etwas");
  await expectField(input).toHaveValue("Noch etwas");

  // With text the key stays in the composer; the one of the channel opens the message there.
  await input.press("ArrowUp");
  await expect(input).toBeFocused();
  await expect(editor).toHaveCount(0);
  await mainInput(page).press("ArrowUp");
  await expect(inHistory(page, 1).getByTestId("message-editor-input")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(mainInput(page)).toBeFocused();

  // At the upper edge of the column her reply has no room to grow upwards. The whole field is in view all the same, and
  // stays there when the composer goes back to one line.
  const [stored] = await storedMessages(page, main);
  if (stored === undefined) {
    throw new Error("the message was not created");
  }
  const composer = thread(page).getByTestId("composer");
  await input.fill("");
  await postUntilAtEdge(reply, thread(page).getByTestId("thread-scroller"), async () => {
    const [posted] = await postReplies(bensPage, main, stored, ["Noch eine"]);
    await expect(replyAt(page, posted?.seq ?? 0)).toBeInViewport();
  });
  await input.press("ArrowUp");
  await expect(reply.getByTestId("message-editor-input")).toBeFocused();
  await expect(composer).toHaveAttribute("data-active", "false");
  await expect(editor).toBeInViewport({ ratio: 0.99 });
  await page.keyboard.press("Escape");
  await expect(input).toBeFocused();

  // Further up, the thread scrolls there.
  await postReplies(bensPage, main, stored, numbered(30, "Antwort"));
  await expect(reply).not.toBeInViewport();
  await input.press("ArrowUp");
  await expect(reply.getByTestId("message-editor-input")).toBeFocused();
  await expect(composer).toHaveAttribute("data-active", "false");
  await expect(editor).toBeInViewport({ ratio: 0.99 });
  await page.keyboard.press("Escape");
  await expect(input).toBeFocused();
});

test("a reply also sent to the channel stands in both, marked, and the choice is made anew for each reply", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const question = await sendMessage(page, "Wann treffen wir uns?");
  await expect(bodyAt(bensPage, 1)).toHaveText("Wann treffen wir uns?");

  // The choice shows while somebody writes, names the channel and is off; a click leaves the focus in the field.
  await openThread(bensPage, messageAt(bensPage, 1));
  const composer = thread(bensPage).getByTestId("composer");
  await expect(threadInput(bensPage)).toBeVisible();
  await expect(alsoChoice(bensPage)).toHaveCount(0);
  await threadInput(bensPage).focus();
  await expect(alsoChoice(bensPage)).toHaveAttribute("data-state", "unchecked");
  await expect(composer).toContainText(`#${main.name}`);
  await alsoChoice(bensPage).click();
  await expect(alsoChoice(bensPage)).toHaveAttribute("data-state", "checked");
  await expect(threadInput(bensPage)).toBeFocused();
  // A command answers only where it is typed: with one in the field there is nothing to choose.
  await threadInput(bensPage).fill("/help");
  await expect(alsoChoice(bensPage)).toBeDisabled();
  await expect(alsoChoice(bensPage)).toHaveAttribute("data-state", "unchecked");
  await threadInput(bensPage).fill("");
  await expect(alsoChoice(bensPage)).toHaveAttribute("data-state", "checked");
  // At rest it stays only while it is ticked: nothing goes to the channel without saying so.
  await threadInput(bensPage).blur();
  await expect(composer).toHaveAttribute("data-active", "false");
  await expect(alsoChoice(bensPage)).toHaveAttribute("data-state", "checked");
  await alsoChoice(bensPage).click();
  await expect(alsoChoice(bensPage)).toHaveCount(0);
  // With the keyboard, focus stays on the choice, and the row with it until focus moves on.
  await threadInput(bensPage).focus();
  await alsoChoice(bensPage).click();
  await threadInput(bensPage).blur();
  await expect(composer).toHaveAttribute("data-active", "false");
  await alsoChoice(bensPage).focus();
  await alsoChoice(bensPage).press("Space");
  await expect(alsoChoice(bensPage)).toHaveAttribute("data-state", "unchecked");
  await expect(alsoChoice(bensPage)).toBeFocused();
  await expect(composer).toHaveAttribute("data-active", "false");
  await alsoChoice(bensPage).blur();
  await expect(alsoChoice(bensPage)).toHaveCount(0);

  // In the thread the reply is marked as sent to the channel, in the channel with what it answers.
  const reply = await replyToBoth(bensPage, "Um zehn");
  await expect(reply.getByTestId("message-also-sent")).toBeVisible();
  await expect(reply.getByTestId("message-replied")).toHaveCount(0);
  for (const view of [page, bensPage]) {
    const inChannel = inHistory(view, 2);
    await expect(inChannel.getByTestId("message-body")).toHaveText("Um zehn");
    await expect(inChannel.getByTestId("message-replied-text")).toHaveText("Wann treffen wir uns?");
    await expect(inChannel.getByTestId("message-also-sent")).toHaveCount(0);
    await expect(inChannel.getByTestId("message-newer-replies")).toHaveCount(0);
    await expect(inHistory(view, 1).getByTestId("thread-summary")).toHaveAttribute("data-replies", "1");
  }

  // The next reply stays in the thread; in the channel, the first one leads to it.
  const plain = await replyInThread(bensPage, "Oder um elf");
  await expect(plain).toHaveAttribute("data-also-sent", "false");
  await expect(plain.getByTestId("message-also-sent")).toHaveCount(0);
  await expect(inHistory(page, 2).getByTestId("message-newer-replies")).toBeVisible();
  await expect(history(page).getByTestId("message")).toHaveCount(2);

  // What the root message says now shows on the reply as well.
  await openMessageMenu(page, question);
  await page.getByTestId("message-edit").click();
  await page.getByTestId("message-editor-input").fill("Wann treffen wir uns morgen?");
  await page.getByTestId("message-editor-input").press("Enter");
  for (const view of [page, bensPage]) {
    await expect(inHistory(view, 2).getByTestId("message-replied-text")).toHaveText("Wann treffen wir uns morgen?");
  }

  // From the channel, the mark opens the thread at the reply. The thread shows the question a second time, so its ID is
  // read before.
  const questionId = await question.getAttribute("data-message-id");
  await inHistory(page, 2).getByTestId("message-replied").click();
  await expect(thread(page)).toHaveAttribute("data-root-id", questionId ?? "");
  await expect(replyAt(page, 1)).toHaveAttribute("data-highlighted", "true");
  await expect(replyAt(page, 2).getByTestId("message-body")).toHaveText("Oder um elf");

  // It is one message: a reaction, an edit and its deletion show in both places.
  await react(page, inHistory(page, 2), "daumen", "👍");
  await expect(reaction(replyAt(page, 1), "👍")).toHaveAttribute("data-count", "1");
  await expect(reaction(replyAt(bensPage, 1), "👍")).toHaveAttribute("data-count", "1");
  await openMessageMenu(bensPage, reply);
  await bensPage.getByTestId("message-edit").click();
  await bensPage.getByTestId("message-editor-input").fill("Um neun");
  await bensPage.getByTestId("message-editor-input").press("Enter");
  for (const view of [page, bensPage]) {
    await expect(inHistory(view, 2).getByTestId("message-body")).toHaveText("Um neun");
    await expect(replyAt(view, 1).getByTestId("message-body")).toHaveText("Um neun");
  }
  await openMessageMenu(bensPage, inHistory(bensPage, 2));
  await bensPage.getByTestId("message-delete").click();
  await confirmAlert(bensPage);
  for (const view of [page, bensPage]) {
    await expect(inHistory(view, 2)).toHaveAttribute("data-deleted", "true");
    await expect(replyAt(view, 1)).toHaveAttribute("data-deleted", "true");
  }
});

test("a reply also sent to the channel counts there, and its permalink leads to its place in the channel", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const aside = await createChannel(page, space, `abseits-${unique()}`);
  await joinChannel(bensPage, space, aside);
  await openConversation(bensPage, aside.name);
  const question = await sendMessage(page, "Wer kommt mit?");
  await expect(conversationLink(bensPage, main.name)).toHaveAttribute("data-unread", "1");

  // Only what also goes to the channel counts there.
  await openThread(page, question);
  await replyInThread(page, "Ich schon mal");
  const reply = await replyToBoth(page, "Und wer noch?");
  await expect(conversationLink(bensPage, main.name)).toHaveAttribute("data-unread", "2");
  // Whoever writes it has read it in the channel as well.
  await expect(conversationLink(page, main.name)).toHaveAttribute("data-unread", "0");

  const replyId = await reply.getAttribute("data-message-id");
  await bensPage.goto(`/s/${space.slug}/c/${main.id}/m/${replyId}`);
  await expectConversation(bensPage, main.name);
  await expect(inHistory(bensPage, 2)).toHaveAttribute("data-anchor", "true");
  await expect(inHistory(bensPage, 2).getByTestId("message-body")).toHaveText("Und wer noch?");
  await expect(thread(bensPage)).toHaveCount(0);
  await expect(conversationLink(bensPage, main.name)).toHaveAttribute("data-unread", "0");
});

test("in a direct message the choice says so, and a command that replies takes it with it", async ({
  page,
  newSession,
}) => {
  const { ben, space, bensPage } = await spaceWithTwo(page, newSession);
  await openDirect(page, space, [await ownMemberId(bensPage, space)]);
  await openConversation(page, ben.name);
  await openThread(page, await sendMessage(page, "Kurze Frage"));
  await threadInput(page).click();
  await expect(thread(page).getByTestId("composer")).toContainText("Auch als Direktnachricht senden");

  // `/me` replies in the thread alone, and the next reply is chosen for anew.
  await alsoChoice(page).click();
  await threadInput(page).fill("/me überlegt");
  await threadInput(page).press("Enter");
  await expect(replyAt(page, 1).getByTestId("message-action")).toBeVisible();
  await expect(replyAt(page, 1)).toHaveAttribute("data-also-sent", "false");
  await expect(alsoChoice(page)).toBeEnabled();
  await expect(alsoChoice(page)).toHaveAttribute("data-state", "unchecked");

  const reply = await replyToBoth(page, "Hat sich erledigt");
  await expect(reply.getByTestId("message-also-sent")).toHaveText("Wurde auch als Direktnachricht gesendet");
  await expect(inHistory(page, 2).getByTestId("message-replied-text")).toHaveText("Kurze Frage");
  await expect(history(page).getByTestId("message")).toHaveCount(2);
});

test("the mark in the channel names groups and members its thread's message mentions", async ({ page, newSession }) => {
  const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const design = await createGroup(page, main.spaceId, "design", "Design");
  // Ben is not in this channel: an event does not name him there, and no group (specification 5.8).
  const aside = await createChannel(page, space, `abseits-${unique()}`);
  await openConversation(page, aside.name);
  const bensId = await ownMemberId(bensPage, space);
  await postMessages(page, aside, [`<@&${design.id}> oder <@${bensId}>, wer schaut?`]);
  await openThread(page, messageAt(page, 1));
  await replyToBoth(page, "Ich frage nach");
  const answered = inHistory(page, 2).getByTestId("message-replied-text");
  await expect(answered).toHaveText(`@design oder @${ben.name}, wer schaut?`);
  // The next reply changes the message, whose event names nobody either.
  await replyInThread(page, "Design schaut");
  await expect(inHistory(page, 2).getByTestId("message-newer-replies")).toBeVisible();
  await expect(answered).toHaveText(`@design oder @${ben.name}, wer schaut?`);
});

test("a reply that failed to go out still goes to the channel as well with its retry", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowConsole(/net::ERR_FAILED/);
  const { bensPage } = await spaceWithTwo(page, newSession);
  await openThread(page, await sendMessage(page, "Frage"));
  let failed = false;
  await page.route(
    (url) => REPLY_LIST_PATH.test(url.pathname),
    async (route) => {
      if (route.request().method() !== "POST" || failed) {
        await route.fallback();
        return;
      }
      failed = true;
      await route.abort("failed");
    },
  );
  await threadInput(page).click();
  await alsoChoice(page).click();
  await threadInput(page).fill("Antwort");
  await threadInput(page).press("Enter");
  const outgoing = thread(page).getByTestId("outgoing-message");
  await expect(outgoing).toHaveAttribute("data-status", "failed");
  await expect(outgoing.getByTestId("message-also-sent")).toBeVisible();
  await expect(alsoChoice(page)).toHaveAttribute("data-state", "unchecked");

  await outgoing.getByTestId("outgoing-retry").click();
  await expect(replyAt(page, 1)).toHaveAttribute("data-also-sent", "true");
  await expect(outgoing).toHaveCount(0);
  await expect(inHistory(bensPage, 2).getByTestId("message-body")).toHaveText("Antwort");
  await expect(inHistory(page, 2).getByTestId("message-replied-text")).toHaveText("Frage");
});

test("new replies in a followed thread are marked on its message in the channel until the thread is read", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  await sendMessage(page, "Wann treffen wir uns?");
  await expect(bodyAt(bensPage, 1)).toHaveText("Wann treffen wir uns?");
  const annas = messageAt(page, 1).getByTestId("thread-summary");

  // Ben replies in the thread. Anna wrote the root message and follows the thread from the first reply on: without
  // opening anything she sees on the message that there is something new for her, and how much.
  await openThread(bensPage, messageAt(bensPage, 1));
  await replyInThread(bensPage, "Um zehn");
  await expect(annas).toHaveAttribute("data-replies", "1");
  await expect(annas).toHaveAttribute("data-unread", "1");
  await expect(annas.getByTestId("thread-summary-unread")).toHaveText("1 neu");
  await replyInThread(bensPage, "Oder um elf");
  await expect(annas).toHaveAttribute("data-unread", "2");
  await expect(annas.getByTestId("thread-summary-unread")).toHaveText("2 neu");
  // The channel itself still counts nothing.
  await expect(conversationLink(page, main.name)).toHaveAttribute("data-unread", "0");

  // The marks come from the server, not only from the events. After a reload Anna's is there again, and for Ben, who
  // wrote the replies, nothing is new: asked once the threads he follows have loaded.
  await page.reload();
  await expectConversation(page, main.name);
  await expect(annas).toHaveAttribute("data-unread", "2");
  await expect(annas.getByTestId("thread-summary-unread")).toHaveText("2 neu");
  await bensPage.reload();
  await expectConversation(bensPage, main.name);
  await expect(history(bensPage)).toHaveAttribute("data-thread-marks", "ready");
  const bens = inHistory(bensPage, 1).getByTestId("thread-summary");
  await expect(bens).toHaveAttribute("data-replies", "2");
  await expect(bens).toHaveAttribute("data-unread", "0");
  await expect(bens.getByTestId("thread-summary-unread")).toHaveCount(0);
  await expect(thread(bensPage).getByTestId("thread-scroller")).toHaveAttribute("data-at-end", "true");

  // Anna opens the thread and reads it to its end: the mark clears, here and for Ben nothing changes.
  await annas.click();
  await expect(replyAt(page, 2).getByTestId("message-body")).toHaveText("Oder um elf");
  await expect(inHistory(page, 1).getByTestId("thread-summary")).toHaveAttribute("data-unread", "0");
  await expect(inHistory(page, 1).getByTestId("thread-summary-unread")).toHaveCount(0);
  await expect(page.getByTestId("nav-threads")).toHaveAttribute("data-unread", "0");

  // She closes the thread: it is read, not merely unmarked while it was open. The next reply marks the message again.
  await thread(page).getByTestId("thread-close").click();
  await expect(thread(page)).toHaveCount(0);
  await expect(annas).toHaveAttribute("data-unread", "0");
  await replyInThread(bensPage, "Elf passt");
  await expect(annas).toHaveAttribute("data-replies", "3");
  await expect(annas).toHaveAttribute("data-unread", "1");

  // Whoever stops following sees the number of replies as before, and nothing marked: asked fresh from the server.
  await annas.click();
  await expect(replyAt(page, 3).getByTestId("message-body")).toHaveText("Elf passt");
  await thread(page).getByTestId("thread-follow").click();
  await expect(thread(page).getByTestId("thread-follow")).toHaveAttribute("data-following", "false");
  await thread(page).getByTestId("thread-close").click();
  await expect(thread(page)).toHaveCount(0);
  await replyInThread(bensPage, "Bis dann");
  await expect(annas).toHaveAttribute("data-replies", "4");
  await page.reload();
  await expectConversation(page, main.name);
  await expect(history(page)).toHaveAttribute("data-thread-marks", "ready");
  await expect(annas).toHaveAttribute("data-replies", "4");
  await expect(annas).toHaveAttribute("data-unread", "0");
  await expect(annas.getByTestId("thread-summary-unread")).toHaveCount(0);
});

test("if the followed threads cannot be loaded, the history says so instead of marking nothing", async ({
  page,
  newSession,
  guard,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  await sendMessage(page, "Wann treffen wir uns?");
  await expect(bodyAt(bensPage, 1)).toHaveText("Wann treffen wir uns?");
  await openThread(bensPage, messageAt(bensPage, 1));
  await replyInThread(bensPage, "Um zehn");
  const summary = messageAt(page, 1).getByTestId("thread-summary");
  await expect(summary).toHaveAttribute("data-unread", "1");

  // From now on the list of the threads Anna follows here fails.
  guard.allowStatus(500, THREAD_LIST_PATH);
  let failing = true;
  await page.route(
    (url) => THREAD_LIST_PATH.test(url.pathname) && url.searchParams.has("conversationId"),
    async (route) => {
      if (failing) {
        await route.fulfill(apiError(500, "internal"));
        return;
      }
      await route.fallback();
    },
  );
  await page.reload();
  await expectConversation(page, main.name);
  // The history is there with its messages; that their marks are missing is said below it.
  await expect(page.getByTestId("thread-marks-error")).toBeVisible({ timeout: 20_000 });
  await expect(history(page)).toHaveAttribute("data-thread-marks", "failed");
  await expect(summary).toHaveAttribute("data-replies", "1");
  await expect(summary).toHaveAttribute("data-unread", "0");

  // "Try again", by keyboard, loads them: the mark is there, the notice is gone, and the history has the focus its
  // button had instead of letting it fall to the start of the document.
  failing = false;
  await page.getByTestId("thread-marks-retry").focus();
  await page.keyboard.press("Enter");
  await expect(summary).toHaveAttribute("data-unread", "1");
  await expect(history(page)).toHaveAttribute("data-thread-marks", "ready");
  await expect(page.getByTestId("thread-marks-error")).toHaveCount(0);
  await expect(page.getByTestId("history-scroller")).toBeFocused();

  // The list fails once more, on the question Ben's next reply makes the page ask. This time Anna has the focus on
  // "Try again" and does not use it: loading works again, another reply makes the page ask by itself, and the notice
  // goes with the button she was on. The history takes that focus too.
  failing = true;
  await replyInThread(bensPage, "Oder um elf");
  await expect(page.getByTestId("thread-marks-error")).toBeVisible({ timeout: 20_000 });
  await page.getByTestId("thread-marks-retry").focus();
  failing = false;
  await replyInThread(bensPage, "Oder um zwölf");
  await expect(summary).toHaveAttribute("data-unread", "3");
  await expect(history(page)).toHaveAttribute("data-thread-marks", "ready");
  await expect(page.getByTestId("thread-marks-error")).toHaveCount(0);
  await expect(page.getByTestId("history-scroller")).toBeFocused();
});

test("a reply that arrives while the followed threads load for the first time is still marked", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const [root] = await postMessages(page, main, ["Wann treffen wir uns?"]);
  if (root === undefined) {
    throw new Error("the root message was not stored");
  }
  await expect(bodyAt(bensPage, 1)).toHaveText("Wann treffen wir uns?");
  await postReplies(bensPage, main, root, ["Um zehn"]);
  const summary = messageAt(page, 1).getByTestId("thread-summary");
  await expect(summary).toHaveAttribute("data-unread", "1");

  // Anna looks elsewhere in the Space and reads the thread on another device. The page hears of it, asks for the
  // counters again, as it does on `threads.changed`, and drops the threads of the conversation, which nobody shows.
  const asksForCounters = () => page.waitForRequest((request) => new URL(request.url()).pathname === UNREAD_PATH);
  await openView(page, "members");
  const dropped = asksForCounters();
  await readThread(page, main, root, 1);
  await dropped;

  // Back in the conversation its threads load for the first time. The server has answered that nothing is new; the
  // answer is still on its way.
  const first = await holdResponses(page, THREAD_LIST_PATH);
  await openConversation(page, main.name);
  await expect.poll(() => first.waiting()).toBe(1);
  await expect(history(page)).toHaveAttribute("data-thread-marks", "pending");

  // Meanwhile Ben replies, and the page hears of it.
  const heard = asksForCounters();
  await postReplies(bensPage, main, root, ["Oder um elf"]);
  await heard;
  await first.release();
  // The answer that was on its way does not count as the last word: the page asks again and marks the reply.
  await expect(summary).toHaveAttribute("data-replies", "2");
  await expect(summary).toHaveAttribute("data-unread", "1");
  await expect(history(page)).toHaveAttribute("data-thread-marks", "ready");
});

test("the marks of a history that closes before its followed threads have loaded again are not kept", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const [root] = await postMessages(page, main, ["Wann treffen wir uns?"]);
  if (root === undefined) {
    throw new Error("the root message was not stored");
  }
  await expect(bodyAt(bensPage, 1)).toHaveText("Wann treffen wir uns?");
  await postReplies(bensPage, main, root, ["Um zehn"]);
  const summary = messageAt(page, 1).getByTestId("thread-summary");
  await expect(summary).toHaveAttribute("data-unread", "1");
  await expect(history(page)).toHaveAttribute("data-thread-marks", "ready");

  // Ben replies again, and the page asks for the followed threads once more. Before the answer, Anna looks elsewhere
  // in the Space: the question ends with the history.
  const followed = (url: URL) => url.searchParams.has("conversationId");
  const release = await holdReads(page, THREAD_LIST_PATH, followed);
  const asked = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return request.method() === "GET" && THREAD_LIST_PATH.test(url.pathname) && followed(url);
  });
  await postReplies(bensPage, main, root, ["Oder um elf"]);
  await asked;
  await openView(page, "members");

  // Back in the conversation, while the threads are on their way: the mark from before the reply is not shown from
  // memory.
  await openConversation(page, main.name);
  await expect(history(page)).toHaveAttribute("data-thread-marks", "pending");
  await expect(summary).toHaveAttribute("data-replies", "2");
  await expect(summary).toHaveAttribute("data-unread", "0");
  await release();
  await expect(history(page)).toHaveAttribute("data-thread-marks", "ready");
  await expect(summary).toHaveAttribute("data-unread", "2");
});

test("a conversation that opens right after its thread was read elsewhere marks nothing from memory", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  // The page answers what all browsers hear at once after a random delay of its own. Here the delay is always the same,
  // and from when the test says so, what waits for it waits until the test lets it run: whatever the page does at once
  // has happened by then, and what it does after the delay has not.
  await page.addInitScript(() => {
    Math.random = () => 0.4375;
    const spreadDelay = 0.4375 * 1000;
    const later = window.setTimeout.bind(window);
    const held: (() => void)[] = [];
    const control = window as unknown as { holdSpread: boolean; heldSpread: () => number; releaseSpread: () => void };
    control.holdSpread = false;
    control.heldSpread = () => held.length;
    control.releaseSpread = () => {
      control.holdSpread = false;
      for (const run of held.splice(0)) {
        run();
      }
    };
    window.setTimeout = ((handler: TimerHandler, timeout?: number, ...rest: unknown[]) => {
      if (control.holdSpread && timeout === spreadDelay && typeof handler === "function") {
        held.push(() => handler(...rest));
        return 0;
      }
      return later(handler, timeout, ...rest);
    }) as typeof window.setTimeout;
  });
  await page.reload();
  await expectConversation(page, main.name);
  const [root] = await postMessages(page, main, ["Wann treffen wir uns?"]);
  if (root === undefined) {
    throw new Error("the root message was not stored");
  }
  await expect(bodyAt(bensPage, 1)).toHaveText("Wann treffen wir uns?");
  await postReplies(bensPage, main, root, ["Um zehn"]);
  const summary = messageAt(page, 1).getByTestId("thread-summary");
  await expect(summary).toHaveAttribute("data-unread", "1");
  await expect(history(page)).toHaveAttribute("data-thread-marks", "ready");

  // Anna looks elsewhere in the Space; what the history marked stays behind, shown by nobody. She reads the thread on
  // another device, and this page hears of it: what it does after the delay waits, so it has handled the event.
  await openView(page, "members");
  const release = await holdReads(page, THREAD_LIST_PATH, (url) => url.searchParams.has("conversationId"));
  await page.evaluate(() => {
    (window as unknown as { holdSpread: boolean }).holdSpread = true;
  });
  await readThread(page, main, root, 1);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { heldSpread: () => number }).heldSpread()))
    .toBeGreaterThan(0);

  // Back in the conversation while what the page does after its delay is still held: the marks went when the page
  // heard, not when its delay was over.
  await openConversation(page, main.name);
  await expect(history(page)).toHaveAttribute("data-thread-marks", "pending");
  await expect(summary).toHaveAttribute("data-replies", "1");
  await expect(summary).toHaveAttribute("data-unread", "0");
  await page.evaluate(() => (window as unknown as { releaseSpread: () => void }).releaseSpread());
  await release();
  await expect(history(page)).toHaveAttribute("data-thread-marks", "ready");
  await expect(summary).toHaveAttribute("data-unread", "0");
});

test("an answer that the person no longer belongs to the conversation shows no failure for its marks", async ({
  page,
  newSession,
  guard,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const [root] = await postMessages(page, main, ["Wann treffen wir uns?"]);
  if (root === undefined) {
    throw new Error("the root message was not stored");
  }
  await expect(bodyAt(bensPage, 1)).toHaveText("Wann treffen wir uns?");
  await postReplies(bensPage, main, root, ["Um zehn"]);
  const summary = messageAt(page, 1).getByTestId("thread-summary");
  await expect(summary).toHaveAttribute("data-unread", "1");
  await expect(history(page)).toHaveAttribute("data-thread-marks", "ready");

  // From now on the threads of this conversation are answered as the server answers whoever no longer belongs to it,
  // as after leaving a channel on another device before this page has heard of it. The main channel itself cannot be
  // left; the answer stands in for one that can.
  guard.allowStatus(403, THREAD_LIST_PATH);
  await page.route(
    (url) => THREAD_LIST_PATH.test(url.pathname) && url.searchParams.has("conversationId"),
    (route) => route.fulfill(apiError(403, "forbidden")),
  );
  await postReplies(bensPage, main, root, ["Oder um elf"]);
  await expect(summary).toHaveAttribute("data-replies", "2");

  // The page asks again and hears that the person follows nothing here: no mark, and no failure to report.
  await expect(summary).toHaveAttribute("data-unread", "0");
  await expect(history(page)).toHaveAttribute("data-thread-marks", "ready");
  await expect(page.getByTestId("thread-marks-error")).toHaveCount(0);
});

test("followed threads asked for before an interruption are asked for again after it", async ({ page, newSession }) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const side = await createChannel(page, space, `runde-${unique()}`);
  await joinChannel(bensPage, space, side);
  const [root] = await postMessages(page, side, ["Wer bringt Kuchen mit?"]);
  if (root === undefined) {
    throw new Error("the root message was not stored");
  }
  await postReplies(bensPage, side, root, ["Ich"]);
  const line = await controlEvents(page);
  await page.reload();
  await expectConversation(page, main.name);
  // What the first hello reloads has been answered by now: none of it is held back below, and the interruption is
  // the only one to ask again.
  await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "open");
  await expect(history(page)).toHaveAttribute("data-thread-marks", "ready");

  // Anna opens the channel for the first time in this page. The server has answered that a reply is new to her; the
  // answer is still on its way when the connection breaks.
  const first = await holdResponses(page, THREAD_LIST_PATH);
  await openConversation(page, side.name);
  await expect.poll(() => first.waiting()).toBe(1);
  await line.cut();
  await expect(page.getByTestId("connection-status")).not.toHaveAttribute("data-status", "open");
  // Meanwhile she reads the thread on another device: this page hears nothing of it.
  await readThread(page, side, root, 1);
  line.restore();
  await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "open", { timeout: 30_000 });
  await first.release();

  // The answer from before the interruption is not the last word: the page asks again, and nothing is marked.
  const summary = messageAt(page, 1).getByTestId("thread-summary");
  await expect(summary).toHaveAttribute("data-replies", "1");
  await expect(summary).toHaveAttribute("data-unread", "0");
  await expect(history(page)).toHaveAttribute("data-thread-marks", "ready");
  await expect(summary.getByTestId("thread-summary-unread")).toHaveCount(0);
});

test("leaving a channel and coming back on another device clears the marks of a history that stays in view", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowLosingAccess();
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const annasId = await ownMemberId(page, space);
  const side = await createChannel(page, space, `runde-${unique()}`);
  await joinChannel(bensPage, space, side);
  await openConversation(page, side.name);
  const [root] = await postMessages(page, side, ["Wer bringt Kuchen mit?"]);
  if (root === undefined) {
    throw new Error("the root message was not stored");
  }
  await postReplies(bensPage, side, root, ["Ich"]);
  const summary = messageAt(page, 1).getByTestId("thread-summary");
  await expect(summary).toHaveAttribute("data-unread", "1");

  // On another device Anna leaves the channel and joins it again, before this page has asked for the new list of her
  // conversations: for this page she never left, and its history stays in view.
  const releaseList = await holdReads(page, CONVERSATION_LIST_PATH);
  await removeFromChannel(page, side, annasId);
  await joinChannel(page, space, side);
  await releaseList();

  // Whoever leaves follows nothing there any more: the mark goes, the number of replies stays.
  await expect(summary).toHaveAttribute("data-unread", "0");
  await expect(history(page)).toHaveAttribute("data-thread-marks", "ready");
  await expect(summary).toHaveAttribute("data-replies", "1");
  await expect(summary.getByTestId("thread-summary-unread")).toHaveCount(0);
});

test("after an interruption a conversation does not open with the marks from before", async ({ page, newSession }) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const line = await controlEvents(page);
  await page.reload();
  await expectConversation(page, main.name);
  const [root] = await postMessages(page, main, ["Wann treffen wir uns?"]);
  if (root === undefined) {
    throw new Error("the root message was not stored");
  }
  await expect(bodyAt(bensPage, 1)).toHaveText("Wann treffen wir uns?");
  await postReplies(bensPage, main, root, ["Um zehn"]);
  const summary = messageAt(page, 1).getByTestId("thread-summary");
  await expect(summary).toHaveAttribute("data-unread", "1");

  // Anna looks elsewhere in the Space; what the history marked stays behind, shown by nobody. Then the connection
  // breaks, and she reads the thread on another device: this page does not hear of it.
  await openView(page, "members");
  await line.cut();
  await expect(page.getByTestId("connection-status")).not.toHaveAttribute("data-status", "open");
  await readThread(page, main, root, 1);
  line.restore();
  await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "open", { timeout: 30_000 });

  // Back in the conversation, while the threads she follows are still on their way: nothing is marked from memory.
  const release = await holdReads(page, THREAD_LIST_PATH, (url) => url.searchParams.has("conversationId"));
  await openConversation(page, main.name);
  await expect(history(page)).toHaveAttribute("data-thread-marks", "pending");
  await expect(summary).toHaveAttribute("data-replies", "1");
  await expect(summary).toHaveAttribute("data-unread", "0");
  await release();
  await expect(history(page)).toHaveAttribute("data-thread-marks", "ready");
  await expect(summary).toHaveAttribute("data-unread", "0");
});

test("for whoever is removed from a channel, its thread stops counting at once", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowLosingAccess();
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const side = await createChannel(page, space, `runde-${unique()}`);
  await joinChannel(bensPage, space, side);
  const rail = railItem(bensPage, space.slug);

  // Ben asks in the channel, Anna replies in the thread: Ben follows it and has something unread there while he reads
  // elsewhere.
  await openConversation(bensPage, side.name);
  await sendMessage(bensPage, "Wer bringt Kuchen mit?");
  await openConversation(bensPage, main.name);
  await openConversation(page, side.name);
  await expect(bodyAt(page, 1)).toHaveText("Wer bringt Kuchen mit?");
  await openThread(page, messageAt(page, 1));
  await replyInThread(page, "Ich");
  await expect(bensPage.getByTestId("nav-threads")).toHaveAttribute("data-unread", "1");
  await expect(rail).toHaveAttribute("data-threads", "1");
  // He sees it in the "Threads" view and reads on elsewhere: the list is loaded and would stay as it is if nothing
  // refreshed it.
  await bensPage.getByTestId("nav-threads").click();
  await expect(bensPage.getByTestId("thread-list").getByRole("listitem")).toHaveCount(1);
  await openConversation(bensPage, main.name);
  await expect(bensPage.getByTestId("nav-threads")).toHaveAttribute("data-unread", "1");

  // Anna removes him from the channel. Without a reload the thread no longer counts, and the "Threads" view does not
  // list it: a thread only counts while one belongs to its conversation.
  await removeFromChannel(page, side, bensId);
  await expect(conversationLink(bensPage, side.name)).toHaveCount(0);
  await expect(bensPage.getByTestId("nav-threads")).toHaveAttribute("data-unread", "0");
  await expect(rail).toHaveAttribute("data-threads", "0");
  await bensPage.getByTestId("nav-threads").click();
  await expect(bensPage.getByTestId("threads-empty")).toBeVisible();
});

test("a reopened thread shows the new-messages divider before what was added since the last read", async ({
  page,
  newSession,
}) => {
  const { bensPage } = await spaceWithTwo(page, newSession);
  await sendMessage(page, "Frage");
  await expect(bodyAt(bensPage, 1)).toHaveText("Frage");
  await openThread(bensPage, messageAt(bensPage, 1));
  await replyInThread(bensPage, "eins");
  const unreadRow = thread(page)
    .getByRole("listitem")
    .filter({ has: page.getByTestId("unread-divider") });

  // Anna reads the first reply and closes the thread.
  await expect(page.getByTestId("nav-threads")).toHaveAttribute("data-unread", "1");
  await messageAt(page, 1).getByTestId("thread-summary").click();
  await expect(replyAt(page, 1).getByTestId("message-body")).toHaveText("eins");
  await expect(unreadRow.getByTestId("message")).toHaveAttribute("data-seq", "1");
  await expect(page.getByTestId("nav-threads")).toHaveAttribute("data-unread", "0");
  await thread(page).getByTestId("thread-close").click();
  await expect(thread(page)).toHaveCount(0);

  // Ben replies again. The read state from before no longer applies: on opening, the divider is before the new reply.
  await replyInThread(bensPage, "zwei");
  await expect(messageAt(page, 1).getByTestId("thread-summary")).toHaveAttribute("data-replies", "2");
  await expect(page.getByTestId("nav-threads")).toHaveAttribute("data-unread", "1");
  await messageAt(page, 1).getByTestId("thread-summary").click();
  await expect(replyAt(page, 2).getByTestId("message-body")).toHaveText("zwei");
  await expect(unreadRow.getByTestId("message")).toHaveAttribute("data-seq", "2");
  await expect(page.getByTestId("nav-threads")).toHaveAttribute("data-unread", "0");
});

test("in a narrow window the thread lies over the conversation, which stays in place", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  await sendMessage(page, "Frage");
  await openThread(page, messageAt(page, 1));
  await replyInThread(page, "Antwort");
  await expect(page.getByTestId("conversation")).toBeVisible();
  await expect(page).toHaveTitle(`#${main.name} · ${space.name} · Nacho`);
  await history(page).evaluate((element) => element.setAttribute("data-probe", "stayed"));

  // Below the width for columns the thread lies over the conversation; it names itself in the window title. The
  // conversation stays in place beneath it, out of reach.
  await page.setViewportSize({ width: 600, height: 900 });
  await expect(page.getByTestId("app-shell")).toHaveAttribute("data-layout", "narrow");
  await expect(replyAt(page, 1).getByTestId("message-body")).toHaveText("Antwort");
  await expect(thread(page).getByTestId("thread-context")).toHaveText(main.name);
  await expect(page.getByTestId("conversation")).toHaveAttribute("data-covered", "true");
  await expect(page.getByTestId("conversation")).toHaveAttribute("inert", "");
  await expect(page).toHaveTitle(`Thread in ${main.name} · ${space.name} · Nacho`);

  // Closing leads back to the conversation, the summary back into the thread.
  await thread(page).getByTestId("thread-close").click();
  await expect(thread(page)).toHaveCount(0);
  await expect(page.getByTestId("conversation")).toHaveAttribute("data-covered", "false");
  await expect(page.getByTestId("conversation-name")).toHaveText(main.name);
  await expect(page).toHaveTitle(`#${main.name} · ${space.name} · Nacho`);
  await inHistory(page, 1).getByTestId("thread-summary").click();
  await expect(replyAt(page, 1).getByTestId("message-body")).toHaveText("Antwort");
  await expect(page.getByTestId("conversation")).toHaveAttribute("data-covered", "true");

  // When the window is wide again, both are side by side, and the conversation is still the same.
  await page.setViewportSize({ width: 1280, height: 900 });
  await expectConversation(page, main.name);
  await expect(page.getByTestId("conversation")).toHaveAttribute("data-covered", "false");
  await expect(replyAt(page, 1).getByTestId("message-body")).toHaveText("Antwort");
  await expect(history(page)).toHaveAttribute("data-probe", "stayed");
});

test("the permalink of a reply opens its thread and highlights it", async ({ page, newSession, context, baseURL }) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  await sendMessage(page, "Frage");
  await openThread(page, messageAt(page, 1));
  await replyInThread(page, "erste Antwort");
  const reply = await replyInThread(page, "zweite Antwort");
  const rootId = await thread(page).getAttribute("data-root-id");
  const replyId = await reply.getAttribute("data-message-id");

  await context.grantPermissions(
    ["clipboard-read", "clipboard-write"],
    baseURL === undefined ? {} : { origin: baseURL },
  );
  await openMessageMenu(page, reply);
  await page.getByTestId("message-copy-link").click();
  await expect(page.getByTestId("toast-link-copied")).toBeVisible();
  const permalink = await page.evaluate(() => navigator.clipboard.readText());
  expect(permalink).toContain(`/m/${replyId}`);

  // Ben follows the link: the URL then names the thread, and the reply is highlighted.
  await bensPage.goto(permalink);
  await expectConversation(bensPage, main.name);
  await expect(thread(bensPage)).toHaveAttribute("data-root-id", rootId ?? "");
  await expect(replyAt(bensPage, 2)).toHaveAttribute("data-highlighted", "true");
  await expect(replyAt(bensPage, 2).getByTestId("message-body")).toHaveText("zweite Antwort");
  await expect(bensPage).toHaveURL(new RegExp(`[?&]thread=${rootId}`));

  // The thread closes and opens again, and the linked message stays in the URL: the history does not reopen at a
  // different place.
  await thread(bensPage).getByTestId("thread-close").click();
  await expect(thread(bensPage)).toHaveCount(0);
  await expect(bensPage).toHaveURL(new RegExp(`/m/${rootId}$`));
  await expect(inHistory(bensPage, 1)).toHaveAttribute("data-anchor", "true");
  await inHistory(bensPage, 1).getByTestId("thread-summary").click();
  await expect(thread(bensPage)).toHaveAttribute("data-root-id", rootId ?? "");
  await expect(bensPage).toHaveURL(new RegExp(`/m/${rootId}\\?thread=${rootId}$`));
});

test("the permalink of an old reply opens a long thread at that reply, and the thread loads on from there", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const [root] = await postMessages(page, main, ["Zählt mit"]);
  if (root === undefined) {
    throw new Error("the root message was not stored");
  }
  const replies = await postReplies(page, main, root, numbered(150, "Antwort"));
  const linked = replies[59];
  if (linked === undefined) {
    throw new Error("the linked reply was not stored");
  }
  expect(linked.seq).toBe(60);

  // Ben follows the link to a reply far before the end of the thread: the thread opens at it, and it is highlighted.
  await bensPage.goto(linked.permalink);
  await expectConversation(bensPage, main.name);
  await expect(thread(bensPage)).toHaveAttribute("data-root-id", root.id);
  const scroller = thread(bensPage).getByTestId("thread-scroller");
  await expect(replyAt(bensPage, 60)).toHaveAttribute("data-highlighted", "true");
  await expect(replyAt(bensPage, 60).getByTestId("message-body")).toHaveText("Antwort 60");
  await expect(replyAt(bensPage, 60)).toBeInViewport();
  // What is loaded is the page around the reply, not the end of the thread.
  await expect(scroller).toHaveAttribute("data-first-seq", "36");
  await expect(scroller).toHaveAttribute("data-last-seq", "85");
  await expect(scroller).toHaveAttribute("data-at-end", "false");
  await expect(replyAt(bensPage, 150)).toHaveCount(0);

  // Older replies load on request, above what Ben has in front of him when he asks for them: the first reply that
  // was loaded stays in view.
  await thread(bensPage).getByTestId("thread-load-older").click();
  await expect(scroller).toHaveAttribute("data-first-seq", "1");
  await expect(thread(bensPage).getByTestId("thread-load-older")).toHaveCount(0);
  await expect(scroller).toHaveAttribute("data-last-seq", "85");
  await expect(replyAt(bensPage, 36)).toBeInViewport();
  await expect(replyAt(bensPage, 1)).not.toBeInViewport();

  // At the end of what is loaded the next replies load, below what Ben reads: the view does not jump to them.
  await scroller.evaluate((element) => element.scrollTo(0, element.scrollHeight));
  await expect(scroller).toHaveAttribute("data-last-seq", "135");
  await expect(scroller).toHaveAttribute("data-at-end", "false");
  await expect(replyAt(bensPage, 85)).toBeInViewport();
  await expect(replyAt(bensPage, 135)).not.toBeInViewport();

  // "Jump to latest" leads to the end of the thread, from wherever. Anna replies while the page with the newest
  // replies is on its way to Ben: it is a reply short when it arrives, and the view still ends up at the end, with
  // that reply.
  await scroller.evaluate((element) => element.scrollTo(0, 0));
  await expect(scroller).toHaveAttribute("data-at-bottom", "false");
  const newest = await holdResponses(bensPage, REPLY_LIST_PATH);
  await thread(bensPage).getByTestId("thread-jump-latest").focus();
  await bensPage.keyboard.press("Enter");
  await expect.poll(() => newest.waiting()).toBe(1);
  await postReplies(page, main, root, ["Mittendrin"]);
  await expect(inHistory(bensPage, 1).getByTestId("thread-summary")).toHaveAttribute("data-replies", "151");
  await newest.release();
  await expect(scroller).toHaveAttribute("data-last-seq", "151");
  await expect(scroller).toHaveAttribute("data-at-end", "true");
  await expect(scroller).toHaveAttribute("data-at-bottom", "true");
  await expect(replyAt(bensPage, 151).getByTestId("message-body")).toHaveText("Mittendrin");
  await expect(replyAt(bensPage, 151)).toBeInViewport();
  await expect(replyAt(bensPage, 60)).toHaveCount(0);
  // The button is gone, and the thread has the focus it had instead of letting it fall to the start of the document.
  await expect(thread(bensPage).getByTestId("thread-jump-latest")).toHaveCount(0);
  await expect(scroller).toBeFocused();
  // From the end the thread follows what is added, as always.
  await postReplies(page, main, root, ["Noch eine"]);
  await expect(replyAt(bensPage, 152).getByTestId("message-body")).toHaveText("Noch eine");
  await expect(replyAt(bensPage, 152)).toBeInViewport();

  // Ben closes the thread and opens it again from its message: without a link it opens at its end. The thread came
  // with the address, so closing it gives way in its entry (3.16); opened from the message, it gets an entry of its own.
  await thread(bensPage).getByTestId("thread-close").click();
  await expect(thread(bensPage)).toHaveCount(0);
  await expect(bensPage).not.toHaveURL(/[?&]reply=/);
  await inHistory(bensPage, 1).getByTestId("thread-summary").click();
  await expect(scroller).toHaveAttribute("data-at-end", "true");
  await expect(replyAt(bensPage, 152)).toBeInViewport();

  // Back closes it again, and forward opens it once more: what was loaded around the linked reply went with its view,
  // and the thread opens at its end, on the newest page instead of paging there from the linked reply.
  await bensPage.goBack();
  await expect(thread(bensPage)).toHaveCount(0);
  await bensPage.goForward();
  await expect(scroller).toHaveAttribute("data-at-end", "true");
  await expect(scroller).toHaveAttribute("data-first-seq", "103");
  await expect(scroller).toHaveAttribute("data-last-seq", "152");
  await expect(replyAt(bensPage, 152)).toBeInViewport();
});

test("the permalink of a reply near the end of its thread still shows it if the thread grows before the answer", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const [root] = await postMessages(page, main, ["Zählt mit"]);
  if (root === undefined) {
    throw new Error("the root message was not stored");
  }
  const replies = await postReplies(page, main, root, numbered(40, "Antwort"));
  const linked = replies[34];
  if (linked === undefined) {
    throw new Error("the linked reply was not stored");
  }

  // Ben follows the link to reply 35 of 40. While his question for the replies is on its way, the thread grows by
  // more than a page.
  const release = await holdReads(bensPage, REPLY_LIST_PATH);
  const repliesAsked = (before: string | null) =>
    bensPage.waitForRequest((request) => {
      const url = new URL(request.url());
      return (
        request.method() === "GET" && REPLY_LIST_PATH.test(url.pathname) && url.searchParams.get("before") === before
      );
    });
  // Near the end the question is for the newest page, without a bound: a bound would stay with the slice and cut off
  // newer replies when it loads again.
  const asked = repliesAsked(null);
  await bensPage.goto(linked.permalink);
  await asked;
  await postReplies(page, main, root, numbered(60, "Später"));
  // The newest page no longer holds the linked reply: the page asks once more, by the reply's own bound.
  const askedAgain = repliesAsked("61");
  await release();
  await askedAgain;

  // The page in view is the one around the linked reply.
  await expectConversation(bensPage, main.name);
  await expect(replyAt(bensPage, 35)).toHaveAttribute("data-highlighted", "true");
  await expect(replyAt(bensPage, 35).getByTestId("message-body")).toHaveText("Antwort 35");
  await expect(replyAt(bensPage, 35)).toBeInViewport();
  const scroller = thread(bensPage).getByTestId("thread-scroller");
  await expect(scroller).toHaveAttribute("data-first-seq", "11");
  await expect(scroller).toHaveAttribute("data-last-seq", "60");
});

test("a thread that gets taller loads on once the end of what is loaded comes into view", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const [root] = await postMessages(page, main, ["Zählt mit"]);
  if (root === undefined) {
    throw new Error("the root message was not stored");
  }
  const replies = await postReplies(page, main, root, numbered(150, "Antwort"));
  const linked = replies[59];
  if (linked === undefined) {
    throw new Error("the linked reply was not stored");
  }
  await bensPage.goto(linked.permalink);
  await expectConversation(bensPage, main.name);
  const scroller = thread(bensPage).getByTestId("thread-scroller");
  await expect(replyAt(bensPage, 60)).toHaveAttribute("data-highlighted", "true");
  await expect(scroller).toHaveAttribute("data-last-seq", "85");

  // Ben reads close to the end of what is loaded, but not at it: far enough from it that a taller window does not
  // push the view against the end, which would scroll it.
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight - element.clientHeight - 330;
  });
  await expect(scroller).toHaveAttribute("data-at-bottom", "false");
  await expect(scroller).toHaveAttribute("data-last-seq", "85");
  await expect(replyAt(bensPage, 65)).toBeInViewport();
  const before = await replyY(bensPage, 65);

  // His window gets taller by 300 pixels, which scrolls nothing: the end of what is loaded comes into view, and the
  // next replies load below it.
  const size = bensPage.viewportSize();
  if (size === null) {
    throw new Error("the page has no viewport size");
  }
  await bensPage.setViewportSize({ width: size.width, height: size.height + 300 });
  await expect(scroller).toHaveAttribute("data-last-seq", "135");
  expect(Math.abs((await replyY(bensPage, 65)) - before)).toBeLessThanOrEqual(2);
});

test("whoever goes to the end of a thread while older replies are on their way stays there", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const [root] = await postMessages(page, main, ["Zählt mit"]);
  if (root === undefined) {
    throw new Error("the root message was not stored");
  }
  const replies = await postReplies(page, main, root, numbered(130, "Antwort"));
  const last = replies[129];
  if (last === undefined) {
    throw new Error("the last reply was not stored");
  }
  await bensPage.goto(last.permalink);
  await expectConversation(bensPage, main.name);
  const scroller = thread(bensPage).getByTestId("thread-scroller");
  const loadOlder = thread(bensPage).getByTestId("thread-load-older");
  await expect(replyAt(bensPage, 130)).toHaveAttribute("data-highlighted", "true");
  await expect(scroller).toHaveAttribute("data-first-seq", "81");
  await expect(scroller).toHaveAttribute("data-at-end", "true");

  // At the top Ben asks for older replies. They are on their way when he asks for the latest reply instead.
  const older = (url: URL) => url.searchParams.has("before");
  const releaseFirst = await holdReads(bensPage, REPLY_LIST_PATH, older);
  await scroller.evaluate((element) => {
    element.scrollTop = 0;
  });
  await loadOlder.click();
  await expect(loadOlder).toBeDisabled();
  await thread(bensPage).getByTestId("thread-jump-latest").click();
  await expect(scroller).toHaveAttribute("data-at-bottom", "true");
  await releaseFirst();
  // The older replies are added above. He stays at the end he asked for, not where he waited for them.
  await expect(scroller).toHaveAttribute("data-first-seq", "31");
  await expect(replyAt(bensPage, 130)).toBeInViewport();
  await expect(scroller).toHaveAttribute("data-at-bottom", "true");

  // Once more older replies are on their way. This time he scrolls to the end himself, and a reply arrives there:
  // the position he held for the older replies is not the one a reply at the end puts him back to.
  const releaseSecond = await holdReads(bensPage, REPLY_LIST_PATH, older);
  await scroller.evaluate((element) => {
    element.scrollTop = 0;
  });
  await loadOlder.click();
  await expect(loadOlder).toBeDisabled();
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(scroller).toHaveAttribute("data-at-bottom", "true");
  await postReplies(page, main, root, ["Antwort 131"]);
  await expect(replyAt(bensPage, 131)).toBeInViewport();
  await releaseSecond();
  // The older replies arrive, and he is still at the end.
  await expect(scroller).toHaveAttribute("data-first-seq", "1");
  await expect(replyAt(bensPage, 131)).toBeInViewport();
  await expect(scroller).toHaveAttribute("data-at-bottom", "true");
});

test("older replies that arrive while the person reads further down leave what they read in place", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const [root] = await postMessages(page, main, ["Zählt mit"]);
  if (root === undefined) {
    throw new Error("the root message was not stored");
  }
  const replies = await postReplies(page, main, root, numbered(130, "Antwort"));
  const last = replies[129];
  if (last === undefined) {
    throw new Error("the last reply was not stored");
  }
  await bensPage.goto(last.permalink);
  await expectConversation(bensPage, main.name);
  const scroller = thread(bensPage).getByTestId("thread-scroller");
  await expect(scroller).toHaveAttribute("data-first-seq", "81");

  // Ben asks for older replies at the top and, while they are on their way, scrolls down to reply 100.
  const release = await holdReads(bensPage, REPLY_LIST_PATH, (url) => url.searchParams.has("before"));
  await scroller.evaluate((element) => {
    element.scrollTop = 0;
  });
  await thread(bensPage).getByTestId("thread-load-older").click();
  await expect(thread(bensPage).getByTestId("thread-load-older")).toBeDisabled();
  const reading = replyAt(bensPage, 100);
  await reading.evaluate((element) => element.scrollIntoView({ block: "start" }));
  const top = async () =>
    reading.evaluate((element) => {
      const view = element.closest('[data-testid="thread-scroller"]');
      if (view === null) {
        throw new Error("the reply is not in the thread");
      }
      return Math.round(element.getBoundingClientRect().top - view.getBoundingClientRect().top);
    });
  const before = await top();
  await release();

  // The older replies are there, above. Reply 100 is where it was in the view, not moved once by the page and once
  // more by the browser.
  await expect(scroller).toHaveAttribute("data-first-seq", "31");
  await expect.poll(async () => Math.abs((await top()) - before)).toBeLessThanOrEqual(2);
  await expect(reading).toBeInViewport();
});

test("a reply sent from the middle of a long thread stays in reach if neither the way to its end nor the reply gets through", async ({
  page,
  newSession,
  guard,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const [root] = await postMessages(page, main, ["Zählt mit"]);
  if (root === undefined) {
    throw new Error("the root message was not stored");
  }
  const replies = await postReplies(page, main, root, numbered(120, "Antwort"));
  const linked = replies[29];
  if (linked === undefined) {
    throw new Error("the linked reply was not stored");
  }
  await bensPage.goto(linked.permalink);
  await expectConversation(bensPage, main.name);
  const scroller = thread(bensPage).getByTestId("thread-scroller");
  await expect(replyAt(bensPage, 30)).toHaveAttribute("data-highlighted", "true");
  await expect(scroller).toHaveAttribute("data-last-seq", "55");
  await expect(scroller).toHaveAttribute("data-at-end", "false");

  // From now on nothing of the thread's replies gets through, neither reading them nor sending one.
  guard.allowConsole(/net::ERR_FAILED/);
  let readsFail = true;
  let sendsFail = true;
  await bensPage.route(
    (url) => REPLY_LIST_PATH.test(url.pathname),
    async (route) => {
      if (route.request().method() === "POST" ? sendsFail : readsFail) {
        await route.abort("failed");
        return;
      }
      await route.fallback();
    },
  );
  await threadInput(bensPage).fill("Dazu noch etwas");
  await threadInput(bensPage).press("Enter");
  // The reply is where Ben is, failed and with its retry, not waiting unseen at an end he cannot get to.
  const outgoing = thread(bensPage).getByTestId("outgoing-message");
  await expect(outgoing).toHaveAttribute("data-status", "failed");
  await expect(outgoing.getByTestId("message-body")).toHaveText("Dazu noch etwas");
  await expectField(threadInput(bensPage)).toHaveValue("");
  await expect(scroller).toHaveAttribute("data-last-seq", "55");
  await expect(scroller).toHaveAttribute("data-at-end", "false");

  // Reading works again. At the end of what is loaded the next replies load in front of the waiting reply: the view
  // is no longer at the end of what is loaded, and the way to the latest reply stays on offer.
  readsFail = false;
  await scroller.evaluate((element) => element.scrollTo(0, element.scrollHeight));
  await expect(scroller).toHaveAttribute("data-last-seq", "105");
  await expect(scroller).toHaveAttribute("data-at-bottom", "false");
  await expect(thread(bensPage).getByTestId("thread-jump-latest")).toBeVisible();
  await expect(outgoing).toHaveAttribute("data-status", "failed");

  // "Try again" sends it from here: it no longer waits, and the thread counts one reply more. At its end the thread
  // shows it as Ben's reply.
  sendsFail = false;
  await outgoing.getByTestId("outgoing-retry").click();
  await expect(outgoing).toHaveCount(0);
  await expect(inHistory(bensPage, 1).getByTestId("thread-summary")).toHaveAttribute("data-replies", "121");
  await scroller.evaluate((element) => element.scrollTo(0, 0));
  await thread(bensPage).getByTestId("thread-jump-latest").click();
  await expect(scroller).toHaveAttribute("data-at-end", "true");
  await expect(scroller).toHaveAttribute("data-at-bottom", "true");
  await expect(replyAt(bensPage, 121).getByTestId("message-body")).toHaveText("Dazu noch etwas");
  await expect(replyAt(bensPage, 121)).toHaveAttribute("data-own", "true");
  await expect(replyAt(bensPage, 121)).toBeInViewport();
});

test("a long thread keeps a bounded part of its replies: more loads at either end without the view moving, and a reply leads to the end", async ({
  page,
  newSession,
}) => {
  test.setTimeout(240_000);
  const total = REPLIES_KEPT + 2 * REPLIES_PAGE;
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const [root] = await postMessages(page, main, ["Zählt mit"]);
  if (root === undefined) {
    throw new Error("the root message was not stored");
  }
  // Nobody shows the conversation while its thread fills.
  await openView(page, "members");
  await openView(bensPage, "members");
  await fillWith([page, bensPage], main, total - 1, root);
  // With her own reply Anna has read the thread: it opens at its end.
  await postReplies(page, main, root, ["Die vorerst letzte"]);
  await openConversation(page, main.name);

  // The test counts how often the page asks for replies: a page per load, and never the whole range again.
  const asked: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() === "GET" && REPLY_LIST_PATH.test(url.pathname)) {
      asked.push(url.search);
    }
  });
  await openThread(page, messageAt(page, 1));
  const scroller = thread(page).getByTestId("thread-scroller");
  await expect(scroller).toHaveAttribute("data-last-seq", String(total));
  await expect(scroller).toHaveAttribute("data-at-bottom", "true");
  expect(await repliesView(page)).toMatchObject({ count: REPLIES_PAGE, first: total - REPLIES_PAGE + 1, last: total });
  expect(asked).toHaveLength(1);

  // Up to 20 pages everything stays, and the thread reaches its end.
  let replies = await repliesView(page);
  while (replies.count < REPLIES_KEPT) {
    replies = await loadOlderReplies(page);
  }
  expect(replies).toMatchObject({ first: total - REPLIES_KEPT + 1, last: total });
  await expect(scroller).toHaveAttribute("data-at-end", "true");
  expect(asked).toHaveLength(20);

  // Whoever closes the thread there and opens it again finds its newest page only, without asking the server: what
  // paging loaded went with the view.
  await thread(page).getByTestId("thread-close").click();
  await expect(thread(page)).toHaveCount(0);
  await openThread(page, messageAt(page, 1));
  await expect(scroller).toHaveAttribute("data-last-seq", String(total));
  await expect(scroller).toHaveAttribute("data-at-bottom", "true");
  await expect(replyAt(page, total)).toBeInViewport();
  expect(await repliesView(page)).toMatchObject({ count: REPLIES_PAGE, first: total - REPLIES_PAGE + 1, last: total });
  expect(asked).toHaveLength(20);

  // Back to the start of the thread: 22 pages, of which 20 stay. The 21st drops the newest page: from then on the
  // thread no longer reaches its end, and nothing loads it back by itself.
  replies = await repliesView(page);
  while (replies.count < REPLIES_KEPT) {
    replies = await loadOlderReplies(page);
  }
  replies = await loadOlderReplies(page);
  expect(replies).toMatchObject({ count: REPLIES_KEPT, first: REPLIES_PAGE + 1, last: total - REPLIES_PAGE });
  await expect(scroller).toHaveAttribute("data-at-end", "false");
  replies = await loadOlderReplies(page);
  expect(replies).toMatchObject({ count: REPLIES_KEPT, first: 1, last: REPLIES_KEPT });
  await expect(thread(page).getByTestId("thread-load-older")).toHaveCount(0);
  await expect(scroller).toHaveAttribute("data-at-end", "false");
  expect(asked).toHaveLength(41);

  // A reply that arrives now does not join what is loaded, and the page does not load the range again for it.
  await postReplies(bensPage, main, root, ["Inzwischen von Ben"]);
  await expect(thread(page).getByTestId("thread-replies-count")).toHaveAttribute("data-count", String(total + 1));
  await expect(scroller).toHaveAttribute("data-last-seq", String(REPLIES_KEPT));

  // At the bottom of what is loaded, the next page comes and drops one at the top. The reply being read stays put.
  const release = await holdReads(page, REPLY_LIST_PATH);
  await scroller.hover();
  await page.mouse.wheel(0, 1_000_000);
  await expect(thread(page).getByTestId("thread-loading-newer")).toBeVisible();
  await expect(replyAt(page, REPLIES_KEPT)).toBeInViewport();
  const reading = await replyY(page, REPLIES_KEPT);
  await release();
  await expect(scroller).toHaveAttribute("data-last-seq", String(REPLIES_KEPT + REPLIES_PAGE));
  await expect(scroller).toHaveAttribute("data-first-seq", String(REPLIES_PAGE + 1));
  await expect.poll(async () => Math.abs((await replyY(page, REPLIES_KEPT)) - reading)).toBeLessThanOrEqual(2);
  expect((await repliesView(page)).count).toBe(REPLIES_KEPT);
  await expect(scroller).toHaveAttribute("data-at-bottom", "false");
  expect(asked).toHaveLength(42);
  expect(asked.at(-1)).toContain(`after=${REPLIES_KEPT}`);

  // On to the end, page by page: there the thread reaches its end again, with Ben's reply.
  for (const last of [total, total + 1]) {
    await page.mouse.wheel(0, 1_000_000);
    await expect(scroller).toHaveAttribute("data-last-seq", String(last));
  }
  await expect(scroller).toHaveAttribute("data-at-end", "true");
  expect((await repliesView(page)).count).toBeLessThanOrEqual(REPLIES_KEPT);
  expect(asked).toHaveLength(44);

  // One page of older replies drops the end once more. A reply written from there loads the end first and shows it.
  await loadOlderReplies(page);
  await expect(scroller).toHaveAttribute("data-at-end", "false");
  await threadInput(page).fill("Antwort von weiter oben");
  await threadInput(page).press("Enter");
  await expectField(threadInput(page)).toHaveValue("");
  const own = replyAt(page, total + 2);
  await expect(own).toHaveAttribute("data-own", "true");
  await expect(own.getByTestId("message-body")).toHaveText("Antwort von weiter oben");
  await expect(own).toBeInViewport();
  await expect(thread(page).getByTestId("outgoing-message")).toHaveCount(0);
  await expect(scroller).toHaveAttribute("data-at-end", "true");
  await expect(scroller).toHaveAttribute("data-at-bottom", "true");
  // What is loaded now is the end, not the range from before with a reply attached.
  expect((await repliesView(page)).count).toBeLessThanOrEqual(REPLIES_PAGE + 2);
});

test("a mention from the suggestion list goes out as an ID, is highlighted, and counts separately", async ({
  page,
  newSession,
}) => {
  const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  // Ben is in the Space, but not in the conversation.
  await openView(bensPage, "members");
  const link = conversationLink(bensPage, main.name);
  await expect(link).toHaveAttribute("data-mentions", "0");

  // Anna starts typing the name and takes it from the list with Enter: Enter does not send here.
  const input = page.getByTestId("composer-input");
  await input.pressSequentially(`@${ben.name}`);
  await expect(page.getByTestId("suggestions")).toHaveAttribute("data-kind", "member");
  await expect(suggestion(page, `member:${bensId}`)).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  await expect(page.getByTestId("suggestions")).toHaveCount(0);
  await expectField(input).toHaveValue(`@${ben.name} `);
  await expect(page.getByTestId("message")).toHaveCount(0);
  await input.pressSequentially("schau mal");
  await input.press("Enter");

  // The field showed the name, the ID is stored; the name is shown again.
  await expect(bodyAt(page, 1)).toHaveText(`@${ben.name} schau mal`);
  const annasMention = bodyAt(page, 1).getByTestId("mention");
  await expect(annasMention).toHaveAttribute("data-member-id", bensId);
  await expect(annasMention).toHaveAttribute("data-own", "false");
  expect((await storedMessages(page, main)).map((message) => message.body)).toEqual([`<@${bensId}> schau mal`]);

  // For Ben the mention counts separately: on the channel and on the Space.
  await expect(link).toHaveAttribute("data-mentions", "1");
  await expect(link.getByTestId("mention-count")).toHaveText("@1");
  await expect(railItem(bensPage, space.slug)).toHaveAttribute("data-mentions", "1");

  // He opens the channel: his mention is highlighted, the counter drops.
  await openConversation(bensPage, main.name);
  await expect(bodyAt(bensPage, 1).getByTestId("mention")).toHaveAttribute("data-own", "true");
  await expect(link).toHaveAttribute("data-mentions", "0");
  await expect(railItem(bensPage, space.slug)).toHaveAttribute("data-mentions", "0");

  // When editing, the field shows the name again, and the mention stays a mention.
  await openMessageMenu(page, messageAt(page, 1));
  await page.getByTestId("message-edit").click();
  const editor = page.getByTestId("message-editor-input");
  await expectField(editor).toHaveValue(`@${ben.name} schau mal`);
  await editor.fill(`@${ben.name} schau mal bitte`);
  await page.getByTestId("message-editor-save").click();
  await expect(bodyAt(bensPage, 1)).toHaveText(`@${ben.name} schau mal bitte`);
  await expect(bodyAt(bensPage, 1).getByTestId("mention")).toHaveAttribute("data-own", "true");
  expect((await storedMessages(page, main)).map((message) => message.body)).toEqual([`<@${bensId}> schau mal bitte`]);

  // A name from the list keeps its ID while the text around it changes. Whoever deletes it and types it again by hand
  // mentions nobody: names are not unique. Escape closes the list that opens on the way; Enter then sends.
  await input.pressSequentially(`@${ben.name}`);
  await expect(suggestion(page, `member:${bensId}`)).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  await expectField(input).toHaveValue(`@${ben.name} `);
  await input.press("Home");
  await input.pressSequentially("Frage an ");
  await input.press("End");
  await input.pressSequentially("und ");
  await input.pressSequentially(`@${ben.name}`);
  await expect(page.getByTestId("suggestions")).toHaveAttribute("data-kind", "member");
  await input.press("Escape");
  await expect(page.getByTestId("suggestions")).toHaveCount(0);
  await input.press("Enter");
  await expect(bodyAt(page, 2).getByTestId("mention")).toHaveAttribute("data-member-id", bensId);
  expect((await storedMessages(page, main)).map((message) => message.body)).toEqual([
    `<@${bensId}> schau mal bitte`,
    `Frage an <@${bensId}> und @${ben.name}`,
  ]);
});

test("a mention added while editing comes from the suggestion list and reaches the other at once", async ({
  page,
  newSession,
}) => {
  const { anna, ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  // Ben allows notifications and is not looking; he is elsewhere in the Space, so the message stays unread.
  await fakeBrowser(bensPage, { access: "granted", focused: false });
  await bensPage.reload();
  await expectConversation(bensPage, main.name);
  // The service worker shows the notifications (3.14); it records them here, and nobody sits in front of Ben's window.
  const worker = await workerOf(bensPage);
  await recordIn(worker);
  await setLooking(worker, false);
  await openView(bensPage, "members");
  const link = conversationLink(bensPage, main.name);
  await sendMessage(page, "Kurze Frage");
  await expect(link).toHaveAttribute("data-unread", "1");
  await expect(link).toHaveAttribute("data-mentions", "0");

  // The edit field offers members like the composer: Enter takes the name from the list and does not save.
  await openMessageMenu(page, messageAt(page, 1));
  await page.getByTestId("message-edit").click();
  const editor = page.getByTestId("message-editor-input");
  await editor.press("End");
  await editor.pressSequentially(` an @${ben.name}`);
  await expect(page.getByTestId("suggestions")).toHaveAttribute("data-kind", "member");
  await expectActiveSuggestion(editor, suggestion(page, `member:${bensId}`));
  await editor.press("Enter");
  await expect(page.getByTestId("suggestions")).toHaveCount(0);
  await expectField(editor).toHaveValue(`Kurze Frage an @${ben.name} `);
  // An edit is never a command: a / at the start opens nothing. Escape closes the list, not the edit.
  await editor.press("Home");
  await editor.press("/");
  await expect(page.getByTestId("suggestions")).toHaveCount(0);
  await editor.press("Backspace");
  await editor.press("End");
  await editor.pressSequentially("@");
  await expect(page.getByTestId("suggestions")).toHaveAttribute("data-kind", "member");
  await editor.press("Escape");
  await expect(page.getByTestId("suggestions")).toHaveCount(0);
  await expect(editor).toBeVisible();
  await editor.press("Backspace");
  await editor.press("Enter");
  await expect(page.getByTestId("message-editor")).toHaveCount(0);
  await expect(bodyAt(page, 1).getByTestId("mention")).toHaveAttribute("data-member-id", bensId);
  expect((await storedMessages(page, main)).map((message) => message.body)).toEqual([`Kurze Frage an <@${bensId}>`]);

  // Ben's counter and his notification follow without a reload.
  await expect(link).toHaveAttribute("data-mentions", "1");
  await expect(railItem(bensPage, space.slug)).toHaveAttribute("data-mentions", "1");
  await expect.poll(() => shownIn(worker)).toHaveLength(1);
  const [shown] = await shownIn(worker);
  expect(shown?.title).toBe(`${anna.name} in #${main.name} (${space.name})`);
  expect(shown?.body).toBe(`Kurze Frage an @${ben.name}`);

  // Opened again, the caret stands behind his name: a name already chosen opens no list, and Enter saves.
  await openMessageMenu(page, messageAt(page, 1));
  await page.getByTestId("message-edit").click();
  await expectField(editor).toHaveValue(`Kurze Frage an @${ben.name}`);
  await editor.press("Enter");
  await expect(page.getByTestId("message-editor")).toHaveCount(0);
  await expect(page.getByTestId("suggestions")).toHaveCount(0);

  // Taking the name out again takes it off his counter.
  await openMessageMenu(page, messageAt(page, 1));
  await page.getByTestId("message-edit").click();
  await editor.fill("Kurze Frage");
  await editor.press("Enter");
  await expect(bodyAt(page, 1)).toHaveText("Kurze Frage");
  await expect(link).toHaveAttribute("data-mentions", "0");
  await expect(railItem(bensPage, space.slug)).toHaveAttribute("data-mentions", "0");
});

test("typing a name quickly asks the server once, not once per letter", async ({ page, newSession }) => {
  const { ben, space, bensPage } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const searched: string[] = [];
  const noteSearch = (request: Request) => {
    const url = new URL(request.url());
    const query = url.searchParams.get("query");
    if (request.method() === "GET" && MEMBERS_PATH.test(url.pathname) && query !== null) {
      searched.push(query);
    }
  };
  page.on("request", noteSearch);

  // In the composer: `@` and the name in one go are one search, for the whole name.
  const input = page.getByTestId("composer-input");
  await input.pressSequentially(`@${ben.name}`);
  await expect(suggestion(page, `member:${bensId}`)).toHaveAttribute("aria-selected", "true");
  expect(searched).toEqual([ben.name]);
  await input.press("Escape");
  await input.fill("");

  // In a picker the same: the selection of people for a direct message.
  searched.length = 0;
  await page.getByTestId("new-direct").click();
  const picker = page.getByTestId("member-picker");
  await expect(picker).toHaveAttribute("data-settled", "true");
  await page.getByTestId("member-search").pressSequentially(ben.name);
  await expect(picker).toHaveAttribute("data-settled", "true");
  await expect(page.getByTestId("member-option")).toHaveCount(1);
  await expect(memberOption(page, ben)).toBeVisible();
  expect(searched).toEqual([ben.name]);
  page.off("request", noteSearch);
});

test("a channel reference comes from the suggestion list, goes out as an ID, and leads there", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const target = await createChannel(page, space, `ziel-${unique()}`);
  const secret = await createChannel(page, space, `geheim-${unique()}`, { private: true });
  await expect(conversationLink(page, target.name)).toBeVisible();
  await expect(conversationLink(page, secret.name)).toBeVisible();
  const input = page.getByTestId("composer-input");

  // A `#` opens the list of channels; Enter inserts the selected one and does not send.
  await input.pressSequentially(`Steht in #${target.name}`);
  await expect(page.getByTestId("suggestions")).toHaveAttribute("data-kind", "channel");
  await expect(suggestion(page, `channel:${target.id}`)).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  await expect(page.getByTestId("suggestions")).toHaveCount(0);
  await expectField(input).toHaveValue(`Steht in #${target.name} `);
  await input.press("Enter");
  await expect(bodyAt(page, 1)).toHaveText(`Steht in #${target.name}`);
  expect((await storedMessages(page, main)).map((message) => message.body)).toEqual([`Steht in <#${target.id}>`]);

  // Ben does not belong to the channel: his browser fetches the name of a public one separately, and the reference
  // leads there.
  const reference = bodyAt(bensPage, 1).getByTestId("mention");
  await expect(reference).toHaveAttribute("data-mention", "conversation");
  await expect(reference).toHaveAttribute("data-known", "true");
  await expect(reference).toHaveText(`#${target.name}`);

  // A private channel stays hidden from whoever does not belong to it: the reference says so, with a lock, and does not
  // show the name. The server answers as for a channel that does not exist.
  await input.pressSequentially(`und in #${secret.name}`);
  await expect(suggestion(page, `channel:${secret.id}`)).toHaveAttribute("aria-selected", "true");
  await input.press("Tab");
  await expectField(input).toHaveValue(`und in #${secret.name} `);
  await input.press("Enter");
  await expect(bodyAt(page, 2).getByTestId("mention")).toHaveText(`#${secret.name}`);
  const hidden = bodyAt(bensPage, 2).getByTestId("mention");
  await expect(hidden).toHaveAttribute("data-hidden", "true");
  await expect(hidden).toHaveAttribute("data-known", "false");
  await expect(hidden).not.toContainText(secret.name);

  // A message that refers to several channels Ben does not know asks for all of them in one call.
  const lookups: string[][] = [];
  const noteLookup = (request: Request) => {
    const url = new URL(request.url());
    if (request.method() === "GET" && CHANNELS_PATH.test(url.pathname) && url.searchParams.has("id")) {
      lookups.push(url.searchParams.getAll("id"));
    }
  };
  bensPage.on("request", noteLookup);
  await input.pressSequentially(`beide: #${target.name}`);
  await expect(suggestion(page, `channel:${target.id}`)).toHaveAttribute("aria-selected", "true");
  await input.press("Tab");
  await input.pressSequentially(`und #${secret.name}`);
  await expect(suggestion(page, `channel:${secret.id}`)).toHaveAttribute("aria-selected", "true");
  await input.press("Tab");
  await input.press("Enter");
  const both = bodyAt(bensPage, 3).getByTestId("mention");
  await expect(both).toHaveCount(2);
  await expect(both.first()).toHaveText(`#${target.name}`);
  await expect(both.last()).toHaveAttribute("data-hidden", "true");
  bensPage.off("request", noteLookup);
  expect(lookups).toEqual([[target.id, secret.id].sort()]);

  // Once a referenced channel becomes private, the reference says so at once. Only the lookup that asked for it loads
  // again; those of the other messages know nothing that changed.
  const third = await createChannel(page, space, `drittes-${unique()}`);
  await postMessages(page, main, [`Neu: <#${third.id}>`]);
  const turned = bodyAt(bensPage, 4).getByTestId("mention");
  await expect(turned).toHaveText(`#${third.name}`);
  lookups.length = 0;
  bensPage.on("request", noteLookup);
  await changeChannel(page, third, { private: true });
  await expect(turned).toHaveAttribute("data-hidden", "true");
  // A reference that Markdown decodes first is not looked up: it shows from Ben's own list or stays unknown.
  await postMessages(page, main, [`Siehe &lt;#${main.id}&gt; und &lt;#${target.id}&gt;`]);
  const decoded = bodyAt(bensPage, 5).getByTestId("mention");
  await expect(decoded).toHaveCount(2);
  await expect(decoded.first()).toHaveText(`#${main.name}`);
  await expect(decoded.last()).toHaveAttribute("data-known", "false");
  await expect(decoded.last()).not.toHaveAttribute("data-hidden", "true");
  bensPage.off("request", noteLookup);
  expect(lookups).toEqual([[third.id]]);

  await reference.click();
  await expect(bensPage.getByTestId("conversation-name")).toHaveText(target.name);
  await expect(bensPage.getByTestId("join-channel")).toBeVisible();
});

test("`@channel` reaches everyone as long as the Space allows it for members", async ({ page, newSession }) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const composer = bensPage.getByTestId("composer");
  const input = bensPage.getByTestId("composer-input");
  await expect(composer).toHaveAttribute("data-broadcast", "true");

  // Ben may: the suggestion list offers it, and for Anna it is a mention.
  await input.pressSequentially("@chan");
  await suggestion(bensPage, "broadcast:channel").click();
  await expectField(input).toHaveValue("@channel ");
  await input.pressSequentially("Kuchen ist da");
  await input.press("Enter");
  await expect(bodyAt(page, 1)).toHaveText("@channel Kuchen ist da");
  await expect(bodyAt(page, 1).getByTestId("mention")).toHaveAttribute("data-mention", "channel");
  await expect(bodyAt(page, 1).getByTestId("mention")).toHaveAttribute("data-own", "true");

  // Typed out to its end, it opens no list: Enter sends instead of choosing it anew.
  await input.pressSequentially("Und @channel");
  await expect(bensPage.getByTestId("suggestion")).toHaveCount(0);
  await input.press("Enter");
  await expect(bodyAt(page, 2)).toHaveText("Und @channel");
  await expect(bodyAt(page, 2).getByTestId("mention")).toHaveAttribute("data-mention", "channel");

  // Anna takes the right away from members; for Ben this applies without a reload.
  await takeFromRole(page, "member", "channels.mention_all");
  await expect(composer).toHaveAttribute("data-broadcast", "false");

  // The list no longer offers it to him, and typed out it stays text.
  await input.pressSequentially("@");
  await expect(bensPage.locator('[data-testid="suggestion"][data-kind="member"]').first()).toBeVisible();
  await expect(bensPage.locator('[data-testid="suggestion"][data-kind="broadcast"]')).toHaveCount(0);
  await input.pressSequentially("channel nochmal");
  await input.press("Enter");
  await expect(bodyAt(bensPage, 3)).toHaveText("@channel nochmal");
  await expect(bodyAt(bensPage, 3).getByTestId("mention")).toHaveCount(0);
  expect((await storedMessages(bensPage, main)).map((message) => message.body)).toEqual([
    "<@channel> Kuchen ist da",
    "Und <@channel>",
    "@channel nochmal",
  ]);
});

test("slash commands: the list inserts, the server runs, and some replies only the asker sees", async ({
  page,
  newSession,
  guard,
}) => {
  const { ben, space, bensPage } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const input = page.getByTestId("composer-input");

  // A `/` at the start opens the list of commands. The field names to assistive technology the entry that is selected
  // now, not the one before: after opening, after an arrow key, and when other entries match what was typed.
  await input.pressSequentially("/");
  await expect(page.getByTestId("suggestions")).toHaveAttribute("data-kind", "command");
  const entries = page.getByTestId("suggestion");
  await expectActiveSuggestion(input, entries.first());
  await input.press("ArrowDown");
  await expectActiveSuggestion(input, entries.nth(1));
  await input.pressSequentially("sh");
  await expectActiveSuggestion(input, suggestion(page, "command:shrug"));
  // Tab inserts the selected one.
  await input.press("Tab");
  await expectField(input).toHaveValue("/shrug ");
  await input.pressSequentially("passt schon");
  await input.press("Enter");
  await expect(bodyAt(bensPage, 1)).toContainText("passt schon");
  await expect(bodyAt(bensPage, 1)).toContainText("ツ");
  await expectField(input).toHaveValue("");

  // `/me` is a message of its own kind.
  await input.fill("/me winkt");
  await input.press("Enter");
  await expect(messageAt(bensPage, 2)).toHaveAttribute("data-kind", "action");
  await expect(messageAt(bensPage, 2).getByTestId("message-action")).toContainText("winkt");

  // `/help` is already typed out in full: Enter runs it instead of inserting it again. Only Anna sees the reply.
  await input.pressSequentially("/help");
  await expect(suggestion(page, "command:help")).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  const reply = page.getByTestId("command-reply");
  await expect(reply).toContainText("/shrug");
  await expectField(input).toHaveValue("");
  // A long reply scrolls with the keyboard too: its area takes focus.
  await reply.getByTestId("command-reply-body").focus();
  await expect(reply.getByTestId("command-reply-body")).toBeFocused();
  await reply.getByTestId("command-reply-dismiss").click();
  await expect(reply).toHaveCount(0);
  // In upper case it is the same command: it also runs with one Enter.
  await input.pressSequentially("/HELP");
  await expect(suggestion(page, "command:help")).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  await expect(reply).toContainText("/shrug");
  await expectField(input).toHaveValue("");
  await reply.getByTestId("command-reply-dismiss").click();
  await expect(reply).toHaveCount(0);

  // The server rejects a command that does not exist: the text stays in the field, nothing is sent.
  guard.allowStatus(400, COMMAND_PATH);
  await input.fill("/gibtsnicht jetzt");
  await input.press("Enter");
  await expect(page.getByTestId("composer-command-error")).toBeVisible();
  await expectField(input).toHaveValue("/gibtsnicht jetzt");

  // `//` starts a text that begins with `/`.
  await input.fill("//gibtsnicht ist kein Command");
  await input.press("Enter");
  await expect(bodyAt(bensPage, 3)).toHaveText("/gibtsnicht ist kein Command");
  await expect(page.getByTestId("composer-command-error")).toHaveCount(0);
  // What only Anna saw does not appear for Ben.
  await expect(bensPage.getByTestId("message")).toHaveCount(3);

  // Commands change what menus otherwise change: the channel topic and one's own status.
  await input.fill("/topic Kuchenplanung");
  await input.press("Enter");
  await expect(bensPage.getByTestId("conversation-topic")).toHaveText("Kuchenplanung");
  await expectField(input).toHaveValue("");
  // The topic knows no mentions: a name from the suggestion list stays a name there, not an ID.
  await input.pressSequentially(`/topic Frag @${ben.name}`);
  await expect(suggestion(page, `member:${bensId}`)).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  await expectField(input).toHaveValue(`/topic Frag @${ben.name} `);
  await input.press("Enter");
  await expect(bensPage.getByTestId("conversation-topic")).toHaveText(`Frag @${ben.name}`);
  await expectField(input).toHaveValue("");
  await input.fill("/away");
  await input.press("Enter");
  await expect(page.getByTestId("own-status")).toHaveAttribute("data-away", "true");
  await input.fill("/active");
  await input.press("Enter");
  await expect(page.getByTestId("own-status")).toHaveAttribute("data-away", "false");

  // It is a command even after a blank line: the server trims it. The list of commands loads in that case too, and the
  // name in the topic stays a name instead of going out as an ID.
  await page.reload();
  await expect(input).toBeEditable();
  const lists = await holdResponses(page, COMMAND_LIST_PATH);
  const send = page.getByTestId("composer-send");
  await input.press("Shift+Enter");
  await input.pressSequentially(`/topic Danke @${ben.name}`);
  await expect(suggestion(page, `member:${bensId}`)).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  await expectField(input).toHaveValue(`\n/topic Danke @${ben.name} `);
  // Sent before the list has arrived: the command waits for it and counts as in flight until then. Otherwise whoever
  // types faster than it loads would set a topic with an ID in it.
  await expect.poll(() => lists.waiting()).toBeGreaterThan(0);
  await expect(send).toBeEnabled();
  await input.press("Enter");
  await expect(send).toBeDisabled();
  await expect(input).not.toBeEditable();
  await expectField(input).toHaveValue(`\n/topic Danke @${ben.name} `);
  await lists.release();
  await expect(bensPage.getByTestId("conversation-topic")).toHaveText(`Danke @${ben.name}`);
  await expectField(input).toHaveValue("");
  await expect(input).toBeEditable();
});

test("a command waits for the list of commands, even offline, but not for one that never arrives", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  const input = page.getByTestId("composer-input");

  // Fetching the list fails, but only after sending: until then the command is queued, and with the first failure it
  // goes out. The server then decides what its arguments mean.
  guard.allowStatus(500, COMMAND_LIST_PATH);
  let asked = 0;
  let fail = () => {};
  const failed = new Promise<void>((resolve) => {
    fail = resolve;
  });
  let finish = () => {};
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  // Only the first fetch fails right away; its retries stay pending until the command is out.
  const failing = async (route: Route) => {
    asked += 1;
    await (asked === 1 ? failed : finished);
    await route.fulfill(apiError(500, "internal"));
  };
  const isList = (url: URL) => COMMAND_LIST_PATH.test(url.pathname);
  await page.route(isList, failing);
  await input.fill("/shrug egal");
  await input.press("Enter");
  await expect(input).not.toBeEditable();
  await expect.poll(() => asked).toBe(1);
  await expect(page.getByTestId("message")).toHaveCount(0);
  // The emoji picker can no longer change what is queued either.
  await expect(page.getByTestId("composer-emoji")).toBeDisabled();
  fail();
  await expect(bodyAt(page, 1)).toContainText("egal");
  await expect(bodyAt(page, 1)).toContainText("ツ");
  await expectField(input).toHaveValue("");
  await expect(page.getByTestId("composer-emoji")).toBeEnabled();
  finish();
  // An answer that is still being given fails if its route goes before it is out.
  await page.unrouteAll({ behavior: "wait" });

  // When the browser reports that the network is gone, the fetch pauses. The command waits then too, instead of going
  // out with an ID in the topic.
  await page.reload();
  await expect(input).toBeEditable();
  let listed = 0;
  page.on("request", (request) => {
    listed += isList(new URL(request.url())) ? 1 : 0;
  });
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await input.fill("/topic @here ist der Stand");
  await input.press("Enter");
  await expect(input).not.toBeEditable();
  await expect(page.getByTestId("composer-emoji")).toBeDisabled();
  expect(listed).toBe(0);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  // Two changes go out now, one after the other: the draft of the command, then the command. Each ends only once the
  // database has it on its disk, which on a busy machine can take seconds, and the page gives each of them 15.
  await expect(page.getByTestId("conversation-topic")).toHaveText("@here ist der Stand", { timeout: 30_000 });
  await expectField(input).toHaveValue("");
});

test("a command whose response is lost does not create a second message on the second attempt", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  const input = page.getByTestId("composer-input");
  const error = page.getByTestId("composer-command-error");

  // The server runs it, but the response does not reach the page.
  guard.allowConsole(/net::ERR_FAILED/);
  const sent: string[] = [];
  let lose = 1;
  await page.route(
    (url) => COMMAND_PATH.test(url.pathname),
    async (route) => {
      const body: unknown = route.request().postDataJSON();
      sent.push(String((body as { clientId?: unknown }).clientId));
      if (lose === 0) {
        await route.fallback();
        return;
      }
      lose -= 1;
      await route.fetch();
      await route.abort("failed");
    },
  );
  await input.fill("/me winkt");
  await input.press("Enter");
  await expect(error).toBeVisible();
  await expectField(input).toHaveValue("/me winkt");
  expect(await storedMessages(page, main)).toHaveLength(1);

  // The same text again carries the same ID: the server responds with the message it already has.
  await input.press("Enter");
  await expectField(input).toHaveValue("");
  await expect(messageAt(page, 1)).toHaveAttribute("data-kind", "action");
  await expect(page.getByTestId("message")).toHaveCount(1);
  expect(sent).toHaveLength(2);
  expect(sent[1]).toBe(sent[0]);
  expect(await storedMessages(page, main)).toHaveLength(1);

  // Whoever clears the field after a failure and writes the same text again means a new command: it goes out under a
  // new ID and is not swallowed as the old one.
  lose = 1;
  await input.fill("/me winkt");
  await input.press("Enter");
  await expect(error).toBeVisible();
  await expect(messageAt(page, 2)).toHaveAttribute("data-kind", "action");
  await input.fill("");
  await input.fill("/me winkt");
  await input.press("Enter");
  await expectField(input).toHaveValue("");
  await expect(messageAt(page, 3)).toHaveAttribute("data-kind", "action");
  expect(sent).toHaveLength(4);
  expect(sent[2]).not.toBe(sent[0]);
  expect(sent[3]).not.toBe(sent[2]);
  expect(await storedMessages(page, main)).toHaveLength(3);
});

test("whoever types is shown to the other below the history until they send or clear the field", async ({
  page,
  newSession,
}) => {
  const { anna, bensPage } = await spaceWithTwo(page, newSession);
  const notice = bensPage.getByTestId("typing-notice");
  const input = page.getByTestId("composer-input");
  await expect(notice).toHaveAttribute("data-typing", "false");

  await input.pressSequentially("Ich schreibe");
  await expect(notice).toHaveAttribute("data-typing", "true");
  await expect(notice).toContainText(anna.name);
  // The dots only decorate: the text says it.
  await expect(notice.getByTestId("typing-dots")).toHaveAttribute("aria-hidden", "true");
  // Whoever types does not see this about themselves.
  await expect(page.getByTestId("typing-notice")).toHaveAttribute("data-typing", "false");

  // A cleared field withdraws the indicator without waiting for its timeout.
  await input.fill("");
  await expect(notice).toHaveAttribute("data-typing", "false");

  // Sending the message ends it as well.
  await input.pressSequentially("Fertig");
  await expect(notice).toHaveAttribute("data-typing", "true");
  await input.press("Enter");
  await expect(bodyAt(bensPage, 1)).toHaveText("Fertig");
  await expect(notice).toHaveAttribute("data-typing", "false");
});

test("presence shows on members and direct messages and follows what the person sets", async ({ page, newSession }) => {
  const { ben, space, bensPage } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);

  // The member list shows Ben as online.
  await openView(page, "members");
  const listed = presence(memberRow(page, ben), bensId);
  await expect(listed).toHaveAttribute("data-status", "online");

  // Ben sets himself to "away" and back: Anna sees both without reloading.
  await toggleAway(bensPage);
  await expect(bensPage.getByTestId("own-status")).toHaveAttribute("data-away", "true");
  await expect(bensPage.getByTestId("own-status")).toContainText("Abwesend");
  await expect(listed).toHaveAttribute("data-status", "away");
  await toggleAway(bensPage);
  await expect(bensPage.getByTestId("own-status")).toHaveAttribute("data-away", "false");
  await expect(bensPage.getByTestId("own-status")).toContainText("Anwesend");
  await expect(listed).toHaveAttribute("data-status", "online");

  // The direct message with him shows it in the sidebar and in the header.
  await openDirect(page, space, [bensId]);
  const link = conversationLink(page, ben.name);
  await expect(presence(link, bensId)).toHaveAttribute("data-status", "online");
  await openConversation(page, ben.name);
  const header = page.getByTestId("conversation-header");
  await expect(presence(header, bensId)).toHaveAttribute("data-status", "online");

  // When Ben closes his window, he counts as offline after a short delay.
  await bensPage.close();
  await expect(presence(link, bensId)).toHaveAttribute("data-status", "offline", { timeout: 20_000 });
  await expect(presence(header, bensId)).toHaveAttribute("data-status", "offline");
});

test("column widths can be dragged and are remembered on the device", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  const sidebar = page.getByTestId("space-sidebar");
  const sidebarBefore = await widthOf(sidebar);

  await drag(page, page.getByTestId("sidebar-resize"), 80);
  await expect.poll(() => widthOf(sidebar)).toBeGreaterThan(sidebarBefore + 60);
  const sidebarAfter = await widthOf(sidebar);

  await sendMessage(page, "Frage");
  await openThread(page, messageAt(page, 1));
  const threadBefore = await widthOf(thread(page));
  await drag(page, page.getByTestId("thread-resize"), -100);
  await expect.poll(() => widthOf(thread(page))).toBeGreaterThan(threadBefore + 80);
  const threadAfter = await widthOf(thread(page));

  // After a reload both columns are as they were dragged.
  await page.reload();
  await expectConversation(page, main.name);
  await expect(thread(page).getByTestId("thread-scroller")).toBeVisible();
  await expect.poll(async () => Math.abs((await widthOf(sidebar)) - sidebarAfter)).toBeLessThan(2);
  await expect.poll(async () => Math.abs((await widthOf(thread(page))) - threadAfter)).toBeLessThan(2);

  // In a much wider window the sidebar keeps its pixels, also after a reload; the thread keeps its share of the area.
  const viewport = page.viewportSize();
  if (viewport === null) {
    throw new Error("The test needs a fixed window size");
  }
  const area = async () => (await widthOf(page.getByTestId("space-columns"))) - (await widthOf(sidebar));
  const share = threadAfter / (await area());
  await page.setViewportSize({ width: viewport.width + 600, height: viewport.height });
  await page.reload();
  await expectConversation(page, main.name);
  await expect(thread(page).getByTestId("thread-scroller")).toBeVisible();
  await expect.poll(async () => Math.abs((await widthOf(sidebar)) - sidebarAfter)).toBeLessThan(2);
  await expect.poll(async () => Math.abs((await widthOf(thread(page))) / (await area()) - share)).toBeLessThan(0.02);

  // With the keyboard as well: End widens the sidebar to its limit, and that is what stays after a reload.
  const column = page.getByTestId("sidebar-column");
  await page.getByTestId("sidebar-resize").focus();
  await page.keyboard.press("End");
  await expect.poll(async () => Math.abs((await widthOf(column)) - 416)).toBeLessThan(2);
  await page.reload();
  await expectConversation(page, main.name);
  await expect.poll(async () => Math.abs((await widthOf(column)) - 416)).toBeLessThan(2);
});

test("a shortcut of two keys one after the other fires outside text fields, not while typing", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  const dialog = page.getByTestId("shortcuts-dialog");
  const row = shortcut(page, "threads.open");
  const problem = row.getByTestId("shortcut-problem");
  const input = page.getByTestId("composer-input");

  // Opened from the composer, the dialog gives focus back to it when it closes.
  await input.focus();
  await page.keyboard.press("ControlOrMeta+/");
  await expect(dialog).toBeVisible();
  await row.getByTestId("shortcut-change").click();
  await expect(row.getByTestId("shortcut-recording")).toBeVisible();
  // A sequence that starts with the quick switcher's combination would open the switcher at its first step.
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.press("t");
  await expect(problem).toContainText("Schon belegt");
  await expect(row).toHaveAttribute("data-recording", "true");
  // An arrow operates the page: no step of a sequence. After a rejection the recording starts again from its first key.
  await page.keyboard.press("g");
  await page.keyboard.press("ArrowDown");
  await expect(problem).toContainText("Pfeile");
  await expect(row).toHaveAttribute("data-recording", "true");
  await expect(row).toHaveAttribute("data-custom", "false");

  // The second key within a second.
  await page.keyboard.press("g");
  await page.keyboard.press("t");
  await expect(row).toHaveAttribute("data-custom", "true");
  await expect(row).toHaveAttribute("data-recording", "false");
  await expect(row.getByTestId("shortcut-keys")).toHaveText("G dann T");
  await expect(problem).toHaveCount(0);
  // It starts without Ctrl or Command: the dialog says that it works only outside text fields.
  await expect(row.getByTestId("shortcut-outside-text")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // In the composer the keys write.
  await expect(input).toBeFocused();
  await page.keyboard.press("g");
  await page.keyboard.press("t");
  await expectField(input).toHaveValue("gt");
  await expectConversation(page, main.name);
  await expect(page.getByTestId("threads")).toHaveCount(0);

  // Outside a text field they open the threads.
  await input.blur();
  await page.keyboard.press("g");
  await page.keyboard.press("t");
  await expect(page.getByTestId("threads")).toBeVisible();
});

test("keyboard shortcuts set once apply on every device of the account that uses them", async ({
  page,
  newSession,
  guard,
}) => {
  const person = newPerson();
  await signUp(page, person);
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  const dialog = page.getByTestId("shortcuts-dialog");
  const sync = page.getByTestId("shortcuts-sync");
  const syncError = page.getByTestId("shortcuts-sync-error");
  const row = shortcut(page, "threads.open");

  // A pod of the previous release does not know the route (specification section 9): turning on fails, the dialog
  // says so and the switch stays off. The error goes with the dialog.
  const settingUrl = (url: URL) => SHORTCUTS_SETTING_PATH.test(url.pathname);
  const unknown = (route: Route) => route.fulfill(apiError(404, "not_found"));
  guard.allowStatus(404, SHORTCUTS_SETTING_PATH);
  await page.route(settingUrl, unknown);
  await page.keyboard.press("ControlOrMeta+/");
  await expect(sync).toHaveAttribute("aria-checked", "false");
  await sync.click();
  await expect(syncError).toHaveAttribute("data-code", "not_found");
  await expect(sync).toHaveAttribute("aria-checked", "false");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.keyboard.press("ControlOrMeta+/");
  await expect(dialog).toBeVisible();
  await expect(syncError).toHaveCount(0);

  // While a row records, the switch stays as it is: the recording would catch the keys of a confirmation.
  await row.getByTestId("shortcut-change").click();
  await expect(row.getByTestId("shortcut-recording")).toBeVisible();
  await expect(sync).toBeDisabled();
  await expect(page.getByTestId("shortcuts-sync-lock")).toHaveAttribute("data-lock", "recording");
  await page.keyboard.press("Escape");
  await expect(row).toHaveAttribute("data-recording", "false");
  await expect(sync).toBeEnabled();

  // Once the route answers, "Try again" turns it on. The button disappears, and focus goes to the switch.
  await sync.click();
  await expect(syncError).toHaveAttribute("data-code", "not_found");
  await page.unroute(settingUrl, unknown);
  await page.getByTestId("shortcuts-sync-retry").focus();
  await page.keyboard.press("Enter");

  // Turned on while the account keeps nothing yet: it takes the device's bindings. A change goes to the account.
  await expect(sync).toHaveAttribute("aria-checked", "true");
  await expect(syncError).toHaveCount(0);
  await expect(sync).toBeFocused();
  await expect(row.getByTestId("shortcut-change")).toBeEnabled();
  const saved = page.waitForResponse(
    (response) => response.request().method() === "PUT" && SHORTCUTS_SETTING_PATH.test(new URL(response.url()).pathname),
  );
  await row.getByTestId("shortcut-change").click();
  await page.keyboard.press("g");
  await page.keyboard.press("t");
  expect((await saved).ok()).toBe(true);
  await expect(row).toHaveAttribute("data-custom", "true");

  // The switch belongs to the device: another tab of the browser has it on as well and follows a change made here.
  const tab = await page.context().newPage();
  await tab.goto(page.url());
  await expectInSpace(tab, space);
  await tab.keyboard.press("ControlOrMeta+/");
  const tabSync = tab.getByTestId("shortcuts-sync");
  await expect(tabSync).toHaveAttribute("aria-checked", "true");
  const pinsHere = shortcut(page, "pins.toggle");
  const pinsThere = shortcut(tab, "pins.toggle");
  await pinsHere.getByTestId("shortcut-change").click();
  await expect(pinsHere.getByTestId("shortcut-recording")).toBeVisible();
  await page.keyboard.press("g");
  await page.keyboard.press("p");
  await expect(pinsHere.getByTestId("shortcut-keys")).toHaveText("G dann P");
  await expect(pinsThere.getByTestId("shortcut-keys")).toHaveText("G dann P");
  // Turned off there, it is off here too, and this tab keeps the bindings it took from the account.
  await tabSync.click();
  await expect(tabSync).toHaveAttribute("aria-checked", "false");
  await expect(sync).toHaveAttribute("aria-checked", "false");
  await expect(row.getByTestId("shortcut-keys")).toHaveText("G dann T");
  await expect(pinsHere.getByTestId("shortcut-keys")).toHaveText("G dann P");

  // A second computer: without the switch it keeps its own bindings.
  guard.allowSignedOut();
  const elsewhere = await newSession();
  await elsewhere.goto("/");
  await expectSignInPage(elsewhere);
  await signIn(elsewhere, person);
  await expectShell(elsewhere, person);
  await railItem(elsewhere, space.slug).click();
  await expectInSpace(elsewhere, space);
  await openConversation(elsewhere, main.name);
  const composer = elsewhere.getByTestId("composer-input");
  await composer.focus();
  await elsewhere.keyboard.press("ControlOrMeta+/");
  const there = shortcut(elsewhere, "threads.open");
  await expect(there).toHaveAttribute("data-custom", "false");
  const own = shortcut(elsewhere, "search.open");
  await own.getByTestId("shortcut-change").click();
  await expect(own.getByTestId("shortcut-recording")).toBeVisible();
  await elsewhere.keyboard.press("ControlOrMeta+j");
  await expect(own).toHaveAttribute("data-custom", "true");

  // Turned on there, the account's bindings replace the device's own once the person confirms it.
  await elsewhere.getByTestId("shortcuts-sync").click();
  await confirmAlert(elsewhere);
  await expect(elsewhere.getByTestId("shortcuts-sync")).toHaveAttribute("aria-checked", "true");
  await expect(there.getByTestId("shortcut-keys")).toHaveText("G dann T");
  await expect(own).toHaveAttribute("data-custom", "false");

  // A change there reaches the first computer once a tab turns the switch on again, after confirming it, since its own
  // bindings differ now. The other tab follows with what the account keeps now.
  const pinsElsewhere = shortcut(elsewhere, "pins.toggle");
  const savedElsewhere = elsewhere.waitForResponse(
    (response) => response.request().method() === "PUT" && SHORTCUTS_SETTING_PATH.test(new URL(response.url()).pathname),
  );
  await pinsElsewhere.getByTestId("shortcut-change").click();
  await expect(pinsElsewhere.getByTestId("shortcut-recording")).toBeVisible();
  await elsewhere.keyboard.press("g");
  await elsewhere.keyboard.press("o");
  expect((await savedElsewhere).ok()).toBe(true);
  await expect(pinsElsewhere.getByTestId("shortcut-keys")).toHaveText("G dann O");
  await tabSync.click();
  await confirmAlert(tab);
  await expect(tabSync).toHaveAttribute("aria-checked", "true");
  await expect(pinsThere.getByTestId("shortcut-keys")).toHaveText("G dann O");
  await expect(sync).toHaveAttribute("aria-checked", "true");
  await expect(pinsHere.getByTestId("shortcut-keys")).toHaveText("G dann O");
  await tab.close();

  await elsewhere.keyboard.press("Escape");
  await expect(elsewhere.getByTestId("shortcuts-dialog")).toBeHidden();
  // Focus goes back to the composer; outside a text field the sequence fires.
  await expect(composer).toBeFocused();
  await composer.blur();
  await elsewhere.keyboard.press("g");
  await elsewhere.keyboard.press("t");
  await expect(elsewhere.getByTestId("threads")).toBeVisible();
});

test("the quick switcher leads to conversations, people, channels, and Spaces", async ({ page, newSession, guard }) => {
  const { ben, space, bensPage } = await spaceWithTwo(page, newSession);
  const own = await createChannel(page, space, `eigener-${unique()}`);
  const foreign = await createChannel(bensPage, space, `fremder-${unique()}`);
  await expect(conversationLink(page, own.name)).toBeVisible();
  const dialog = page.getByTestId("quick-switcher");
  const search = page.getByTestId("switcher-input");

  // Open with the shortcut, type, Enter: the conversation is shown, and the composer has focus.
  await page.keyboard.press("ControlOrMeta+k");
  await expect(search).toBeFocused();
  await search.fill(own.name);
  await expect(switcherItem(page, "conversation", own.name)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expectConversation(page, own.name);
  await expect(page.getByTestId("composer-input")).toBeFocused();

  // A person: the direct message with them is created and opens.
  await page.getByTestId("switcher-open").click();
  await search.fill(ben.name);
  await switcherItem(page, "member", ben.name).click();
  await expect(dialog).toBeHidden();
  await expectConversation(page, ben.name);
  await expect(conversationLink(page, ben.name)).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("composer-input")).toBeFocused();

  // Ctrl+N belongs to the browser and to writing, not to the list: only the arrow keys move the selection.
  await page.keyboard.press("ControlOrMeta+k");
  const items = page.getByTestId("switcher-item");
  await expect(items.nth(2)).toBeVisible();
  await expect(items.first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Control+n");
  await page.keyboard.press("ArrowDown");
  await expect(items.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(items.nth(2)).toHaveAttribute("aria-selected", "false");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // A public channel Anna does not belong to.
  await page.keyboard.press("ControlOrMeta+k");
  await search.fill(foreign.name);
  await switcherItem(page, "channel", foreign.name).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("conversation-name")).toHaveText(foreign.name);

  // Another Space.
  await createSpace(page);
  await page.keyboard.press("ControlOrMeta+k");
  await search.fill(space.name);
  await switcherItem(page, "space", space.name).click();
  await expect(dialog).toBeHidden();
  await expectInSpace(page, space);

  // The list only says that nothing matches once the search on the server is done.
  await page.keyboard.press("ControlOrMeta+k");
  await search.fill(`nichts-${unique()}`);
  await expect(page.getByTestId("switcher-list")).toHaveAttribute("aria-busy", "false");
  await expect(page.getByTestId("switcher-empty")).toHaveAttribute("data-searching", "false");
  await expect(page.getByTestId("switcher-item")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // If the search on the server fails, the list says so: what the cache shows is then not everything.
  guard.allowStatus(403, MEMBERS_PATH);
  const failing = (url: URL) => MEMBERS_PATH.test(url.pathname) && url.searchParams.has("query");
  await page.route(failing, (route) => route.fulfill(apiError(403, "forbidden")));
  await page.keyboard.press("ControlOrMeta+k");
  await search.fill(`gesucht-${unique()}`);
  await expect(page.getByTestId("switcher-search-error")).toBeVisible();
  await expect(page.getByTestId("switcher-empty")).toHaveCount(0);
  await page.unroute(failing);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // Over an open menu the shortcut does not apply: otherwise the quick switcher would cover it, and Escape would close
  // the wrong one. The keyboard stays with the menu.
  await page.getByTestId("account-menu").click();
  const menu = page.getByTestId("account-menu-content");
  await expect(menu).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await expect(dialog).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  // The same shortcut closes it again, and so does Escape.
  await page.keyboard.press("ControlOrMeta+k");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(dialog).toBeHidden();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("keyboard shortcuts can be rebound: the binding applies at once, stays on the device, and can be reset", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  const dialog = page.getByTestId("shortcuts-dialog");
  const switcher = page.getByTestId("quick-switcher");
  const row = shortcut(page, "switcher.open");

  await page.keyboard.press("ControlOrMeta+/");
  await expect(dialog).toBeVisible();
  await expect(row).toHaveAttribute("data-custom", "false");
  // The key that edits one's last message stands with them, without a way to change it.
  const fixed = dialog.getByTestId("shortcut-fixed");
  await expect(fixed).toContainText("Letzte eigene Nachricht bearbeiten");
  await expect(fixed.getByRole("button")).toHaveCount(0);
  const preset = await row.getByTestId("shortcut-keys").textContent();

  // Recording rejects a combination that is already taken and says whom it belongs to.
  await row.getByTestId("shortcut-change").click();
  await expect(row.getByTestId("shortcut-recording")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+/");
  await expect(row.getByTestId("shortcut-problem")).toBeVisible();
  await expect(row).toHaveAttribute("data-recording", "true");
  // Escape only cancels the recording; the dialog stays open.
  await page.keyboard.press("Escape");
  await expect(row).toHaveAttribute("data-recording", "false");
  await expect(dialog).toBeVisible();
  await expect(row).toHaveAttribute("data-custom", "false");
  await expect(row.getByTestId("shortcut-problem")).toHaveCount(0);

  // Alt with a letter types a character on some keyboards: recording rejects it.
  await row.getByTestId("shortcut-change").click();
  await expect(row.getByTestId("shortcut-recording")).toBeVisible();
  await page.keyboard.press("Alt+l");
  await expect(row.getByTestId("shortcut-problem")).toBeVisible();
  await expect(row).toHaveAttribute("data-recording", "true");
  await page.keyboard.press("Escape");
  await expect(row).toHaveAttribute("data-recording", "false");
  await expect(row).toHaveAttribute("data-custom", "false");

  // A key without Ctrl or Command would fire while writing: recording rejects it.
  await row.getByTestId("shortcut-change").click();
  await expect(row.getByTestId("shortcut-recording")).toBeVisible();
  await page.keyboard.press("j");
  await expect(row.getByTestId("shortcut-problem")).toBeVisible();
  await expect(row).toHaveAttribute("data-recording", "true");
  // "Cancel" also obeys the keyboard, although recording catches every key: with Enter and with the space bar.
  await row.getByTestId("shortcut-cancel").focus();
  await page.keyboard.press("Enter");
  await expect(row).toHaveAttribute("data-recording", "false");
  await expect(row.getByTestId("shortcut-problem")).toHaveCount(0);
  await row.getByTestId("shortcut-change").click();
  await expect(row.getByTestId("shortcut-recording")).toBeVisible();
  await row.getByTestId("shortcut-cancel").focus();
  await page.keyboard.press("Space");
  await expect(row).toHaveAttribute("data-recording", "false");
  await expect(row).toHaveAttribute("data-custom", "false");
  await expect(dialog).toBeVisible();

  // A free combination applies at once.
  await row.getByTestId("shortcut-change").click();
  await expect(row.getByTestId("shortcut-recording")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+j");
  await expect(row).toHaveAttribute("data-custom", "true");
  await expect(row).toHaveAttribute("data-recording", "false");
  await expect(row.getByTestId("shortcut-keys")).not.toHaveText(preset ?? "");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.keyboard.press("ControlOrMeta+j");
  await expect(switcher).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(switcher).toBeHidden();
  await expectLayersClosed(page);

  // It stays after a reload, and the button in the sidebar shows it.
  await page.reload();
  await expectConversation(page, main.name);
  // The button writes a Mac's symbols without the space after each ("⌘K"); compared without spaces, the check holds there.
  await expect(page.getByTestId("switcher-keys")).not.toHaveText((preset ?? "").replaceAll(" ", ""));
  await page.keyboard.press("ControlOrMeta+j");
  await expect(switcher).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(switcher).toBeHidden();

  // Resetting restores the default; the dialog is also in the account menu.
  await page.getByTestId("account-menu").click();
  await page.getByTestId("account-shortcuts").click();
  await expect(dialog).toBeVisible();
  // The default now belongs to another shortcut: resetting refuses and says to which. Otherwise two with the same
  // binding would both fire.
  const other = shortcut(page, "threads.open");
  await other.getByTestId("shortcut-change").click();
  await expect(other.getByTestId("shortcut-recording")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(other).toHaveAttribute("data-custom", "true");
  await expect(other).toHaveAttribute("data-recording", "false");
  await row.getByTestId("shortcut-reset").click();
  await expect(row.getByTestId("shortcut-problem")).toBeVisible();
  await expect(row).toHaveAttribute("data-custom", "true");
  // Backspace removes a shortcut's binding; after that the first one's default is free again.
  await other.getByTestId("shortcut-change").click();
  await expect(other.getByTestId("shortcut-recording")).toBeVisible();
  await page.keyboard.press("Backspace");
  await expect(other).toHaveAttribute("data-bound", "false");
  await expect(other).toHaveAttribute("data-recording", "false");
  await row.getByTestId("shortcut-reset").click();
  await expect(row).toHaveAttribute("data-custom", "false");
  await expect(row.getByTestId("shortcut-keys")).toHaveText(preset ?? "");
  await expect(row.getByTestId("shortcut-problem")).toHaveCount(0);
  await other.getByTestId("shortcut-reset").click();
  await expect(other).toHaveAttribute("data-bound", "true");
  await expect(other).toHaveAttribute("data-custom", "false");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(switcher).toBeVisible();
});

test("Alt with the arrow keys moves through the sidebar's conversations, with Shift only to unread ones", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const second = await createChannel(page, space, `zwei-${unique()}`);
  const third = await createChannel(page, space, `drei-${unique()}`);
  await joinChannel(bensPage, space, third);
  await expect(conversationLink(page, second.name)).toBeVisible();
  await expect(conversationLink(page, third.name)).toBeVisible();
  const order = await page
    .getByTestId("conversation-link")
    .evaluateAll((links) => links.map((link) => link.getAttribute("data-name") ?? ""));
  // The three channels, then the chat with oneself.
  expect(order).toHaveLength(4);
  const start = order.indexOf(main.name);
  const next = order[(start + 1) % 4] ?? "";
  const previous = order[(start + 3) % 4] ?? "";

  // Down to the next one; the composer there has focus, and navigation continues from there.
  await page.keyboard.press("Alt+ArrowDown");
  await expectConversation(page, next);
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await page.keyboard.press("Alt+ArrowUp");
  await expectConversation(page, main.name);
  // Past the edge the list starts again at the other end.
  await page.keyboard.press("Alt+ArrowUp");
  await expectConversation(page, previous);

  // With Shift only to where something is unread.
  await openConversation(page, main.name);
  await postMessages(bensPage, third, ["Neu hier"]);
  await expect(conversationLink(page, third.name)).toHaveAttribute("data-unread", "1");
  await page.keyboard.press("Alt+Shift+ArrowDown");
  await expectConversation(page, third.name);
  await expect(bodyAt(page, 1)).toHaveText("Neu hier");

  // A dedicated shortcut leads to the threads, even from within the composer.
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Shift+y");
  await expect(page.getByTestId("threads")).toBeVisible();
  await expect(page.getByTestId("threads-empty")).toBeVisible();
});

test("a code block with a language is highlighted, one without stays plain", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  // The fences are typed as text, in the text field with Markdown.
  await writeMarkdown(page);
  await openConversation(page, main.name);
  const input = page.getByTestId("composer-input");

  // The client sets the colors on the element: the test's guard would not let a CSP violation pass.
  await input.fill("```ts\nconst answer: number = 42;\n```");
  await input.press("Enter");
  const block = messageAt(page, 1).getByTestId("code-block");
  await expect(block).toHaveAttribute("data-language", "typescript");
  await expect(block).toHaveAttribute("data-highlighted", "true");
  await expect(block).toContainText("const answer: number = 42;");
  const colors = await block
    .getByTestId("code-token")
    .evaluateAll((tokens) => [...new Set(tokens.map((token) => getComputedStyle(token).color))]);
  expect(colors.length).toBeGreaterThan(1);

  await input.fill("```\nnur Text\n```");
  await input.press("Enter");
  const plain = messageAt(page, 2).getByTestId("code-block");
  await expect(plain).toContainText("nur Text");
  await expect(plain).toHaveAttribute("data-language", "");
  await expect(plain).toHaveAttribute("data-highlighted", "false");
});

test("a code block too expensive to highlight stays plain, and its readers keep working", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  // One rule of CSS runs for minutes on this: on the page itself, the window of every reader would freeze.
  const expensive = "a\\".repeat(60);
  await postMessages(bensPage, main, [`\`\`\`css\n${expensive}\n\`\`\``]);

  for (const view of [page, bensPage]) {
    await expect(messageAt(view, 1).getByTestId("code-block")).toHaveText(expensive);
    const input = view.getByTestId("composer-input");
    await input.pressSequentially("noch da");
    await expectField(input).toHaveValue("noch da");
  }

  await postMessages(bensPage, main, ["```css\na { color: red; }\n```", "```ts\nconst answer = 42;\n```"]);
  for (const view of [page, bensPage]) {
    // The blocks behind it get their colors: the worker is done with the expensive one, which stays as it was typed.
    await expect(messageAt(view, 2).getByTestId("code-block")).toHaveAttribute("data-highlighted", "true");
    await expect(messageAt(view, 3).getByTestId("code-block")).toHaveAttribute("data-highlighted", "true");
    const block = messageAt(view, 1).getByTestId("code-block");
    await expect(block).toHaveAttribute("data-language", "css");
    await expect(block).toHaveAttribute("data-highlighted", "false");
    await expect(block).toHaveText(expensive);
  }
});

test("emoji reach the composer through a keyword after a colon and through the picker", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  const input = page.getByTestId("composer-input");

  await input.pressSequentially("Start :rak");
  await expect(page.getByTestId("suggestions")).toHaveAttribute("data-kind", "emoji");
  await expect(suggestion(page, "emoji:🚀")).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  await expectField(input).toHaveValue("Start 🚀 ");

  // The picker inserts at the cursor and gives focus back to the field.
  await page.getByTestId("composer-emoji").click();
  await pickEmoji(page, "daumen", "👍");
  await expectField(input).toHaveValue("Start 🚀 👍 ");
  await expect(input).toBeFocused();
  await input.press("Enter");
  await expect(bodyAt(page, 1)).toHaveText("Start 🚀 👍");
});

test("the preferred skin tone changes what the picker and the keyword insert, and follows the account", async ({
  page,
  newSession,
  guard,
}) => {
  const person = newPerson();
  await signUp(page, person);
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  const input = page.getByTestId("composer-input");
  const picker = page.getByTestId("emoji-picker");
  const search = picker.getByTestId("emoji-search");

  // Without a choice, the picker offers every emoji in its neutral tone.
  await page.getByTestId("composer-emoji").click();
  await expect(picker.getByTestId("emoji-skin-tone")).toHaveAttribute("data-tone", "none");
  await search.fill("daumen");
  await expect(emojiOption(page, "👍")).toBeVisible();

  // The tone is chosen in the picker's header; from then on an emoji that has skin tones comes in it.
  await chooseSkinTone(page, "medium");
  await expect(emojiOption(page, "👍🏽")).toBeVisible();
  await expect(emojiOption(page, "👍")).toHaveCount(0);
  await emojiOption(page, "👍🏽").click();
  await expect(picker).toBeHidden();
  await expectField(input).toHaveValue("👍🏽 ");
  // An emoji without skin tones stays what it is.
  await page.getByTestId("composer-emoji").click();
  await pickEmoji(page, "rakete", "🚀");
  await expectField(input).toHaveValue("👍🏽 🚀 ");

  // The keyword after a colon offers the same tone.
  await input.pressSequentially(":daumen");
  await expect(suggestion(page, "emoji:👍🏽")).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  await expectField(input).toHaveValue("👍🏽 🚀 👍🏽 ");

  // A right click on one emoji offers its other tones, whichever is preferred; Escape closes only that layer.
  await page.getByTestId("composer-emoji").click();
  await search.fill("daumen");
  await emojiOption(page, "👍🏽").click({ button: "right" });
  const variants = page.getByTestId("emoji-variants");
  await expect(variants.getByTestId("emoji-option")).toHaveCount(6);
  await expect(variants.locator('[data-emoji="👍"]')).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(variants.locator('[data-emoji="👍🏻"]')).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(variants).toBeHidden();
  await expect(picker).toBeVisible();
  await expect(emojiOption(page, "👍🏽")).toBeFocused();
  // An emoji that has skin tones says so to assistive technology, with the keyboard shortcut in words.
  await expect(emojiOption(page, "👍🏽")).toHaveAccessibleDescription(/Hautfarben: (Alt|Option)\+Enter /);
  // The shortcut offers them for the emoji that has focus, without picking it. Held down, it opens them once: its
  // repeats neither close them nor pick the tone that has focus. Pressed again, it closes them.
  await page.keyboard.down("Alt");
  await page.keyboard.down("Enter");
  await expect(variants.getByTestId("emoji-option")).toHaveCount(6);
  await expect(variants.locator('[data-emoji="👍"]')).toBeFocused();
  for (const _repeat of [1, 2]) {
    await page.keyboard.down("Enter");
    await afterDeferredWork(page);
    await expect(variants.locator('[data-emoji="👍"]')).toBeFocused();
  }
  await page.keyboard.up("Enter");
  await page.keyboard.up("Alt");
  await page.keyboard.press("Alt+Enter");
  await expect(variants).toBeHidden();
  await expect(picker).toBeVisible();
  await expect(emojiOption(page, "👍🏽")).toBeFocused();
  // In the search field it picks nothing, although Enter alone takes the first match there.
  await search.focus();
  await page.keyboard.press("Alt+Enter");
  await afterDeferredWork(page);
  await expect(picker).toBeVisible();
  await expect(variants).toHaveCount(0);
  await expectField(input).toHaveValue("👍🏽 🚀 👍🏽 ");
  await emojiOption(page, "👍🏽").click({ button: "right" });
  await expect(variants.getByTestId("emoji-option")).toHaveCount(6);
  // Whoever clicks elsewhere in the picker closes the tones and goes on there: focus does not jump back to the emoji.
  // The tones cover the start of the search field above the first row, so the click goes to its end.
  const field = await search.boundingBox();
  await search.click({ position: { x: (field?.width ?? 0) - 12, y: (field?.height ?? 0) / 2 } });
  await expect(variants).toBeHidden();
  await afterDeferredWork(page);
  await page.keyboard.type(" hoch");
  await expect(search).toHaveValue("daumen hoch");
  await expect(search).toBeFocused();
  // A right click on another emoji moves the tones there, and they stay.
  await search.fill("daumen");
  await emojiOption(page, "👍🏽").click({ button: "right" });
  await expect(variants.locator('[data-emoji="👍"]')).toBeFocused();
  await emojiOption(page, "👎🏽").click({ button: "right" });
  await expect(variants.locator('[data-emoji="👎"]')).toBeFocused();
  await afterDeferredWork(page);
  await expect(variants.locator('[data-emoji="👎"]')).toBeFocused();
  await emojiOption(page, "👍🏽").click({ button: "right" });
  await expect(variants.getByTestId("emoji-option")).toHaveCount(6);
  await variants.locator('[data-emoji="👍🏿"]').click();
  await expect(picker).toBeHidden();
  await expectField(input).toHaveValue("👍🏽 🚀 👍🏽 👍🏿 ");
  await expect(input).toBeFocused();

  // A finger that stays on an emoji asks for the tones too, and lifting it picks nothing.
  await page.getByTestId("composer-emoji").click();
  await search.fill("daumen");
  const thumb = emojiOption(page, "👍🏽");
  await thumb.dispatchEvent("pointerdown", { pointerType: "touch", isPrimary: true });
  await expect(variants.getByTestId("emoji-option")).toHaveCount(6);
  await thumb.dispatchEvent("pointerup", { pointerType: "touch", isPrimary: true });
  // The browser then focuses the emoji under the finger and sends the click of a tap.
  await thumb.focus();
  await thumb.dispatchEvent("click", { detail: 1 });
  await afterDeferredWork(page);
  await expect(variants).toBeVisible();
  await expectField(input).toHaveValue("👍🏽 🚀 👍🏽 👍🏿 ");
  await page.keyboard.press("Escape");
  await expect(variants).toBeHidden();
  // An emoji without skin tones offers none and announces none: its description is its name, from the tooltip.
  await search.fill("rakete");
  await expect(emojiOption(page, "🚀")).toBeVisible();
  await expect(emojiOption(page, "🚀")).toHaveAccessibleDescription("Rakete");
  await emojiOption(page, "🚀").dispatchEvent("contextmenu");
  await expect(picker).toBeVisible();
  await expect(variants).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await input.press("Enter");
  await expect(bodyAt(page, 1)).toHaveText("👍🏽 🚀 👍🏽 👍🏿");

  // The setting belongs to the account: whoever signs in in another browser finds it there.
  guard.allowSignedOut();
  const elsewhere = await newSession();
  await elsewhere.goto("/");
  await expectSignInPage(elsewhere);
  await signIn(elsewhere, person);
  await expectShell(elsewhere, person);
  await railItem(elsewhere, space.slug).click();
  await openConversation(elsewhere, main.name);
  await elsewhere.getByTestId("composer-emoji").click();
  await expect(elsewhere.getByTestId("emoji-picker").getByTestId("emoji-skin-tone")).toHaveAttribute(
    "data-tone",
    "medium",
  );
  await elsewhere.getByTestId("emoji-picker").getByTestId("emoji-search").fill("daumen");
  await expect(emojiOption(elsewhere, "👍🏽")).toBeVisible();
  // Back to the neutral tone there. The first browser still holds the profile from before: its choice is refused, the
  // control stays locked until the newer profile has arrived, and the next choice is based on that one.
  await chooseSkinTone(elsewhere, "none");
  await expect(emojiOption(elsewhere, "👍")).toBeVisible();
  guard.allowStatus(412, "/api/v1/account");
  const profile = await holdResponses(page, /^\/api\/v1\/account$/);
  const control = picker.getByTestId("emoji-skin-tone");
  const dark = page.locator('[data-testid="emoji-skin-tone-option"][data-tone="dark"]');
  await page.getByTestId("composer-emoji").click();
  await expect(control).toHaveAttribute("data-tone", "medium");
  await control.click();
  await dark.click();
  await expect(errorToast(page, "precondition_failed")).toBeVisible();
  await expect.poll(profile.waiting).toBeGreaterThan(0);
  await control.click();
  await expect(dark).toBeDisabled();
  await page.keyboard.press("Escape");
  await profile.release();
  await expect(control).toHaveAttribute("data-tone", "none");
  await chooseSkinTone(page, "dark");
  // A choice whose response gets lost is saved all the same: after the error the profile reloads and shows it.
  guard.allowConsole(/net::ERR_FAILED/);
  let lost = false;
  await page.route(
    (url) => url.pathname === "/api/v1/account",
    async (route) => {
      if (route.request().method() !== "PATCH" || lost) {
        await route.fallback();
        return;
      }
      lost = true;
      await route.fetch();
      await route.abort("failed");
    },
  );
  await control.click();
  await page.locator('[data-testid="emoji-skin-tone-option"][data-tone="light"]').click();
  await expect(errorToast(page, "network")).toBeVisible();
  await expect(control).toHaveAttribute("data-tone", "light");
  await page.reload();
  await expectConversation(page, main.name);
  await page.getByTestId("composer-emoji").click();
  await expect(control).toHaveAttribute("data-tone", "light");
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();

  // The help lists the shortcut for the skin tones of one emoji.
  await input.blur();
  await page.keyboard.press("ControlOrMeta+/");
  await expect(shortcut(page, "emoji.skinTones")).toBeVisible();
});

test("during a composition (IME), Enter picks no emoji and Escape discards no edit", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  const input = page.getByTestId("composer-input");
  // This is how the browser reports the key with which an input method confirms or discards its choice.
  const composing = { isComposing: true };

  // In the emoji picker's search, Enter confirms the composition and picks nothing.
  await page.getByTestId("composer-emoji").click();
  const picker = page.getByTestId("emoji-picker");
  const search = picker.getByTestId("emoji-search");
  await search.fill("daumen");
  await expect(picker.locator('[data-testid="emoji-option"][data-emoji="👍"]')).toBeVisible();
  await search.dispatchEvent("keydown", { key: "Enter", ...composing });
  await expect(picker).toBeVisible();
  await expectField(input).toHaveValue("");
  // Without a composition, Enter takes the first match.
  await search.press("Enter");
  await expect(picker).toBeHidden();
  await expectField(input).not.toHaveValue("");
  await input.press("Enter");
  await expect(messageAt(page, 1)).toHaveAttribute("data-own", "true");

  // When editing, Escape only discards the input method's choice, and Enter does not save.
  await openMessageMenu(page, messageAt(page, 1));
  await page.getByTestId("message-edit").click();
  const editor = page.getByTestId("message-editor-input");
  await editor.fill("Neue Fassung");
  await editor.dispatchEvent("keydown", { key: "Escape", ...composing });
  await editor.dispatchEvent("keydown", { key: "Enter", ...composing });
  await expectField(editor).toHaveValue("Neue Fassung");
  await expect(messageAt(page, 1)).toHaveAttribute("data-edited", "false");
  await editor.press("Escape");
  await expect(editor).toHaveCount(0);
  await expect(messageAt(page, 1)).toHaveAttribute("data-edited", "false");
  expect((await storedMessages(page, main)).map((message) => message.body)).not.toContain("Neue Fassung");
});
