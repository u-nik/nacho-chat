import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { expectAccessible } from "./support/accessibility.ts";
import {
  addMember,
  answerName,
  cancelAlert,
  conversationUrl,
  createInvitationLink,
  createSpace,
  expectLayerEntry,
  expectLayersClosed,
  newSpace,
  openView,
  type SpaceSeed,
  signUp,
  submitSpace,
} from "./support/app.ts";
import { callOf, expectLive, fakePicker, MEDIA, screenOf, silentMicrophone } from "./support/calls.ts";
import {
  call,
  createChannel,
  history,
  type Message,
  mainChannel,
  messageAt,
  openDirect,
  ownMemberId,
  postMessages,
  postReply,
  readState,
  spaceWithTwo,
  untilFound,
} from "./support/chat.ts";
import { chooseComposer, expectField, fieldText, projectComposer } from "./support/composer.ts";
import { addLink, expectFiles, expectLinks, fileRow, linkEntry } from "./support/conversation.ts";
import { usedDevices, watchDevices } from "./support/devices.ts";
import { attach, pending, textFile } from "./support/files.ts";
import { expect, test } from "./support/fixtures.ts";
import { addToGroup, createGroup } from "./support/groups.ts";
import {
  alsoChoice,
  inHistory,
  mainInput,
  pickEmoji,
  reaction,
  replyAt,
  suggestion,
  thread,
  threadInput,
} from "./support/interaction.ts";
import { expectProfileCard, profileCard, setOwnCard } from "./support/profile.ts";
import { namesIn } from "./support/sidebar.ts";
import { newPerson, type Person, register } from "./support/sign-in.ts";
import { statusIn, statusOffer } from "./support/status.ts";

// Runs only in the phone projects of playwright.config.ts: a phone in portrait, touched with a finger, the on-screen
// keyboard in place of a hardware one (docs/specification.md 3.16).

// WebKit does not know this key of the page's viewport (apps/web/index.html) and, on Linux, reports that as an error.
test.beforeEach(({ guard }) => {
  guard.allowConsole(/^Viewport argument key "interactive-widget" not recognized and ignored\.$/);
});

/** The composer of the conversation, even when a thread lies over it. */
function mainComposer(page: Page): Locator {
  return page.locator('[data-testid="composer"][data-thread="false"]');
}

/** Opens the navigation drawer through the button at the start of the view in front. */
async function openDrawer(page: Page): Promise<Locator> {
  await page.getByTestId("navigation-open").filter({ visible: true }).tap();
  const drawer = page.getByTestId("navigation-drawer");
  await expect(drawer).toBeVisible();
  await expectLayerEntry(page);
  return drawer;
}

/** The real-time connection is up, for this person; on a phone the account is in the drawer. */
async function expectConnected(page: Page, person: Person): Promise<void> {
  await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "open");
  const drawer = await openDrawer(page);
  await expect(drawer.getByTestId("account-menu")).toHaveAttribute("data-email", person.email);
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  // Its step back in the history must not race the next address.
  await expectLayersClosed(page);
}

/**
 * Registers the person on the phone; afterwards they are on the start page, still without a Space. In a project of the
 * text field with Markdown, the account chooses it first (support/composer.ts).
 */
async function signUpOnPhone(page: Page, person: Person): Promise<void> {
  await register(page, person);
  await answerName(page, person);
  await expect(page.getByTestId("start")).toBeVisible();
  if (projectComposer() === "markdown") {
    await chooseComposer(page, "markdown");
    await page.reload();
    await expect(page.getByTestId("start")).toBeVisible();
  }
  await expectConnected(page, person);
}

/** The conversation is open, alone in the window. */
async function expectConversation(page: Page, name: string): Promise<void> {
  await expect(page.getByTestId("conversation-name")).toHaveText(name);
  await expect(history(page)).toHaveAttribute("data-ready", "true");
  await expect(page.getByTestId("conversation")).toHaveAttribute("data-covered", "false");
}

/** Creates a Space from the start page; afterwards the page is in its main channel. */
async function createSpaceOnPhone(page: Page): Promise<{ space: SpaceSeed; mainName: string }> {
  const space = newSpace();
  await page.getByTestId("start-create-space").tap();
  await submitSpace(page, space);
  await expect(page).toHaveURL(conversationUrl(space.slug));
  const main = await mainChannel(page, space);
  await expectConversation(page, main.name);
  return { space, mainName: main.name };
}

/** Sends with the button next to the composer and returns the message once the server has confirmed it. */
async function sendByButton(page: Page, text: string): Promise<Locator> {
  const before = Number(await history(page).getAttribute("data-last-seq"));
  await mainInput(page).fill(text);
  await mainComposer(page).getByTestId("composer-send").tap();
  await expectField(mainInput(page)).toHaveValue("");
  const message = history(page).locator(`[data-testid="message"][data-seq="${before + 1}"]`);
  await expect(message).toHaveAttribute("data-own", "true");
  await expect(page.getByTestId("outgoing-message")).toHaveCount(0);
  return message;
}

/** Holds a finger on the element until its menu opens: near its start, since a link may stand in the middle of a text. */
async function longPress(page: Page, target: Locator, menu = "message-menu-content"): Promise<void> {
  const box = await target.boundingBox();
  expect(box).not.toBeNull();
  const point = {
    pointerType: "touch",
    isPrimary: true,
    clientX: (box?.x ?? 0) + 12,
    clientY: (box?.y ?? 0) + 12,
  };
  await target.dispatchEvent("pointerdown", point);
  await expect(page.getByTestId(menu)).toBeVisible();
  await target.dispatchEvent("pointerup", point);
}

/** Opens the thread of a message through its menu, the way a phone reaches it. */
async function openThreadByMenu(page: Page, message: Locator): Promise<void> {
  const id = await message.getAttribute("data-message-id");
  await message.getByTestId("message-menu").tap();
  await page.getByTestId("message-reply-in-thread").tap();
  await expect(thread(page)).toHaveAttribute("data-root-id", id ?? "");
  await expect(page.getByTestId("conversation")).toHaveAttribute("data-covered", "true");
}

/** The last tap opened no thread: the message's menu, opened and closed, gives one the time to show. */
async function expectNoThreadToCome(page: Page, message: Locator): Promise<void> {
  await message.getByTestId("message-menu").tap();
  await expect(page.getByTestId("message-menu-content")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("message-menu-content")).toHaveCount(0);
  // Its step back in the history must not race a thread that opens next.
  await expectLayersClosed(page);
  await expect(thread(page)).toHaveCount(0);
}

/** Nothing on the page reaches past the right edge of the window. */
async function expectNoSidewaysScroll(page: Page, area = "app-shell"): Promise<void> {
  const overflow = await page.evaluate(
    (testId) => ({
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      view: Math.max(
        0,
        ...[...document.querySelectorAll(`[data-testid="${testId}"] *`)].map(
          (element) => element.getBoundingClientRect().right - document.documentElement.clientWidth,
        ),
      ),
    }),
    area,
  );
  expect(overflow).toEqual({ page: 0, view: 0 });
}

/** Pinching zooms over the element: nothing it lies in turns that off (WCAG 1.4.4). */
async function expectZoomable(target: Locator): Promise<void> {
  const blocking = await target.evaluate((element) => {
    const found: string[] = [];
    for (let node: Element | null = element; node !== null; node = node.parentElement) {
      const action = getComputedStyle(node).touchAction;
      if (action !== "auto" && action !== "manipulation" && !action.includes("pinch-zoom")) {
        found.push(`${node.tagName.toLowerCase()}#${node.id}: ${action}`);
      }
    }
    return found;
  });
  expect(blocking).toEqual([]);
}

/**
 * Waits until the area stands still: while the drawer slides in, what is in it is not where it will be. What moves for
 * as long as it shows (a placeholder's shimmer) does not end and moves nothing.
 */
async function standingStill(scope: Locator): Promise<void> {
  await scope.evaluate((root) =>
    Promise.all(
      root
        .getAnimations({ subtree: true })
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Number.POSITIVE_INFINITY)
        // One that is cancelled meanwhile (its element gave way to another) ends too, without finishing.
        .map((animation) => animation.finished.catch(() => undefined)),
    ),
  );
}

// Longer than a press has to be held to be a long one (LONG_PRESS_MS in the web client).
const LONG_PRESS_MS = 900;

// What a finger needs, 44 px, less what WebKit loses when it works out a size from two edges of 32 bits: a button that
// lies across the 512th pixel at a fractional position measures 43.99997 px.
const TOUCH_PX = 43.99;

/**
 * Whatever can be tapped in the area takes a finger: at least 44 × 44 px, by its own box or the area around it. A name
 * may be smaller where the picture next to it, which opens the same card, takes one.
 */
async function expectTouchTargets(scope: Locator): Promise<void> {
  // Measured once the area stands still: while the drawer slides in, a box of 44 px measures a fraction less.
  await standingStill(scope);
  const small = await scope.evaluate((root, least) => {
    const measured = [
      ...root.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, [role='menuitem']"),
    ]
      // The hidden input a switch in a form carries for the form's sake is not tapped: the switch is.
      .filter((element) => element.getClientRects().length > 0 && !element.matches("input[aria-hidden='true']"))
      .map((element) => {
        const box = element.getBoundingClientRect();
        const area = getComputedStyle(element, "::after");
        const around = area.content !== "none" && area.position === "absolute";
        const width = Math.max(box.width, around ? Number.parseFloat(area.width) || 0 : 0);
        const height = Math.max(box.height, around ? Number.parseFloat(area.height) || 0 : 0);
        return { element, target: element.dataset.testid ?? element.tagName.toLowerCase(), width, height };
      });
    const fits = ({ width, height }: { width: number; height: number }) => width >= least && height >= least;
    const pictures = measured.filter((entry) => entry.target === "open-profile-picture" && fits(entry));
    return measured
      .filter(
        (entry) =>
          !fits(entry) &&
          !pictures.some(
            ({ element }) =>
              element.dataset.profileOf === entry.element.dataset.profileOf &&
              element.closest("[data-testid='message']")?.contains(entry.element) === true,
          ),
      )
      .map(({ target, width, height }) => ({ target, width, height }));
  }, TOUCH_PX);
  expect(small).toEqual([]);
}

/** How high the area is in which a finger reaches the control and not another one whose area covers it. */
async function reachableHeight(control: Locator): Promise<number> {
  return await control.evaluate((element) => {
    // To the middle: beyond the edge of the window nothing is reached.
    element.scrollIntoView({ block: "center", behavior: "instant" });
    const box = element.getBoundingClientRect();
    const x = box.left + box.width / 2;
    let height = 0;
    for (let y = box.top - 44; y < box.bottom + 44; y += 0.5) {
      height += element.contains(document.elementFromPoint(x, y)) ? 0.5 : 0;
    }
    return height;
  });
}

test("on a phone, writing, a thread, a reaction and an edit work by touch", async ({
  page,
  context,
  baseURL,
  browserName,
  guard,
}) => {
  await signUpOnPhone(page, newPerson());
  const { mainName } = await createSpaceOnPhone(page);
  await expect(page.getByTestId("app-shell")).toHaveAttribute("data-layout", "narrow");

  // On the on-screen keyboard, Enter starts a new line; the button sends.
  await mainInput(page).fill("Frage");
  await mainInput(page).press("Enter");
  await expectField(mainInput(page)).toHaveValue("Frage\n");
  await expect(history(page).getByTestId("message")).toHaveCount(0);
  const question = await sendByButton(page, "Frage");
  await expect(question.getByTestId("message-body")).toHaveText("Frage");
  await expectZoomable(question.getByTestId("message-body"));
  await expectZoomable(mainInput(page));
  // The field is too narrow for the conversation's name: its placeholder is short.
  await expectField(mainInput(page)).toHavePlaceholder("Nachricht schreiben");

  // A message right after one's own joins its row without a time; without hover, the time shows only while focus is
  // in the row (or its menu is open).
  const followUp = await sendByButton(page, "Noch etwas");
  await expect(followUp).toHaveAttribute("data-grouped", "true");
  const groupTime = followUp.getByTestId("message-group-time");
  await expect(groupTime).toHaveCSS("opacity", "0");
  await followUp.getByTestId("message-menu").focus();
  await expect(groupTime).toHaveCSS("opacity", "1");
  await mainInput(page).focus();
  await expect(groupTime).toHaveCSS("opacity", "0");

  // Suggestions rise from the composer as a sheet. With little room above it, as with the on-screen keyboard open, it
  // stays below the top of the column (its list scrolls).
  const size = page.viewportSize();
  await page.setViewportSize({ width: size?.width ?? 390, height: 320 });
  await mainInput(page).fill(":gesicht");
  const sheet = page.getByTestId("suggestion-sheet");
  await expect(sheet.getByTestId("suggestion")).toHaveCount(8);
  // The rows are 48 px; the selected one carries a bar at its start, not only a color.
  expect((await sheet.getByTestId("suggestion").first().boundingBox())?.height).toBe(48);
  const bar = await sheet
    .locator('[data-testid="suggestion"][data-selected="true"]')
    .evaluate((row) => getComputedStyle(row, "::before").width);
  expect(bar).toBe("4px");
  const column = await page.getByTestId("conversation").boundingBox();
  const sheetBox = await sheet.boundingBox();
  expect(sheetBox?.y).toBeGreaterThanOrEqual(column?.y ?? 0);
  const first = await sheet.getByTestId("suggestion").first().getAttribute("data-key");
  const emoji = first?.replace(/^emoji:/, "") ?? "";
  await suggestion(page, first ?? "").tap();
  await expect(sheet).toHaveCount(0);
  await expect.poll(() => fieldText(mainInput(page))).toContain(emoji);
  await expect(mainInput(page)).toBeFocused();
  await mainInput(page).fill("");
  if (size !== null) {
    await page.setViewportSize(size);
  }

  // The menu button stays in sight without hover; react and reply are in its menu.
  await expect(question.getByTestId("message-menu")).toBeVisible();
  await expect(question.getByTestId("message-react")).toBeHidden();
  await expect(question.getByTestId("message-thread")).toBeHidden();
  // The menu is a sheet from the bottom, a layer that the back button closes.
  await question.getByTestId("message-menu").tap();
  await expect(page.getByTestId("message-menu-content")).toHaveAttribute("data-slot", "sheet-content");
  await expect(page.getByTestId("message-reply-in-thread")).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId("message-menu-content")).toHaveCount(0);
  // A confirmation opened from the sheet returns focus to the menu's button, though the sheet is gone by then.
  await question.getByTestId("message-menu").tap();
  await page.getByTestId("message-delete").tap();
  await cancelAlert(page);
  await expect(question.getByTestId("message-menu")).toBeFocused();

  // The thread lies over the conversation, which stays in place beneath it with its draft.
  await mainInput(page).fill("Entwurf");
  await history(page).evaluate((element) => element.setAttribute("data-probe", "stayed"));
  await openThreadByMenu(page, question);
  await expect(thread(page).getByTestId("thread-context")).toHaveText(mainName);
  // Focus left the conversation beneath for the thread (loaded by now), not for the start of the document.
  await expect(thread(page)).toBeFocused();
  const width = page.viewportSize()?.width;
  expect(await page.getByTestId("conversation").evaluate((element) => element.getBoundingClientRect().width)).toBe(
    width,
  );
  await threadInput(page).fill("Antwort");
  await thread(page).getByTestId("composer-send").tap();
  await expectField(threadInput(page)).toHaveValue("");
  await expect(replyAt(page, 1)).toHaveAttribute("data-own", "true");
  await expect(replyAt(page, 1).getByTestId("message-body")).toHaveText("Antwort");
  await expectZoomable(replyAt(page, 1).getByTestId("message-body"));

  // Back closes the thread and nothing else: the conversation is the same, draft included.
  await page.goBack();
  await expect(thread(page)).toHaveCount(0);
  await expect(page).not.toHaveURL(/[?&]thread=/);
  await expectConversation(page, mainName);
  await expect(history(page)).toHaveAttribute("data-probe", "stayed");
  await expect(history(page)).toHaveAttribute("data-at-bottom", "true");
  await expectField(mainInput(page)).toHaveValue("Entwurf");
  await expect(question.getByTestId("thread-summary")).toBeVisible();
  // The summary stays on one line: without the time of the last reply.
  await expect(question.getByTestId("thread-participants")).toBeVisible();
  await expect(question.getByTestId("thread-summary-last")).toBeHidden();

  // A hold opens the menu only: a click that follows the lifted finger opens no thread. Escape closes the menu; a step
  // back would take a thread away as well.
  await expect(followUp).toHaveAttribute("data-starts-thread", "true");
  await longPress(page, followUp.getByTestId("message-body"));
  await followUp.getByTestId("message-body").dispatchEvent("click");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("message-menu-content")).toHaveCount(0);
  await expectNoThreadToCome(page, followUp);
  await expectConversation(page, mainName);
  // Neither does the click of a mouse connected to the phone.
  await followUp.getByTestId("message-body").click();
  await expectNoThreadToCome(page, followUp);
  // A screen reader activates the message with the events of a mouse that has no pressure: that opens the thread.
  await followUp.dispatchEvent("pointerdown", { pointerType: "mouse", isPrimary: true, pressure: 0 });
  await followUp.dispatchEvent("click");
  await expect(thread(page)).toBeVisible();
  await page.goBack();
  await expect(thread(page)).toHaveCount(0);
  await expectConversation(page, mainName);

  // A tap on a message without replies opens its thread, to write the first one; back closes it again.
  await followUp.getByTestId("message-body").tap();
  await expect(thread(page)).toHaveAttribute("data-root-id", (await followUp.getAttribute("data-message-id")) ?? "");
  await expect(page.getByTestId("conversation")).toHaveAttribute("data-covered", "true");
  await expect(threadInput(page)).toBeVisible();
  await page.goBack();
  await expect(thread(page)).toHaveCount(0);
  await expectConversation(page, mainName);
  // A thread that exists opens through its replies, as before: a tap on its message leaves the conversation in front.
  await expect(question).toHaveAttribute("data-starts-thread", "false");
  await question.getByTestId("message-body").tap();
  await expect(page).not.toHaveURL(/[?&]thread=/);
  await question.getByTestId("thread-summary").tap();
  await expect(thread(page)).toHaveAttribute("data-root-id", (await question.getAttribute("data-message-id")) ?? "");
  await page.goBack();
  await expect(thread(page)).toHaveCount(0);
  await expectConversation(page, mainName);

  // A long press opens the menu, and the picker comes up from the bottom.
  await longPress(page, question.getByTestId("message-body"));
  await page.getByTestId("message-react-item").tap();
  await pickEmoji(page, "daumen", "👍");
  await expect(reaction(question, "👍")).toHaveAttribute("data-count", "1");
  // The picker opened from the sheet, which is gone: focus goes back to the menu's button.
  await expect(question.getByTestId("message-menu")).toBeFocused();

  // In landscape the picker is a popover; on a touch screen it does not focus its search field either, whose keyboard
  // would cover the emoji.
  const portrait = page.viewportSize() ?? { width: 390, height: 664 };
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.getByTestId("app-shell")).toHaveAttribute("data-layout", "wide");
  await mainComposer(page).getByTestId("composer-emoji").tap();
  await expect(page.getByTestId("emoji-picker")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("emoji-picker")).toHaveCount(0);
  // A tap outside closes the popover and nothing else; the next one opens the thread of its message. The picker leaves
  // only the start of the row free.
  await mainComposer(page).getByTestId("composer-emoji").tap();
  await expect(page.getByTestId("emoji-picker")).toBeFocused();
  await followUp.tap({ position: { x: 8, y: 8 } });
  await expect(page.getByTestId("emoji-picker")).toHaveCount(0);
  await expect(followUp).toHaveAttribute("data-starts-thread", "true");
  await expectNoThreadToCome(page, followUp);
  await followUp.tap({ position: { x: 8, y: 8 } });
  await expect(thread(page)).toBeVisible();
  await page.goBack();
  await expect(thread(page)).toHaveCount(0);

  // There the thread lies next to the conversation; a finger takes the edge between them on either side of the line.
  await question.getByTestId("message-menu").tap();
  await page.getByTestId("message-reply-in-thread").tap();
  await expect(thread(page)).toBeVisible();
  await expect(page.getByTestId("conversation")).toHaveAttribute("data-covered", "false");
  const grabbed = await page.getByTestId("thread-resize").evaluate((edge) => {
    const line = edge.getBoundingClientRect();
    const y = line.top + line.height / 2;
    return [-8, 8].map((offset) => document.elementFromPoint(line.left + line.width / 2 + offset, y) === edge);
  });
  expect(grabbed).toEqual([true, true]);
  await page.goBack();
  await expect(thread(page)).toHaveCount(0);
  await page.setViewportSize(portrait);

  // Editing: Enter is a new line here too, the button saves.
  await question.getByTestId("message-menu").tap();
  await page.getByTestId("message-edit").tap();
  const editor = question.getByTestId("message-editor-input");
  await editor.fill("Frage, genauer");
  await editor.press("Enter");
  await expectField(editor).toHaveValue("Frage, genauer\n");
  // The list measures the row, which grows while the edit is saved, and renders right there: if the response is in by then,
  // the field closes and the row changes again. The browser reports that and tells the list in the next frame.
  guard.allowConsole(/^ResizeObserver loop completed with undelivered notifications\.$/);
  await question.getByTestId("message-editor-save").tap();
  await expect(question.getByTestId("message-editor")).toHaveCount(0);
  await expect(question.getByTestId("message-body")).toHaveText("Frage, genauer");
  await expect(question.getByTestId("message-edited")).toBeVisible();

  // On a touch screen the text of a message is not selected; its menu copies it.
  if (browserName === "chromium") {
    await context.grantPermissions(
      ["clipboard-read", "clipboard-write"],
      baseURL === undefined ? {} : { origin: baseURL },
    );
  }
  await longPress(page, question.getByTestId("message-body"));
  await page.getByTestId("message-copy-text").tap();
  await expect(page.getByTestId("toast-text-copied")).toBeVisible();
  if (browserName === "chromium") {
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("Frage, genauer");
  }

  await expectNoSidewaysScroll(page);
});

test("on a phone, a self-deleting message is sent with a finger, and its text copied while it shows", async ({
  page,
  context,
  baseURL,
  browserName,
}) => {
  await signUpOnPhone(page, newPerson());
  const { space } = await createSpaceOnPhone(page);
  const { spaceId } = await mainChannel(page, space);
  const { etag } = await call<{ etag: string }>(page, "GET", `/api/v1/spaces/${spaceId}`);
  await call(page, "PATCH", `/api/v1/spaces/${spaceId}`, { settings: { selfDeletingMessages: true } }, etag);
  // The buttons are there once the field has the focus.
  await mainInput(page).tap();
  await mainComposer(page).getByTestId("composer-self-deleting").tap();
  await page.locator('[data-testid="self-deleting-time"][data-seconds="600"]').tap();
  await expect(page.getByTestId("composer-self-deleting-notice")).toBeVisible();
  await expectNoSidewaysScroll(page);
  const message = await sendByButton(page, "Der Code ist 1234");
  await expect(message.getByTestId("self-deleting")).toHaveAttribute("data-state", "covered");
  await message.getByTestId("self-deleting-open").tap();
  await expect(message.getByTestId("message-body")).toHaveText("Der Code ist 1234");

  // The menu of the message knows no text to copy: the button is with the text.
  if (browserName === "chromium") {
    await context.grantPermissions(
      ["clipboard-read", "clipboard-write"],
      baseURL === undefined ? {} : { origin: baseURL },
    );
  }
  await message.getByTestId("self-deleting-copy").tap();
  await expect(page.getByTestId("toast-text-copied")).toBeVisible();
  if (browserName === "chromium") {
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("Der Code ist 1234");
  }
});

test("on a phone, a reply goes to the channel as well by touch, and its mark there opens the thread", async ({
  page,
}) => {
  await signUpOnPhone(page, newPerson());
  const { mainName } = await createSpaceOnPhone(page);
  // Longer than a line of the phone: the mark cuts it off.
  const text = "Wann treffen wir uns morgen, und wer bringt den Beamer und die Kabel aus dem zweiten Stock mit?";
  const question = await sendByButton(page, text);
  await openThreadByMenu(page, question);
  const composer = thread(page).getByTestId("composer");
  await threadInput(page).tap();
  await expect(composer).toContainText(`#${mainName}`);
  await expectTouchTargets(composer);
  // The name next to the box takes the finger as well.
  await composer.getByText(`#${mainName}`).tap();
  await expect(alsoChoice(page)).toHaveAttribute("data-state", "checked");
  await threadInput(page).fill("Um zehn");
  await composer.getByTestId("composer-send").tap();
  await expect(replyAt(page, 1).getByTestId("message-also-sent")).toBeVisible();
  await expect(alsoChoice(page)).toHaveAttribute("data-state", "unchecked");
  await expectNoSidewaysScroll(page);

  await page.goBack();
  await expect(thread(page)).toHaveCount(0);
  const reply = inHistory(page, 2);
  await expect(reply.getByTestId("message-replied-text")).toHaveText(text);
  await expect(reply.getByTestId("message-newer-replies")).toHaveCount(0);
  await expectTouchTargets(reply);
  await expectNoSidewaysScroll(page);
  // It belongs to a thread already: a tap on its text starts none, the mark opens the one it is in.
  await expect(reply).toHaveAttribute("data-starts-thread", "false");
  await reply.getByTestId("message-body").tap();
  await expectNoThreadToCome(page, reply);
  await reply.getByTestId("message-replied").tap();
  await expect(thread(page)).toHaveAttribute("data-root-id", (await question.getAttribute("data-message-id")) ?? "");
  await expect(replyAt(page, 1)).toHaveAttribute("data-highlighted", "true");
  await page.goBack();
  await expect(thread(page)).toHaveCount(0);
});

test("on a phone, the drawer switches Spaces and leads to the search, and back closes the topmost layer", async ({
  page,
}) => {
  const person = newPerson();
  await signUpOnPhone(page, person);
  const first = await createSpaceOnPhone(page);
  await sendByButton(page, "Der Bericht ist fertig");

  // A second Space, created from the rail in the drawer. Turning the phone moves the rail out of the drawer and back;
  // the dialog and what was typed stay. Its name is one letter: the button of its Space menu still takes a finger.
  const second = { ...newSpace(), name: "B" };
  const drawer = await openDrawer(page);
  await drawer.getByTestId("create-space").tap();
  await expect(page.getByTestId("create-space-dialog")).toBeVisible();
  await page.getByTestId("space-name-input").fill(second.name);
  const portrait = page.viewportSize() ?? { width: 390, height: 664 };
  // In landscape, a phone's window is wider than the width for columns.
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.getByTestId("app-shell")).toHaveAttribute("data-layout", "wide");
  await expect(page.getByTestId("space-name-input")).toHaveValue(second.name);
  await expectZoomable(mainInput(page));
  await page.setViewportSize(portrait);
  await expect(page.getByTestId("app-shell")).toHaveAttribute("data-layout", "narrow");
  await expect(page.getByTestId("space-name-input")).toHaveValue(second.name);
  await submitSpace(page, second);
  await expect(page).toHaveURL(conversationUrl(second.slug));
  await expect(drawer).toBeHidden();
  // The confirmation lies over the view's header until it fades out; a tap on it would keep it there.
  await expect(page.getByTestId("toast-space-created")).toHaveCount(0);
  const secondMain = await mainChannel(page, second);
  await expectConversation(page, secondMain.name);

  // Back closes the drawer and stays in the view.
  const here = page.url();
  await openDrawer(page);
  await page.goBack();
  await expect(page.getByTestId("navigation-drawer")).toBeHidden();
  expect(page.url()).toBe(here);
  await expectConversation(page, secondMain.name);

  // Forward leads onto the drawer's entry again, without the drawer. A layer that opens there takes the entry; once it
  // closes, the entry goes again.
  await page.goForward();
  await expectLayerEntry(page);
  await expect(page.getByTestId("navigation-drawer")).toBeHidden();
  await openDrawer(page);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("navigation-drawer")).toBeHidden();
  await expectLayersClosed(page);
  expect(page.url()).toBe(here);

  // Choosing a Space closes the drawer.
  const opened = await openDrawer(page);
  await expectTouchTargets(opened);
  await opened.locator(`[data-testid="space-rail-item"][data-slug="${first.space.slug}"]`).tap();
  await expect(page.getByTestId("navigation-drawer")).toBeHidden();
  await expectConversation(page, first.mainName);

  // A dialog fills the screen, and back closes it.
  await page.getByTestId("conversation-menu").tap();
  await page.getByTestId("conversation-menu-details").tap();
  const dialog = page.getByTestId("channel-dialog");
  await expect(dialog).toBeVisible();
  const viewport = page.viewportSize();
  // Once it has opened: it grows from 97 % (DESIGN.md, Focus and motion).
  await expect.poll(async () => (await dialog.boundingBox())?.width).toBe(viewport?.width);
  await expectLayerEntry(page);
  // At 320 px as well, every tab of the channel is within a finger's reach, and nothing scrolls sideways.
  await page.setViewportSize({ width: 320, height: 568 });
  for (const tab of ["info", "members", "settings", "workflows", "webhooks"]) {
    await page.getByTestId(`channel-tab-${tab}`).tap();
    await expect(page.getByTestId(`channel-tab-${tab}`)).toHaveAttribute("aria-selected", "true");
    await expectTouchTargets(dialog);
    await expectNoSidewaysScroll(page, "channel-dialog");
  }
  // They wrap instead of lying over each other: the name of each fits into it.
  const names = await page
    .getByTestId("channel-tabs")
    .getByRole("tab")
    .evaluateAll((tabs) => tabs.map((tab) => ({ name: tab.dataset.testid, cut: tab.scrollWidth - tab.clientWidth })));
  expect(names.filter(({ cut }) => cut > 0)).toEqual([]);
  await page.setViewportSize(viewport ?? { width: 390, height: 664 });
  await page.goBack();
  await expect(dialog).toBeHidden();
  await expectConversation(page, first.mainName);

  // The search, reached through the drawer, leads to the message.
  await untilFound(page, (await mainChannel(page, first.space)).spaceId, "bericht", 1);
  await (await openDrawer(page)).getByTestId("nav-search").tap();
  await expect(page.getByTestId("search")).toBeVisible();
  await expect(page.getByTestId("navigation-drawer")).toBeHidden();
  // The filters stand in rows of their own: each takes a finger over the whole 44 px.
  for (const filter of ["search-has-file", "search-has-link", "search-in-threads"]) {
    expect(await reachableHeight(page.getByTestId(filter))).toBeGreaterThanOrEqual(43.5);
  }
  await page.getByTestId("search-input").fill("bericht");
  await page.getByTestId("search-input").press("Enter");
  const hit = page.getByTestId("search-hit");
  await expect(hit).toHaveCount(1);
  await hit.getByTestId("search-hit-link").tap();
  await expect(messageAt(page, 1)).toHaveAttribute("data-highlighted", "true");
  await expect(page.getByTestId("conversation-name")).toHaveText(first.mainName);

  // From 320 px on, nothing scrolls sideways.
  await page.setViewportSize({ width: 320, height: 640 });
  await expectNoSidewaysScroll(page);

  // A Space that does not exist: the drawer opens over the message about it and leaves it in place.
  await page.goto(`/s/${newSpace().slug}`);
  const notFound = page.getByTestId("space-not-found");
  await expect(notFound).toBeVisible();
  await notFound.evaluate((element) => element.setAttribute("data-probe", "stayed"));
  await openDrawer(page);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("navigation-drawer")).toBeHidden();
  await expect(notFound).toHaveAttribute("data-probe", "stayed");
});

test("on a phone, a conversation's menu holds the star, and its favorites head the drawer, by touch", async ({
  page,
}) => {
  await signUpOnPhone(page, newPerson());
  const { space, mainName } = await createSpaceOnPhone(page);
  await createChannel(page, space, "ein-channel-mit-einem-besonders-langen-namen-ohne-luecke");
  // The header has no room for it beside the name.
  await expect(page.getByTestId("conversation-favorite")).toHaveCount(0);
  const entry = page.getByTestId("conversation-menu-favorite");
  await page.getByTestId("conversation-menu").tap();
  await expect(entry).toHaveAttribute("data-favorite", "false");
  await expectTouchTargets(page.getByTestId("conversation-menu-content"));
  await entry.tap();
  await expect(page.getByTestId("conversation-menu-content")).toHaveCount(0);

  const drawer = await openDrawer(page);
  const favorites = drawer.getByTestId("favorite-list-section");
  await expect(namesIn(favorites)).toHaveText([mainName]);
  await expectTouchTargets(favorites);
  await favorites.getByTestId("favorite-list-toggle").tap();
  await expect(favorites).toHaveAttribute("data-collapsed", "true");
  await favorites.getByTestId("favorite-list-toggle").tap();
  await expect(favorites).toHaveAttribute("data-collapsed", "false");
  // A favorite with a long name too: from 320 px on, neither the drawer nor the conversation scrolls sideways.
  await drawer.getByTestId("conversation-link").filter({ hasText: "ohne-luecke" }).tap();
  await expect(drawer).toBeHidden();
  await page.getByTestId("conversation-menu").tap();
  await entry.tap();
  await expect(page.getByTestId("conversation-menu-content")).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 640 });
  await expectNoSidewaysScroll(page);
  await openDrawer(page);
  await expect(namesIn(favorites)).toHaveCount(2);
  await expectNoSidewaysScroll(page, "navigation-drawer");
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expectLayersClosed(page);

  // A tablet has room for the star, which takes a finger, and the same tap takes it back.
  await page.setViewportSize({ width: 820, height: 1100 });
  const star = page.getByTestId("conversation-favorite");
  await expect(star).toHaveAttribute("aria-pressed", "true");
  const box = await star.boundingBox();
  expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(43.5);
  await star.tap();
  await expect(star).toHaveAttribute("aria-pressed", "false");
  await expect(namesIn(page.getByTestId("favorite-list-section"))).toHaveText([mainName]);
});

test("on a phone, a menu within a menu unfolds inside it and takes a finger", async ({ page }) => {
  await signUpOnPhone(page, newPerson());
  await createSpaceOnPhone(page);
  const phone = page.viewportSize() ?? { width: 390, height: 664 };

  // The account menu stands at the left edge, the conversation's at the right one: neither has room beside it. In the
  // smallest window the menu scrolls to what unfolds.
  for (const size of [phone, { width: 320, height: 440 }]) {
    await page.setViewportSize(size);
    await (await openDrawer(page)).getByTestId("account-menu").tap();
    await page.getByTestId("quiet-pause").tap();
    const choices = page.getByTestId("quiet-choices");
    await expect(choices).toBeInViewport({ ratio: 1 });
    await expectTouchTargets(choices);
    // Another tap folds it up; the menu stays.
    await page.getByTestId("quiet-pause").tap();
    await expect(choices).toHaveCount(0);
    await expect(page.getByTestId("account-menu-content")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("account-menu-content")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("navigation-drawer")).toBeHidden();
    await expectLayersClosed(page);

    await page.getByTestId("conversation-menu").tap();
    await page.getByTestId("conversation-menu-group").tap();
    await expect(page.getByTestId("conversation-menu-group-content")).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("conversation-menu-content")).toHaveCount(0);
  }

  await page.setViewportSize(phone);
  await (await openDrawer(page)).getByTestId("account-menu").tap();
  await page.getByTestId("quiet-pause").tap();
  await page.locator('[data-testid="quiet-choice"][data-choice="one_hour"]').tap();
  await expect(page.getByTestId("account-menu-content")).toHaveCount(0);
  await page.getByTestId("account-menu").tap();
  await expect(page.getByTestId("quiet-notice")).toHaveAttribute("data-kind", "paused");
});

test("a thread over a conversation with unread messages reads none of them", async ({ page, newSession }) => {
  // Anna at her desk invites Ben, who is on his phone.
  const annasPage = await newSession();
  await annasPage.setViewportSize({ width: 1280, height: 900 });
  await signUp(annasPage, newPerson());
  const space = await createSpace(annasPage);
  const main = await mainChannel(annasPage, space);
  await openView(annasPage, "invitations");
  const link = await createInvitationLink(annasPage);
  const ben = newPerson();
  await signUpOnPhone(page, ben);
  // The clock runs on, but the test can jump past the delay after which a visible history reports what it showed.
  await page.clock.install();
  await page.goto(link);
  await page.getByTestId("invitation-accept").tap();
  await expectConversation(page, main.name);
  await expectConnected(page, ben);
  const question = await sendByButton(page, "Frage");
  await expect.poll(() => readState(page, main)).toEqual({ lastReadSeq: 1, unreadCount: 0 });
  const reported: number[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "PUT" &&
      new URL(request.url()).pathname.endsWith(`/conversations/${main.id}/read-state`)
    ) {
      reported.push((request.postDataJSON() as { lastReadSeq: number }).lastReadSeq);
    }
  });

  // While Ben reads the thread, Anna writes in the channel beneath it: it arrives at the end of the history, but stays
  // unread, and the button to the drawer says that something waits.
  await openThreadByMenu(page, question);
  await postMessages(annasPage, main, ["eins", "zwei"]);
  const covered = history(page);
  await expect(covered.locator('[data-testid="message"][data-seq="3"]')).toContainText("zwei");
  await expect(covered).toHaveAttribute("data-at-bottom", "true");
  await page.clock.fastForward(2_000);
  await threadInput(page).fill("Antwort");
  await thread(page).getByTestId("composer-send").tap();
  await expect(replyAt(page, 1)).toHaveAttribute("data-own", "true");
  expect(reported.filter((seq) => seq > 1)).toEqual([]);
  expect(await readState(page, main)).toEqual({ lastReadSeq: 1, unreadCount: 2 });
  await expect(page.getByTestId("conversation").getByTestId("navigation-open")).toHaveAttribute("data-waiting", "true");

  // Back in the conversation, what is visible is read.
  await page.goBack();
  await expectConversation(page, main.name);
  await expect.poll(() => readState(page, main)).toEqual({ lastReadSeq: 3, unreadCount: 0 });
  await expect(page.getByTestId("navigation-open")).toHaveAttribute("data-waiting", "false");
});

test("on a phone, the drawer shows the navigation in the Space's colors of one's own", async ({ page }) => {
  const person = newPerson();
  await signUpOnPhone(page, person);
  await createSpaceOnPhone(page);

  const drawer = await openDrawer(page);
  // One's status takes a finger downward only as far as the header: right below it, the finger reaches the list.
  await standingStill(drawer);
  const below = await drawer.getByTestId("space-sidebar").evaluate((sidebar) => {
    const header = sidebar.querySelector("header")?.getBoundingClientRect();
    const status = sidebar.querySelector('[data-testid="own-status"]')?.getBoundingClientRect();
    if (header === undefined || status === undefined) {
      return null;
    }
    const hit = document.elementFromPoint(status.left + status.width / 2, header.bottom + 2);
    return { list: hit?.closest("nav") != null, status: hit?.closest('[data-testid="own-status"]') != null };
  });
  expect(below).toEqual({ list: true, status: false });
  // The Space menu sits in the drawer too.
  await drawer.getByTestId("space-menu").tap();
  await page.getByTestId("nav-members").tap();
  await expect(drawer).toBeHidden();
  await expect(page.getByTestId("members")).toBeVisible();
  await page.locator('[data-testid="member-row"][data-self="true"]').getByTestId("member-menu").tap();
  await page.getByTestId("member-rename").tap();
  const dialog = page.getByTestId("display-name-dialog");
  await expect(dialog).toBeVisible();
  const saved = page.waitForResponse(
    (response) => response.request().method() === "PATCH" && /\/members\/[^/]+$/.test(new URL(response.url()).pathname),
  );
  const plum = page.locator('[data-testid="space-colors-tile"][data-preset="plum"]');
  await plum.tap();
  await saved;
  await expect(plum).toHaveAttribute("aria-pressed", "true");
  await page.goBack();
  await expect(dialog).toBeHidden();

  // Plum's Navigation (apps/web/src/constants/themes.ts), on the drawer's shell and on the browser's bar.
  const open = await openDrawer(page);
  await expect
    .poll(() => open.getByTestId("drawer-shell").evaluate((node) => getComputedStyle(node).backgroundColor))
    .toBe("rgb(59, 26, 62)");
  expect(
    await page.evaluate(() => document.querySelector('meta[name="theme-color"]')?.getAttribute("content") ?? ""),
  ).toBe("#3b1a3e");
});

test("on a phone, the workflows, their editor and the start menu fit the window and work by touch", async ({
  page,
}) => {
  const anna = newPerson();
  await signUpOnPhone(page, anna);
  const { space } = await createSpaceOnPhone(page);
  const main = await mainChannel(page, space);
  // A workflow that starts by hand, published and switched on in the main channel.
  const workflows = `/api/v1/spaces/${main.spaceId}/workflows`;
  const workflow = await call<{ id: string }>(page, "POST", workflows, {
    name: "Morgengruß",
    emoji: "☀️",
    description: "Sagt allen im Channel guten Morgen",
    trigger: { kind: "manual" },
    bot: { name: "Sonne" },
    steps: [
      { id: randomUUID(), type: "send_message", to: { kind: "run_channel" }, text: "Guten Morgen {{trigger.member}}" },
    ],
  });
  await call(page, "PUT", `${workflows}/${workflow.id}/publication`);
  await call(page, "PUT", `${workflows}/${workflow.id}/channels/${main.id}`);

  // The lightning comes with the event, in the row below the field; it and its menu take a finger.
  const composer = mainComposer(page);
  await mainInput(page).tap();
  await expect(composer.getByTestId("composer-workflows")).toBeVisible();
  await expectTouchTargets(composer.getByTestId("composer-box"));
  await composer.getByTestId("composer-workflows").tap();
  const menu = page.getByTestId("composer-workflows-content");
  await expect(menu).toBeVisible();
  await expectTouchTargets(menu);
  await expectNoSidewaysScroll(page);
  await menu.locator('[data-testid="composer-workflow"][data-name="Morgengruß"]').tap();
  await expect(page.getByTestId("toast-workflow-started")).toBeVisible();
  await expect(history(page).locator('[data-testid="message"]', { hasText: "Guten Morgen" })).toBeVisible();

  // The list, through the Space menu in the drawer.
  const drawer = await openDrawer(page);
  await drawer.getByTestId("space-menu").tap();
  await page.getByTestId("nav-workflows").tap();
  await expect(drawer).toBeHidden();
  const row = page.locator('[data-testid="workflow-row"][data-name="Morgengruß"]');
  await expect(row).toHaveAttribute("data-state", "published");
  await expectNoSidewaysScroll(page);
  await expectTouchTargets(page.getByTestId("workflows"));

  // The editor: the header's state and actions move below the title, a step opens in place.
  await row.getByTestId("workflow-link").tap();
  const editor = page.getByTestId("workflow-editor");
  await expect(editor.getByTestId("workflow-form")).toBeVisible();
  await expect(editor.getByTestId("workflow-unpublish")).toBeVisible();
  const card = editor.getByTestId("workflow-step");
  await card.getByTestId("workflow-step-toggle").tap();
  await expect(card).toHaveAttribute("data-open", "true");
  await expect(editor.getByTestId("workflow-run")).toHaveCount(1);
  await expectNoSidewaysScroll(page);
  await expectTouchTargets(editor);
});

test("on a phone, a step branch with another inside fits the window and opens by touch", async ({ page }) => {
  await signUpOnPhone(page, newPerson());
  const { space } = await createSpaceOnPhone(page);
  const main = await mainChannel(page, space);
  const ownId = await ownMemberId(page, space);
  const send = (text: string) => ({ id: randomUUID(), type: "send_message", to: { kind: "run_channel" }, text });
  const always = [{ variable: "workflow.name", operator: "is_not_empty" }];
  const inner = {
    id: randomUUID(),
    type: "branch",
    branches: [
      {
        name: "Eilig mit einem ebenso langen Namen",
        conditions: [{ variable: "trigger.member", operator: "is", memberId: ownId }],
        steps: [send("Sofort ansehen")],
      },
      { name: "Später", conditions: always, steps: [] },
    ],
    otherwise: [],
  };
  const outer = {
    id: randomUUID(),
    type: "branch",
    branches: [
      { name: "Genehmigt mit einem langen Namen", conditions: always, steps: [send("Freigegeben"), inner] },
      { name: "Abgelehnt", conditions: always, steps: [send("Abgelehnt")] },
    ],
    otherwise: [send("Keiner traf zu")],
  };
  await call(page, "POST", `/api/v1/spaces/${main.spaceId}/workflows`, {
    name: "Weiche",
    trigger: { kind: "manual" },
    bot: { name: "Weichensteller" },
    steps: [outer],
  });

  const drawer = await openDrawer(page);
  await drawer.getByTestId("space-menu").tap();
  await page.getByTestId("nav-workflows").tap();
  await page.locator('[data-testid="workflow-row"][data-name="Weiche"]').getByTestId("workflow-link").tap();
  const editor = page.getByTestId("workflow-editor");
  await expect(editor.getByTestId("workflow-form")).toBeVisible();
  // Both step branches open in place, the inner one a step further in; nothing leaves the window.
  const outerCard = editor.locator(`[data-testid="workflow-step"][data-step-id="${outer.id}"]`);
  await outerCard.getByTestId("workflow-step-toggle").first().tap();
  const innerCard = editor.locator(`[data-testid="workflow-step"][data-step-id="${inner.id}"]`);
  await expect(innerCard).toHaveAttribute("data-level", "1");
  await innerCard.getByTestId("workflow-step-toggle").first().tap();
  await expect(innerCard.getByTestId("branch")).toHaveCount(2);
  const outerBox = await outerCard.boundingBox();
  const innerBox = await innerCard.boundingBox();
  expect(innerBox?.x ?? 0).toBeGreaterThan(outerBox?.x ?? 0);
  // The member picker of a comparison two lists in: the badges wrap below a name rather than leaving it less than 5rem
  // (a bot's name, with two badges beside it, shrank to a letter), and they stay inside the list.
  const picker = innerCard.getByTestId("branch").first().getByTestId("condition-member");
  await expect(picker.locator('[data-testid="member-option"][data-name="Weichensteller"]')).toHaveCount(1);
  const names = picker.getByTestId("member-option-name");
  await expect(names).toHaveCount(2);
  for (const name of await names.all()) {
    expect((await name.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(80);
  }
  const options = picker.getByTestId("member-options");
  expect(await options.evaluate((list) => list.scrollWidth - list.clientWidth)).toBe(0);
  await expectNoSidewaysScroll(page);
  await expectTouchTargets(editor.getByTestId("workflow-steps"));
  // What "Move to …" unfolds in the menu of a step names the branches next to it: a long name wraps.
  await outerCard.getByTestId("branch").first().getByTestId("workflow-step-menu").first().tap();
  await page.getByTestId("workflow-step-move-to").tap();
  await expect(page.locator('[data-testid="workflow-step-move-target"][data-kind="branch"]').first()).toBeVisible();
  await expect(page.getByTestId("workflow-step-move-targets")).toBeInViewport({ ratio: 1 });
});

test("on a phone, a code block has its colors, also with an emoji before it or a dash in it", async ({ page }) => {
  await signUpOnPhone(page, newPerson());
  const { space } = await createSpaceOnPhone(page);
  const main = await mainChannel(page, space);
  // Safari compiles the rules of a language once for narrow and once for wide text, which takes longer than a block may.
  // Each block is the first in its language, and the second comes only once the first has its colors: what the worker
  // prepares for one would otherwise help the other.
  const blocks = [
    { before: "Schaust du mal? \u{1f64f}\n", language: "ts", code: "const answer: number = 42;" },
    { before: "", language: "js", code: "// eins \u2014 zwei\nif (a) {\n  b(1);\n}" },
  ];
  for (const [index, { before, language, code }] of blocks.entries()) {
    await postMessages(page, main, [`${before}\`\`\`${language}\n${code}\n\`\`\``]);
    const block = messageAt(page, index + 1).getByTestId("code-block");
    await expect(block).toContainText(code);
    await expect(block).toHaveAttribute("data-highlighted", "true");
  }
});

test("on a phone, the buttons of a message take a finger and choose by touch", async ({ page }) => {
  const anna = newPerson();
  await signUpOnPhone(page, anna);
  const { space } = await createSpaceOnPhone(page);
  const main = await mainChannel(page, space);
  const workflows = `/api/v1/spaces/${main.spaceId}/workflows`;
  const workflow = await call<{ id: string }>(page, "POST", workflows, {
    name: "Freigabe",
    trigger: { kind: "manual" },
    bot: { name: "Deploy-Bot" },
    steps: [
      {
        id: randomUUID(),
        type: "send_buttons",
        key: "decision",
        to: { kind: "run_channel" },
        text: "Das Deployment ist bereit",
        buttons: [
          { label: "Release", style: "primary" },
          { label: "Hold", style: "plain" },
          { label: "Abbrechen und zurückrollen", style: "danger" },
        ],
      },
    ],
  });
  await call(page, "PUT", `${workflows}/${workflow.id}/publication`);
  await call(page, "PUT", `${workflows}/${workflow.id}/channels/${main.id}`);
  await call(page, "POST", `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/workflow-runs`, {
    workflowId: workflow.id,
    clientId: randomUUID(),
  });

  const request = history(page).locator('[data-testid="message"]', { hasText: "Das Deployment ist bereit" });
  const buttons = request.getByTestId("message-buttons");
  await expect(buttons).toHaveAttribute("data-state", "open");
  await expect(request.getByTestId("message-button")).toHaveCount(3);
  // Each takes a finger: at least 44 px, also the long label, which wraps instead of leaving the window.
  const boxes = await request
    .getByTestId("message-button")
    .evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().toJSON() as DOMRectReadOnly));
  for (const box of boxes) {
    expect(box.height).toBeGreaterThanOrEqual(TOUCH_PX);
    expect(box.width).toBeGreaterThanOrEqual(TOUCH_PX);
  }
  await expectTouchTargets(buttons);
  await expectNoSidewaysScroll(page);

  await request.getByTestId("message-button").filter({ hasText: "Release" }).tap();
  const outcome = request.getByTestId("message-buttons-outcome");
  await expect(outcome).toHaveAttribute("data-state", "decided");
  await expect(outcome).toContainText("Release");
});

test("on a phone, a tap that closes the suggestions opens no thread", async ({ page }) => {
  await signUpOnPhone(page, newPerson());
  const { space } = await createSpaceOnPhone(page);
  // Enough messages that the first ones stay in sight above the list.
  await postMessages(page, await mainChannel(page, space), ["eins", "zwei", "drei", "vier", "fünf", "sechs", "sieben"]);
  const first = messageAt(page, 1);
  await expect(messageAt(page, 7)).toBeVisible();
  await expect(first).toHaveAttribute("data-starts-thread", "true");
  // Read now: an open thread shows its first message a second time.
  const firstId = (await first.getAttribute("data-message-id")) ?? "";

  await mainInput(page).pressSequentially(":daumen");
  await expect(page.getByTestId("suggestion-sheet")).toBeVisible();
  await first.getByTestId("message-body").tap();
  await expect(page.getByTestId("suggestion-sheet")).toHaveCount(0);
  await expectNoThreadToCome(page, first);
  await first.getByTestId("message-body").tap();
  await expect(thread(page)).toHaveAttribute("data-root-id", firstId);
});

test("on a phone, a tap on a line of text means its message, however wide the finger", async ({
  page,
  newSession,
  browserName,
}) => {
  test.slow();
  const annasPage = await newSession();
  await annasPage.setViewportSize({ width: 1280, height: 900 });
  await signUp(annasPage, newPerson());
  const space = await createSpace(annasPage);
  const main = await mainChannel(annasPage, space);
  await openView(annasPage, "invitations");
  const link = await createInvitationLink(annasPage);
  await signUpOnPhone(page, newPerson());
  await page.goto(link);
  await page.getByTestId("invitation-accept").tap();
  await expectConversation(page, main.name);
  // One line of text each, with a name right above it and the next one right below. The last one forwards the
  // first: there the text stands below the name of who wrote it, and a second line keeps it away from the link below.
  const [first] = await postMessages(annasPage, main, ["eins\nund noch eine Zeile"]);
  await postMessages(page, main, ["zwei"]);
  await postMessages(annasPage, main, ["drei"]);
  await call(page, "POST", `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/messages`, {
    clientId: randomUUID(),
    body: "",
    forward: { messageId: first?.id },
  });
  await expect(messageAt(page, 4).getByTestId("forwarded-author")).toBeVisible();

  // The browser moves a tap onto a control the finger touches as well, the wider the finger, the farther. Only Chromium
  // lets a test say how wide it is.
  const chromium = browserName === "chromium" ? await page.context().newCDPSession(page) : null;
  const tapAt = async (x: number, y: number, radius: number) => {
    if (chromium === null) {
      await page.touchscreen.tap(x, y);
      return;
    }
    const finger = { x, y, radiusX: radius, radiusY: radius };
    await chromium.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [finger] });
    await chromium.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  for (const message of [messageAt(page, 2), messageAt(page, 4)]) {
    const messageId = (await message.getAttribute("data-message-id")) ?? "";
    for (const radius of chromium === null ? [1] : [1, 12, 20]) {
      for (const down of [2, 8, 14, 21]) {
        const line = await message.getByTestId("message-body").boundingBox();
        await tapAt((line?.x ?? 0) + 10, (line?.y ?? 0) + down, radius);
        await expect(thread(page), `${down} px down the line, ${radius} px wide`).toHaveAttribute(
          "data-root-id",
          messageId,
        );
        await expect(profileCard(page)).toHaveCount(0);
        await page.goBack();
        await expect(thread(page)).toHaveCount(0);
        await expectConversation(page, main.name);
      }
    }
  }
});

test("on a phone, a tap on a button that somebody else may choose opens no thread", async ({ page, newSession }) => {
  // Anna at her desk asks for a decision only she may take; Ben sees the message on his phone.
  const annasPage = await newSession();
  await annasPage.setViewportSize({ width: 1280, height: 900 });
  await signUp(annasPage, newPerson());
  const space = await createSpace(annasPage);
  const main = await mainChannel(annasPage, space);
  const annasId = await ownMemberId(annasPage, space);
  await openView(annasPage, "invitations");
  const link = await createInvitationLink(annasPage);
  await signUpOnPhone(page, newPerson());
  await page.goto(link);
  await page.getByTestId("invitation-accept").tap();
  await expectConversation(page, main.name);

  const workflows = `/api/v1/spaces/${main.spaceId}/workflows`;
  const workflow = await call<{ id: string }>(annasPage, "POST", workflows, {
    name: "Freigabe",
    trigger: { kind: "manual" },
    bot: { name: "Deploy-Bot" },
    steps: [
      {
        id: randomUUID(),
        type: "send_buttons",
        key: "decision",
        to: { kind: "run_channel" },
        text: "Das Deployment ist bereit",
        buttons: [{ label: "Release", style: "primary" }],
        choosers: { kind: "members", memberIds: [annasId] },
      },
    ],
  });
  await call(annasPage, "PUT", `${workflows}/${workflow.id}/publication`);
  await call(annasPage, "PUT", `${workflows}/${workflow.id}/channels/${main.id}`);
  await call(annasPage, "POST", `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/workflow-runs`, {
    workflowId: workflow.id,
    clientId: randomUUID(),
  });

  // A disabled button takes no click: the browser gives it to what lies behind it.
  const request = history(page).locator('[data-testid="message"]', { hasText: "Das Deployment ist bereit" });
  await expect(request).toHaveAttribute("data-starts-thread", "true");
  const requestId = (await request.getAttribute("data-message-id")) ?? "";
  const button = request.getByTestId("message-button");
  await expect(button).toBeDisabled();
  await history(page).evaluate((element) =>
    element.addEventListener("click", () => element.setAttribute("data-probe", "tapped"), { once: true }),
  );
  const box = await button.boundingBox();
  await page.touchscreen.tap((box?.x ?? 0) + (box?.width ?? 0) / 2, (box?.y ?? 0) + (box?.height ?? 0) / 2);
  await expect(history(page)).toHaveAttribute("data-probe", "tapped");
  await expectNoThreadToCome(page, request);
  await request.getByTestId("message-body").tap();
  await expect(thread(page)).toHaveAttribute("data-root-id", requestId);
});

test("on a phone, a message is saved with a reminder and done by touch", async ({ page }) => {
  await signUpOnPhone(page, newPerson());
  await createSpaceOnPhone(page);
  const message = await sendByButton(page, "Später ansehen");

  // "Remind me" has its times in place of the menu's list, with a way back to it.
  await message.getByTestId("message-menu").tap();
  const sheet = page.getByTestId("message-menu-content");
  await expect(sheet.getByTestId("message-save")).toBeVisible();
  await expectTouchTargets(sheet);
  await sheet.getByTestId("message-remind").tap();
  await expect(sheet.getByTestId("reminder-option").first()).toBeVisible();
  await expect(sheet.getByTestId("message-save")).toHaveCount(0);
  await expect(sheet.getByTestId("reminder-back")).toBeFocused();
  await expectTouchTargets(sheet);
  await expectNoSidewaysScroll(page);
  await sheet.getByTestId("reminder-back").tap();
  await expect(sheet.getByTestId("message-remind")).toBeFocused();
  await sheet.getByTestId("message-remind").tap();
  await sheet.locator('[data-testid="reminder-option"][data-kind="tomorrow"]').tap();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId("toast-reminder-set")).toBeVisible();
  const mark = message.getByTestId("message-saved");
  await expect(mark).toHaveAttribute("data-due", "false");
  await expect(mark).toHaveAttribute("data-remind-at", /./);

  // The drawer leads to the view; its rows take a finger.
  const drawer = await openDrawer(page);
  await expect(drawer.getByTestId("nav-saved")).toHaveAttribute("data-count", "1");
  await drawer.getByTestId("nav-saved").tap();
  await expect(drawer).toBeHidden();
  const row = page.getByTestId("saved-row");
  await expect(row).toContainText("Später ansehen");
  await expect(row.getByTestId("saved-reminder")).toBeVisible();
  await expectTouchTargets(row);
  await expectNoSidewaysScroll(page);
  await row.getByTestId("saved-done").tap();
  await expect(page.getByTestId("saved-empty")).toBeVisible();
});

test("on a phone, the activity is a page of its own, and its entries lead to their message by touch", async ({
  page,
  newSession,
}) => {
  // Anna at her desk mentions Ben and reacts to his message; he sees both on his phone.
  const annasPage = await newSession();
  await annasPage.setViewportSize({ width: 1280, height: 900 });
  await signUp(annasPage, newPerson());
  const space = await createSpace(annasPage);
  const main = await mainChannel(annasPage, space);
  await openView(annasPage, "invitations");
  const link = await createInvitationLink(annasPage);
  await signUpOnPhone(page, newPerson());
  await page.goto(link);
  await page.getByTestId("invitation-accept").tap();
  await expectConversation(page, main.name);
  const [bens] = await postMessages(page, main, ["Ich bringe den Kuchen mit"]);

  await (await openDrawer(page)).getByTestId("nav-activity").tap();
  await expect(page.getByTestId("navigation-drawer")).toBeHidden();
  await expect(page.getByTestId("activity-empty")).toBeVisible();
  const [mention] = await postMessages(annasPage, main, [`<@${await ownMemberId(page, space)}> schaust du mal?`]);
  const entries = page.getByTestId("activity-entry");
  await expect(entries).toHaveCount(1);
  const reactions = `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/messages/${bens?.id}/reactions`;
  await call(annasPage, "PUT", `${reactions}/${encodeURIComponent("🎉")}`);
  await expect(entries).toHaveCount(2);
  await expectTouchTargets(page.getByTestId("activity"));
  await expectNoSidewaysScroll(page);

  await page.getByTestId("activity-tab-mentions").tap();
  await expect(entries).toHaveCount(1);
  await entries.tap();
  await expectConversation(page, main.name);
  await expect(messageAt(page, mention?.seq ?? 0)).toHaveAttribute("data-anchor", "true");

  // A mention through a group, in a thread he does not follow, counts in the activity alone: the button of the drawer,
  // which has the counter in it, says so.
  const [root] = await postMessages(annasPage, main, ["Wer deckt den Tisch?"]);
  const button = page.getByTestId("conversation").getByTestId("navigation-open");
  await expect.poll(async () => (await readState(page, main)).lastReadSeq).toBe(root?.seq);
  await expect(button).toHaveAttribute("data-waiting", "false");
  const kitchen = await createGroup(annasPage, main.spaceId, "kueche", "Küche");
  await addToGroup(annasPage, kitchen, await ownMemberId(page, space));
  await postReply(annasPage, main, root as Message, `<@&${kitchen.id}> ihr?`);
  await expect(button).toHaveAttribute("data-waiting", "true");
  await expect(button).toHaveAttribute("aria-label", /, 1 Erwähnung$/);

  // Muted on another device while the activity is open: it is empty, and nothing waits any more, until the conversation is
  // no longer muted.
  await (await openDrawer(page)).getByTestId("nav-activity").tap();
  await expect(page.getByTestId("navigation-drawer")).toBeHidden();
  await expect(entries).toHaveCount(3);
  const inActivity = page.getByTestId("activity").getByTestId("navigation-open");
  await expect(inActivity).toHaveAttribute("data-waiting", "true");
  const level = `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/notification-level`;
  await call(page, "PUT", level, { level: "muted" });
  await expect(page.getByTestId("activity-empty")).toBeVisible();
  await expect(inActivity).toHaveAttribute("data-waiting", "false");
  await call(page, "PUT", level, { level: "mentions" });
  await expect(entries).toHaveCount(3);
  await expect(inActivity).toHaveAttribute("data-waiting", "true");
});

test("on a phone, the direct messages are a page of its own; a conversation opens over it, and back leads there again", async ({
  page,
  newSession,
}) => {
  // Anna at her desk writes to Ben, who reads it on his phone.
  const annasPage = await newSession();
  await annasPage.setViewportSize({ width: 1280, height: 900 });
  const anna = newPerson();
  await signUp(annasPage, anna);
  const space = await createSpace(annasPage);
  const main = await mainChannel(annasPage, space);
  await openView(annasPage, "invitations");
  const link = await createInvitationLink(annasPage);
  await signUpOnPhone(page, newPerson());
  await page.goto(link);
  await page.getByTestId("invitation-accept").tap();
  await expectConversation(page, main.name);
  const direct = await openDirect(annasPage, space, [await ownMemberId(page, space)]);
  await postMessages(annasPage, direct, ["Kommst du?"]);

  const entry = (await openDrawer(page)).getByTestId("nav-directs");
  await expect(entry).toHaveAttribute("data-unread", "1");
  await entry.tap();
  await expect(page.getByTestId("navigation-drawer")).toBeHidden();
  const view = page.getByTestId("directs");
  await expect(view).toBeVisible();
  // The list is not in the drawer as well: there stands the sidebar.
  await expect((await openDrawer(page)).getByTestId("space-sidebar")).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId("navigation-drawer")).toBeHidden();
  await expectLayersClosed(page);
  const entries = page.getByTestId("directs-entry");
  await expect(entries).toHaveCount(2);
  await expect(entries.first()).toHaveAttribute("data-unread", "1");
  await expect(entries.first().getByTestId("directs-text")).toHaveText("Kommst du?");
  await expectTouchTargets(view);
  await expectNoSidewaysScroll(page);

  await page.getByTestId("directs-unread-only").tap();
  await expect(entries).toHaveCount(1);
  await entries.tap();
  await expectConversation(page, anna.name);
  // Nobody calls up the keyboard of a phone by opening a conversation.
  await expect(mainInput(page)).not.toBeFocused();
  await expect.poll(() => readState(page, direct)).toEqual({ lastReadSeq: 1, unreadCount: 0 });
  await page.goBack();
  await expect(view).toBeVisible();
  await expect(page.getByTestId("directs-unread-only")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("directs-empty")).toBeVisible();
  await page.getByTestId("directs-unread-only").tap();
  await expect(entries).toHaveCount(2);
  await expect(entries.first()).toHaveAttribute("data-unread", "0");

  // A name nobody has leads to a new direct message.
  await page.getByTestId("directs-search").fill("Niemand");
  await expect(page.getByTestId("directs-no-match")).toBeVisible();
  await expectTouchTargets(view);
  await page.getByTestId("directs-no-match-new").tap();
  await expect(page.getByTestId("new-direct-dialog")).toBeVisible();
});

test("on a phone, the mark of a direct message stands between its text and the menu button, and the menu names who has seen it", async ({
  page,
  newSession,
}) => {
  // Three people sign up, which alone takes most of a minute on a busy machine.
  test.slow();
  // Anna at her desk and a third person; Ben writes on his phone to both.
  const annasPage = await newSession();
  await annasPage.setViewportSize({ width: 1280, height: 900 });
  const anna = newPerson();
  await signUp(annasPage, anna);
  const space = await createSpace(annasPage);
  const main = await mainChannel(annasPage, space);
  const carlasPage = await newSession();
  await carlasPage.setViewportSize({ width: 1280, height: 900 });
  await signUp(carlasPage, newPerson());
  await addMember(annasPage, carlasPage, space);
  await openView(annasPage, "invitations");
  const link = await createInvitationLink(annasPage);
  await signUpOnPhone(page, newPerson());
  await page.goto(link);
  await page.getByTestId("invitation-accept").tap();
  await expectConversation(page, main.name);
  const group = await openDirect(page, space, [
    await ownMemberId(annasPage, space),
    await ownMemberId(carlasPage, space),
  ]);
  await page.goto(`/s/${space.slug}/c/${group.id}`);
  const message = await sendByButton(page, "Wort ".repeat(40).trim());
  const mark = message.getByTestId("message-seen-mark");
  await expect(mark).toHaveAttribute("data-kind", "sent");

  const box = async (locator: Locator) => (await locator.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };
  const [text, place, menu] = [
    await box(message.getByTestId("message-body")),
    await box(mark),
    await box(message.getByTestId("message-menu")),
  ];
  expect(place.width).toBeGreaterThan(0);
  expect(place.x).toBeGreaterThanOrEqual(text.x + text.width);
  expect(place.x + place.width).toBeLessThanOrEqual(menu.x);
  await expectNoSidewaysScroll(page);

  await annasPage.goto(`/s/${space.slug}/c/${group.id}`);
  await longPress(page, message.getByTestId("message-body"));
  await page.getByTestId("message-show-seen").tap();
  const dialog = page.getByTestId("seen-dialog");
  await expect(dialog.getByTestId("seen-member-name")).toHaveText([anna.name]);
  await expectNoSidewaysScroll(page);
  await page.goBack();
  await expect(dialog).toBeHidden();
  await expect(mark).toHaveAttribute("data-kind", "sent");
  await carlasPage.goto(`/s/${space.slug}/c/${group.id}`);
  await expect(mark).toHaveAttribute("data-kind", "everybody");
});

test("on a phone, a status is set from the drawer and read with a tap", async ({ page }) => {
  await signUpOnPhone(page, newPerson());
  await createSpaceOnPhone(page);
  const message = await sendByButton(page, "Bin gleich da");
  await expect(statusIn(message)).toHaveCount(0);

  const drawer = await openDrawer(page);
  await drawer.getByTestId("own-status").tap();
  await expectTouchTargets(page.getByTestId("own-status-menu"));
  await page.getByTestId("own-status-set").tap();
  const dialog = page.getByTestId("custom-status-dialog");
  await expect(dialog).toBeVisible();
  await statusOffer(dialog, "Krank").tap();
  await expect(dialog.getByTestId("custom-status-end")).toHaveValue("today");
  // With a time of one's own it is at its longest.
  await dialog.getByTestId("custom-status-end").selectOption("custom");
  await expect(dialog.getByTestId("schedule-date")).toBeVisible();
  await expectNoSidewaysScroll(page);
  // The dialog lies outside the app shell and scrolls by itself: nothing in it is wider than it.
  expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  await expectTouchTargets(dialog);
  await dialog.getByTestId("custom-status-end").selectOption("today");
  await dialog.getByTestId("custom-status-submit").tap();
  await expect(dialog).toHaveCount(0);
  await expect(drawer).toHaveCount(0);
  await expectLayersClosed(page);

  // A finger knows no hover: the tap opens what the emoji stands for, and no thread. A tap elsewhere closes it.
  await expect(statusIn(message)).toHaveAttribute("data-text", "Krank");
  await statusIn(message).tap();
  const details = page.getByTestId("custom-status-details");
  await expect(details).toContainText("Krank");
  await expect(details).toContainText("Bis ");
  await expect(thread(page)).toHaveCount(0);
  await page.getByTestId("conversation-name").tap();
  await expect(details).toHaveCount(0);
});

test("on a phone, a name opens the profile card as a sheet, whose buttons take a finger", async ({
  page,
  newSession,
}) => {
  // Anna at her desk writes to Ben, who is on his phone.
  const annasPage = await newSession();
  await annasPage.setViewportSize({ width: 1280, height: 900 });
  const anna = newPerson();
  await signUp(annasPage, anna);
  const space = await createSpace(annasPage);
  const main = await mainChannel(annasPage, space);
  const annasId = await ownMemberId(annasPage, space);
  await setOwnCard(annasPage, main.spaceId, annasId, { title: "Design, Team Apollo", phone: "+49 170 1234567" });
  await postMessages(annasPage, main, ["Schau mal"]);
  await openView(annasPage, "invitations");
  const link = await createInvitationLink(annasPage);
  await signUpOnPhone(page, newPerson());
  await page.goto(link);
  await page.getByTestId("invitation-accept").tap();
  await expectConversation(page, main.name);
  const message = messageAt(page, 1);

  // A tap on the text right below the name means the message, though WebKit moves its click onto the name.
  await message.getByTestId("message-body").tap();
  await expect(thread(page)).toBeVisible();
  await expect(profileCard(page)).toHaveCount(0);
  await page.goBack();
  await expect(thread(page)).toHaveCount(0);

  // A tap on the name opens the card and not the thread of the message.
  await message.getByTestId("message-author").tap();
  const card = await expectProfileCard(page, annasId);
  await expect(thread(page)).toHaveCount(0);
  await expect(card).toHaveAttribute("data-side", "bottom");
  await expect(card.getByTestId("profile-phone")).toContainText("+49 170 1234567");
  await expectTouchTargets(card);
  await expectNoSidewaysScroll(page);
  await expectNoSidewaysScroll(page, "profile-card");

  // Holding the number, to copy it, does not reach the message the card opened from, whose menu a long press opens.
  const number = card.getByTestId("profile-phone");
  const held = await number.boundingBox();
  const point = { pointerType: "touch", isPrimary: true, clientX: (held?.x ?? 0) + 10, clientY: (held?.y ?? 0) + 10 };
  await number.dispatchEvent("pointerdown", point);
  await page.waitForTimeout(LONG_PRESS_MS);
  await number.dispatchEvent("pointerup", point);
  await expect(page.getByTestId("message-menu-content")).toHaveCount(0);
  await expect(card).toBeVisible();

  // Back closes it, as every layer; the picture opens it again.
  await expectLayerEntry(page);
  await page.goBack();
  await expect(profileCard(page)).toHaveCount(0);
  await expect(message).toBeVisible();
  await message.getByTestId("open-profile-picture").tap();
  await expectProfileCard(page, annasId);

  // The name goes into the composer, and the sheet leaves no entry behind.
  await profileCard(page).getByTestId("profile-mention").tap();
  await expect(profileCard(page)).toHaveCount(0);
  await expectField(mainInput(page)).toHaveValue(`@${anna.name} `);
  await expectLayersClosed(page);

  // Out of the sheet into the direct message; from there, back leads to the channel.
  await message.getByTestId("message-author").tap();
  await (await expectProfileCard(page, annasId)).getByTestId("profile-message").tap();
  await expect(page.getByTestId("conversation-name")).toHaveText(anna.name);
  await expect(profileCard(page)).toHaveCount(0);
  await page.goBack();
  await expect(message).toBeVisible();
});

test("on a phone, the second step of the sign-in takes a finger", async ({ page, guard }) => {
  guard.allowSignedOut();
  for (const step of ["passkey", "code"]) {
    await page.goto(`/sign-in/${step}?factors=both`);
    const form = page.getByTestId(`sign-in-${step}-form`);
    await expect(form).toBeVisible();
    await expectTouchTargets(form);
    await expectNoSidewaysScroll(page);
    // The links lie close together: each takes a finger over the whole 44 px, not covered by the next one's area.
    for (const link of await form.getByRole("link").all()) {
      expect(await reachableHeight(link)).toBeGreaterThanOrEqual(43.5);
    }
  }
});

test("on a phone, the dialog of a form fits the window, takes a finger and sends by touch", async ({ page }) => {
  const anna = newPerson();
  await signUpOnPhone(page, anna);
  const { space } = await createSpaceOnPhone(page);
  const main = await mainChannel(page, space);
  const workflows = `/api/v1/spaces/${main.spaceId}/workflows`;
  const workflow = await call<{ id: string }>(page, "POST", workflows, {
    name: "Urlaubsantrag",
    trigger: { kind: "manual" },
    bot: { name: "Antrags-Bot" },
    steps: [
      { id: randomUUID(), type: "send_message", to: { kind: "run_channel" }, text: "Neuer Antrag" },
      {
        id: randomUUID(),
        type: "form",
        key: "leave",
        title: "Urlaub beantragen",
        intro: "Bitte vor dem Monatsende einreichen.",
        to: { kind: "run_channel" },
        fields: [
          { key: "from", label: "Erster Tag", type: "date", required: true },
          { key: "kind", label: "Art", type: "select", options: ["Erholung", "Sonderurlaub"], required: true },
          { key: "note", label: "Anmerkung für die Vertretung, die etwas länger ausfallen darf", type: "long_text" },
          { key: "agreed", label: "Mit dem Team abgesprochen", type: "checkbox" },
        ],
      },
    ],
  });
  await call(page, "PUT", `${workflows}/${workflow.id}/publication`);
  await call(page, "PUT", `${workflows}/${workflow.id}/channels/${main.id}`);
  await call(page, "POST", `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/workflow-runs`, {
    workflowId: workflow.id,
    clientId: randomUUID(),
  });

  const request = history(page).locator('[data-testid="message"]', { hasText: "Urlaub beantragen" });
  await expect(request.getByTestId("message-buttons")).toHaveAttribute("data-kind", "form");
  await request.getByTestId("message-button").tap();
  const dialog = page.getByTestId("message-form-dialog");
  await expect(dialog.getByTestId("form-answer-from-input")).toBeVisible();
  await expectNoSidewaysScroll(page);
  // The dialog lies outside the app shell and scrolls by itself: nothing in it is wider than it.
  expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  await expectTouchTargets(dialog);

  await dialog.getByTestId("form-answer-from-input").fill("2026-12-24");
  await dialog.getByTestId("form-answer-kind-input").selectOption("Erholung");
  await dialog.getByTestId("form-answer-agreed-input").tap();
  await dialog.getByTestId("form-answers-submit").tap();
  await expect(page.getByTestId("toast-form-sent")).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(request.getByTestId("message-buttons-outcome")).toHaveAttribute("data-state", "decided");
});

test("on a phone, a message is forwarded with a finger: the dialog and the copy fit the window", async ({ page }) => {
  await signUpOnPhone(page, newPerson());
  const { space } = await createSpaceOnPhone(page);
  const main = await mainChannel(page, space);
  // An open page would load its lists again for the new channel, and WebKit reports as errors what goto cuts off.
  await page.goto("about:blank");
  const secret = await createChannel(page, space, "vertragsverhandlungen", { private: true });
  const long = `Der Entwurf liegt unter https://example.com/${"entwurf-".repeat(12)}1`;
  const [original] = await postMessages(page, secret, [long]);
  await page.goto(`/s/${space.slug}/c/${secret.id}`);
  await longPress(page, messageAt(page, 1).getByTestId("message-body"));
  await page.getByTestId("message-forward").tap();

  const dialog = page.getByTestId("forward-dialog");
  await expect(dialog.getByTestId("forward-target").first()).toBeVisible();
  await expectNoSidewaysScroll(page);
  await expectTouchTargets(dialog);
  await dialog.locator(`[data-testid="forward-target"][data-name="${main.name}"]`).tap();
  await expect(dialog.getByTestId("forward-warning")).toBeVisible();
  await expectNoSidewaysScroll(page);
  expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  await expectTouchTargets(dialog);
  await dialog.getByTestId("forward-comment").fill("Bitte ansehen");
  await dialog.getByTestId("forward-send").tap();
  await expect(dialog).toBeHidden();

  await page.goto(`/s/${space.slug}/c/${main.id}`);
  const block = messageAt(page, 1).getByTestId("forwarded");
  await expect(block.getByTestId("message-body")).toContainText("Der Entwurf liegt unter");
  await expect(block.getByTestId("forwarded-origin")).toHaveText("aus #vertragsverhandlungen");
  await expectNoSidewaysScroll(page);
  await expectTouchTargets(block);
  await block.getByTestId("forwarded-origin").tap();
  await expect(page).toHaveURL(new RegExp(`/c/${secret.id}/m/${original?.id}`));
});

test("on a phone, the composer is one line high until someone writes in it, and holding Send sends later", async ({
  page,
}) => {
  await signUpOnPhone(page, newPerson());
  await createSpaceOnPhone(page);
  const composer = mainComposer(page);
  const box = composer.getByTestId("composer-box");
  const input = mainInput(page);
  const send = composer.getByTestId("composer-send");
  const rich = projectComposer() === "rich";
  await expect(input).toHaveAttribute("data-field", rich ? "rich" : "text");

  // At rest: the paper clip, the field and Send in one line.
  await expect(composer).toHaveAttribute("data-active", "false");
  const buttons = box.getByRole("button");
  await expect(buttons).toHaveCount(2);
  await expect(composer.getByTestId("composer-attach")).toBeVisible();
  await expect(send).toBeVisible();
  const rest = (await box.boundingBox())?.height ?? 0;
  expect(rest).toBeLessThanOrEqual(56);

  // Writing: the field has the whole width with the flag at its end, the other buttons a row below it.
  await input.tap();
  await expect(composer).toHaveAttribute("data-active", "true");
  await expect(composer.getByTestId("composer-emoji")).toBeVisible();
  const field = await input.boundingBox();
  const flag = await composer.getByTestId("composer-priority").boundingBox();
  const row = await composer.getByTestId("composer-attach").boundingBox();
  const outer = await box.boundingBox();
  expect(field?.height).toBeLessThanOrEqual(48);
  expect((field?.width ?? 0) + (flag?.width ?? 0)).toBeGreaterThan((outer?.width ?? 0) - 16);
  expect(row?.y).toBeGreaterThanOrEqual((field?.y ?? 0) + (field?.height ?? 0));
  await expectTouchTargets(box);
  await expectNoSidewaysScroll(page);

  if (rich) {
    // The toolbar opens through its button, and the keyboard stays open meanwhile.
    const toolbar = composer.getByTestId("composer-toolbar");
    const formatting = composer.getByTestId("composer-formatting");
    await expect(toolbar).toBeHidden();
    await expect(formatting).toHaveAttribute("aria-expanded", "false");
    await formatting.tap();
    await expect(toolbar).toBeVisible();
    await expect(input).toBeFocused();
    await expectTouchTargets(box);
    await expectNoSidewaysScroll(page);
    await formatting.tap();
    await expect(toolbar).toBeHidden();
    // The shortcut for a link needs the toolbar, where its dialog opens. "ControlOrMeta" goes by the system the test runs
    // on, the application by what the browser says: an iPhone has the keys of a Mac on Linux, too.
    const mac = await page.evaluate(() => /mac/i.test(`${navigator.platform} ${navigator.userAgent}`));
    await input.press(`${mac ? "Meta" : "Control"}+Shift+U`);
    await expect(page.getByTestId("format-link-input")).toBeFocused();
    await expect(toolbar).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(input).toBeFocused();
    await formatting.tap();
  } else {
    await expect(composer.getByTestId("composer-formatting")).toHaveCount(0);
    await expect(composer.getByTestId("composer-mode")).toBeVisible();
  }

  // Send keeps focus in the field, and with it the keyboard for the next message.
  await sendByButton(page, "Gleich");
  await expect(input).toBeFocused();
  await expect(composer).toHaveAttribute("data-active", "true");

  // A finger held on Send offers to send later; lifting it sends nothing.
  await input.fill("Später");
  await longPress(page, send, "composer-send-later-content");
  await expectTouchTargets(page.getByTestId("composer-send-later-content"));
  await page.locator('[data-testid="send-later-option"][data-kind="inOneHour"]').tap();
  await expect(page.getByTestId("toast-scheduled")).toBeVisible();
  await expectField(input).toHaveValue("");
  await expect(history(page).getByTestId("message")).toHaveCount(1);

  // A draft goes back to one line with its first line in view, once the person leaves the field.
  await input.fill("Eins\nZwei\nDrei");
  await input.blur();
  await expect(composer).toHaveAttribute("data-active", "false");
  expect((await box.boundingBox())?.height).toBe(rest);
  await expectField(input).toHaveValue("Eins\nZwei\nDrei");
  // Sent from there, it takes no focus: the on-screen keyboard stays closed.
  await send.tap();
  await expect(history(page).getByTestId("message")).toHaveCount(2);
  await expectField(input).toHaveValue("");
  await expect(input).not.toBeFocused();
  await expect(composer).toHaveAttribute("data-active", "false");

  // Neither does a file, though the paper clip still has focus.
  await composer.getByTestId("composer-attach").focus();
  await attach(page, [textFile("notiz.txt", "Eine Notiz")]);
  await expect(pending(page, "notiz.txt")).toBeVisible();
  await expect(send).toBeEnabled();
  await send.tap();
  await expect(history(page).getByTestId("message")).toHaveCount(3);
  await expect(input).not.toBeFocused();
  await expect(composer).toHaveAttribute("data-active", "false");
});

test("on a phone, links scroll in their row and the files open from the conversation's menu, by touch", async ({
  page,
}) => {
  await signUpOnPhone(page, newPerson());
  const { space, mainName } = await createSpaceOnPhone(page);
  const main = await mainChannel(page, space);
  for (const title of ["Handbuch", "Wiki der Entwicklung", "Kalender", "Dienstplan"]) {
    await addLink(page, main, title, "📘");
  }
  await expectLinks(page, ["Handbuch", "Wiki der Entwicklung", "Kalender", "Dienstplan"]);
  const row = page.getByTestId("links");
  await expectTouchTargets(row);
  // The row scrolls by itself, the page does not; "Add link" stays in view.
  expect(await page.getByTestId("link-list").evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(
    0,
  );
  await expect(page.getByTestId("link-add")).toBeInViewport({ ratio: 1 });
  // Without a pointer that hovers, a link's menu always stands beside it.
  await linkEntry(page, "Handbuch").getByTestId("link-menu").tap();
  await page.getByTestId("link-move-right").tap();
  await expectLinks(page, ["Wiki der Entwicklung", "Handbuch", "Kalender", "Dienstplan"]);

  await attach(page, [textFile("Notizen.txt", "Montag\n")]);
  await expect(pending(page, "Notizen.txt")).toHaveAttribute("data-status", "ready");
  await sendByButton(page, "Hier");
  // The header has no room for another button: the menu opens the files, over the conversation.
  await expect(page.getByTestId("conversation-files")).toHaveCount(0);
  await page.getByTestId("conversation-menu").tap();
  await page.getByTestId("conversation-menu-files").tap();
  await expect(page.getByTestId("conversation")).toHaveAttribute("data-covered", "true");
  await expectFiles(page, ["Notizen.txt"]);
  await expectTouchTargets(page.getByTestId("files"));
  // Beneath the column, the links reach past the window inside their row.
  await expectNoSidewaysScroll(page, "files");
  // "Show message" makes room for the message.
  await fileRow(page, "Notizen.txt").getByTestId("file-message").tap();
  await expect(page.getByTestId("files")).toHaveCount(0);
  await expectConversation(page, mainName);
  await expect(messageAt(page, 1)).toHaveAttribute("data-anchor", "true");
});

test("on a phone, one of two shared screens is large, and a tap swaps them", async ({
  page,
  newSession,
  browserName,
}) => {
  test.skip(browserName === "webkit", "livekit-client sends nothing in Playwright's WebKit, not even a microphone");
  test.slow();
  const atComputer = async () => {
    const own = await newSession();
    await own.setViewportSize({ width: 1280, height: 900 });
    return own;
  };
  const annasPage = await atComputer();
  const [{ space, main, bensPage }] = await Promise.all([
    spaceWithTwo(annasPage, atComputer),
    signUpOnPhone(page, newPerson()),
  ]);
  await openView(annasPage, "invitations");
  await page.goto(await createInvitationLink(annasPage));
  await page.getByTestId("invitation-accept").tap();
  await expectConversation(page, main.name);
  await fakePicker(annasPage, "Anna");
  await fakePicker(bensPage, "Ben");
  await Promise.all([page, annasPage, bensPage].map(silentMicrophone));
  await Promise.all([annasPage.goto(`/s/${space.slug}/c/${main.id}`), bensPage.reload(), page.reload()]);
  const [annasId, bensId] = await Promise.all([ownMemberId(annasPage, space), ownMemberId(bensPage, space)]);
  await callOf(annasPage, bensPage);
  await page.getByTestId("call-join").tap();
  await expectLive(page);
  await annasPage.getByTestId("call-screen").click();
  await expect(screenOf(page, annasId)).toBeVisible(MEDIA);
  await bensPage.getByTestId("call-screen").click();
  await expect(screenOf(page, bensId)).toHaveAttribute("data-size", "small", MEDIA);
  await expect(screenOf(page, annasId)).toHaveAttribute("data-size", "large");
  await expectAccessible(page, '[data-testid="call-stage"]');

  const size = (memberId: string) => screenOf(page, memberId).getByTestId("call-screen-size");
  await size(bensId).tap();
  await expect(screenOf(page, bensId)).toHaveAttribute("data-size", "large");
  await expect(screenOf(page, annasId)).toHaveAttribute("data-size", "small");
  await size(bensId).tap();
  await expect(screenOf(page, annasId)).toHaveAttribute("data-size", "large");
  // The buttons take a finger, also on the small screen.
  const button = await screenOf(page, bensId).getByTestId("call-screen-fullscreen").boundingBox();
  expect(Math.min(button?.width ?? 0, button?.height ?? 0)).toBeGreaterThanOrEqual(44);
  // The phone shows no screen of its own, and the call fits the window.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("on a phone, a shared screen is watched with a tap, and there is no button to share one", async ({
  page,
  newSession,
  browserName,
}) => {
  test.skip(browserName === "webkit", "livekit-client sends nothing in Playwright's WebKit, not even a microphone");
  test.slow();
  const atComputer = async () => {
    const own = await newSession();
    await own.setViewportSize({ width: 1280, height: 900 });
    return own;
  };
  const annasPage = await atComputer();
  const [{ space, main }] = await Promise.all([spaceWithTwo(annasPage, atComputer), signUpOnPhone(page, newPerson())]);
  await openView(annasPage, "invitations");
  await page.goto(await createInvitationLink(annasPage));
  await page.getByTestId("invitation-accept").tap();
  await expectConversation(page, main.name);
  await fakePicker(annasPage, "Anna");
  await watchDevices(page);
  // No browser of a phone can share its screen; the emulated one here could.
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, "getDisplayMedia", { value: undefined });
  });
  await Promise.all([annasPage.goto(`/s/${space.slug}/c/${main.id}`), page.reload()]);
  await annasPage.getByTestId("call-share").click();
  await expectLive(annasPage);

  const watch = page.getByTestId("call-join");
  await expect(watch).toHaveText("Ansehen");
  await expect(page.getByTestId("call-start")).toBeVisible();
  await expect(page.getByTestId("call-share")).toHaveCount(0);
  await watch.tap();
  await expectLive(page);
  await expect(screenOf(page, await ownMemberId(annasPage, space))).toBeVisible(MEDIA);
  await expect(page.getByTestId("call-screen")).toHaveCount(0);
  expect(await usedDevices(page)).toEqual([]);
});
