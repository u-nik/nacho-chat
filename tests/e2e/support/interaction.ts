import { expect, type Locator, type Page } from "@playwright/test";
import { clickOnMessage, history } from "./chat.ts";
import { expectField } from "./composer.ts";

/** The column with the open thread. */
export function thread(page: Page): Locator {
  return page.getByTestId("thread");
}

/**
 * The message at this position of the history. If a thread is open, a reply there carries this number too: replies
 * count from the start in each thread.
 */
export function inHistory(page: Page, seq: number): Locator {
  return history(page).locator(`[data-testid="message"][data-seq="${seq}"]`);
}

/** The reply at this position of the open thread. */
export function replyAt(page: Page, seq: number): Locator {
  return thread(page).getByTestId("thread-replies").locator(`[data-testid="message"][data-seq="${seq}"]`);
}

/** The composer of the conversation, even when a thread with its own composer is open next to it. */
export function mainInput(page: Page): Locator {
  return page.locator('[data-testid="composer"][data-thread="false"]').getByTestId("composer-input");
}

/** The composer of the open thread. */
export function threadInput(page: Page): Locator {
  return thread(page).getByTestId("composer-input");
}

/** Opens the thread of a message in the history through the button on it. */
export async function openThread(page: Page, message: Locator): Promise<void> {
  const id = await message.getAttribute("data-message-id");
  await clickOnMessage(message, "message-thread");
  await expect(thread(page)).toHaveAttribute("data-root-id", id ?? "");
  await expect(thread(page).getByTestId("thread-scroller")).toHaveAttribute("data-at-end", "true");
}

/**
 * Replies in the open thread and returns the reply as soon as the server has confirmed it. Assumes that the thread is
 * loaded up to its end and nobody else is replying there right now.
 */
export async function replyInThread(page: Page, text: string): Promise<Locator> {
  const before = Number(await thread(page).getByTestId("thread-scroller").getAttribute("data-last-seq"));
  await threadInput(page).fill(text);
  await threadInput(page).press("Enter");
  await expectField(threadInput(page)).toHaveValue("");
  const reply = replyAt(page, before + 1);
  await expect(reply).toHaveAttribute("data-own", "true");
  await expect(thread(page).getByTestId("outgoing-message")).toHaveCount(0);
  return reply;
}

/**
 * The choice in the open thread to send the next reply to the conversation as well. It shows while somebody writes there,
 * and at rest only while it is ticked.
 */
export function alsoChoice(page: Page): Locator {
  return thread(page).getByTestId("composer-also");
}

/** Replies in the open thread like `replyInThread`, and sends the reply to the conversation as well. */
export async function replyToBoth(page: Page, text: string): Promise<Locator> {
  await threadInput(page).click();
  await alsoChoice(page).click();
  await expect(alsoChoice(page)).toHaveAttribute("data-state", "checked");
  const reply = await replyInThread(page, text);
  await expect(reply).toHaveAttribute("data-also-sent", "true");
  // The choice holds for one reply: the next one makes it anew.
  await expect(alsoChoice(page)).toHaveAttribute("data-state", "unchecked");
  return reply;
}

/** Holds the mouse on Send of this composer until "Send later" opens, and returns the menu. */
export async function holdSend(page: Page, composer: Locator): Promise<Locator> {
  await composer.getByTestId("composer-send").hover();
  await page.mouse.down();
  const menu = page.getByTestId("composer-send-later-content");
  await expect(menu).toBeVisible();
  await page.mouse.up();
  return menu;
}

/** Searches in the open emoji picker and picks the emoji from the results. */
export async function pickEmoji(page: Page, query: string, emoji: string): Promise<void> {
  const picker = page.getByTestId("emoji-picker");
  await picker.getByTestId("emoji-search").fill(query);
  await picker.locator(`[data-testid="emoji-option"][data-emoji="${emoji}"]`).click();
  await expect(picker).toBeHidden();
}

/** An emoji the open picker offers, in the skin tone it is shown in. */
export function emojiOption(page: Page, emoji: string): Locator {
  return page.getByTestId("emoji-picker").locator(`[data-testid="emoji-option"][data-emoji="${emoji}"]`);
}

/** Chooses the preferred skin tone in the header of the open emoji picker and waits until it is saved. */
export async function chooseSkinTone(page: Page, tone: string): Promise<void> {
  const control = page.getByTestId("emoji-picker").getByTestId("emoji-skin-tone");
  await control.click();
  await page.locator(`[data-testid="emoji-skin-tone-option"][data-tone="${tone}"]`).click();
  await expect(control).toHaveAttribute("data-tone", tone);
}

/**
 * Waits until the page has done what it put off at this moment: the effects of the last render and the timers they
 * set. A layer that closes hands focus on that way; only afterwards does a test see where focus stays.
 */
export async function afterDeferredWork(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 0)));
      }),
  );
}

/** Reacts to a message through the emoji picker on it. */
export async function react(page: Page, message: Locator, query: string, emoji: string): Promise<void> {
  await clickOnMessage(message, "message-react");
  await pickEmoji(page, query, emoji);
}

/** The reaction with this emoji below a message. */
export function reaction(message: Locator, emoji: string): Locator {
  return message.locator(`[data-testid="reaction"][data-emoji="${emoji}"]`);
}

/** An entry of the suggestion list above the composer, found by what it stands for (such as `member:<ID>`). */
export function suggestion(page: Page, key: string): Locator {
  return page.locator(`[data-testid="suggestion"][data-key=${JSON.stringify(key)}]`);
}

/** The indicator of whether a member is present right now, within an area of the page. */
export function presence(scope: Page | Locator, memberId: string): Locator {
  return scope.locator(`[data-testid="presence"][data-member-id="${memberId}"]`);
}

/** A shortcut in the "Keyboard shortcuts" dialog. */
export function shortcut(page: Page, id: string): Locator {
  return page.locator(`[data-testid="shortcut"][data-id=${JSON.stringify(id)}]`);
}

/** A target in the quick switcher, found by its kind and the name it is listed under there. */
export function switcherItem(page: Page, kind: "conversation" | "channel" | "member" | "space", name: string): Locator {
  return page.locator(`[data-testid="switcher-item"][data-kind="${kind}"][data-name=${JSON.stringify(name)}]`);
}
