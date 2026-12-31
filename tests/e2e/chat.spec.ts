import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import {
  apiError,
  confirmAlert,
  controlEvents,
  conversationUrl,
  countReads,
  createSpace,
  expectInSpace,
  expectShell,
  type HeldMessages,
  holdMessages,
  holdReads,
  holdResponses,
  loseEvents,
  muteEvents,
  openView,
  railItem,
  signUp,
} from "./support/app.ts";
import {
  addToChannel,
  archiveChannel,
  bodies,
  bodyAt,
  call,
  type Conversation,
  conversationLink,
  createChannel,
  deleteChannel,
  editMessage,
  expectConversation,
  fillWith,
  history,
  joinChannel,
  mainChannel,
  messageAt,
  numbered,
  openConversation,
  openDirect,
  openMessageMenu,
  ownMemberId,
  postMessages,
  postUntilAtEdge,
  railUnread,
  readState,
  rowOf,
  sendMessage,
  spaceWithTwo,
  storedMessages,
} from "./support/chat.ts";
import { expectField, writeMarkdown } from "./support/composer.ts";
import { attach, pending, textFile } from "./support/files.ts";
import { expect, test } from "./support/fixtures.ts";
import { react, reaction } from "./support/interaction.ts";
import { newPerson } from "./support/sign-in.ts";
import { unique } from "./support/unique.ts";

// The person's own conversations in a space.
const CONVERSATION_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations$/;
// The messages of a conversation, a single message, a single conversation, and the read state in it.
const MESSAGE_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/messages$/;
const MESSAGE_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/messages\/[^/]+$/;
const CONVERSATION_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+$/;
const READ_STATE_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/read-state$/;
const UNREAD_PATH = /^\/api\/v1\/account\/unread$/;

/** Sends through the API and waits until the pages show the last of the messages. */
async function postAndShow(author: Page, conversation: Conversation, texts: string[], ...views: Page[]): Promise<void> {
  const posted = await postMessages(author, conversation, texts);
  const last = posted.at(-1);
  if (last === undefined) {
    return;
  }
  for (const view of views) {
    await expect(bodyAt(view, last.seq)).toHaveText(last.body);
  }
}

/**
 * Takes the focus away from the window or gives it back. Playwright treats every window as the one in front; the test
 * therefore changes the answer the page queries and tells the page about the change.
 */
async function setFocused(page: Page, focused: boolean): Promise<void> {
  await page.evaluate((value) => {
    Object.defineProperty(document, "hasFocus", { configurable: true, value: () => value });
    window.dispatchEvent(new Event(value ? "focus" : "blur"));
  }, focused);
}

/** The positions of the messages currently in the document, in their order there. */
async function shownSeqs(page: Page): Promise<number[]> {
  return page.getByTestId("message").evaluateAll((nodes) => nodes.map((node) => Number(node.getAttribute("data-seq"))));
}

// What the web client keeps of a history at most: 20 pages of 50 messages (apps/web/src/constants/chat.ts).
const HISTORY_PAGE = 50;
const HISTORY_KEPT = 20 * HISTORY_PAGE;
// One turn of the wheel in the long history. Less than the rows before which the page loads more are high: a turn never
// runs into the edge of what is loaded.
const WHEEL_STEP = 240;

/** What the page holds of the open history and where the messages stand that are completely in view. */
interface HistoryView {
  /** The first and the last message the page holds. */
  first: number;
  last: number;
  /** This many messages are in the document. */
  rendered: number;
  /** The height of the view. */
  height: number;
  /** The messages in view from top to bottom, with their distance from the top of the view. */
  shown: { seq: number; y: number }[];
}

async function historyView(page: Page): Promise<HistoryView> {
  return history(page).evaluate((section) => {
    const box = section.querySelector('[data-testid="history-scroller"]')?.getBoundingClientRect();
    if (box === undefined) {
      throw new Error("the history has no scroller");
    }
    const messages = [...section.querySelectorAll('[data-testid="message"]')];
    const shown: { seq: number; y: number }[] = [];
    for (const message of messages) {
      const rect = message.getBoundingClientRect();
      if (rect.top >= box.top && rect.bottom <= box.bottom) {
        shown.push({ seq: Number(message.getAttribute("data-seq")), y: rect.top - box.top });
      }
    }
    return {
      first: Number(section.getAttribute("data-first-seq")),
      last: Number(section.getAttribute("data-last-seq")),
      rendered: messages.length,
      height: box.height,
      shown,
    };
  });
}

/** Where a message of the open history comes to rest, as its distance from the top of the page. */
async function restingY(page: Page, seq: number): Promise<number> {
  const y = async () => (await messageAt(page, seq).boundingBox())?.y ?? Number.NaN;
  let last = await y();
  await expect
    .poll(async () => {
      const before = last;
      last = await y();
      return Math.abs(last - before);
    })
    .toBe(0);
  return last;
}

/**
 * Turns the wheel over the long history by this much (negative: back) and waits until nothing loads any more; with
 * `loading`, a load the test holds back may still be running. A message that is in view before and after has to move
 * by exactly that much: anything else means the history jumped, while scrolling or when a page came at one end or
 * went at the other. Returns the view afterwards; the next turn starts from it, so nothing that moves the history in
 * between goes unseen.
 */
async function turnWheel(page: Page, from: HistoryView, deltaY: number, loading = false): Promise<HistoryView> {
  // Room for the message itself: a row with name and date above it.
  const staysInView = from.shown.filter((entry) => entry.y - deltaY >= 0 && entry.y - deltaY <= from.height - 100);
  const followed = staysInView[Math.floor(staysInView.length / 2)];
  if (followed === undefined) {
    throw new Error(`no message of ${JSON.stringify(from.shown)} stays in view after a turn by ${deltaY}`);
  }
  const offBy = (view: HistoryView) => {
    const now = view.shown.find((entry) => entry.seq === followed.seq);
    return now === undefined ? Number.POSITIVE_INFINITY : Math.abs(now.y - (followed.y - deltaY));
  };
  await page.mouse.wheel(0, deltaY);
  const where = `message ${followed.seq} after a turn by ${deltaY}, held ${from.first} to ${from.last}`;
  await expect.poll(async () => offBy(await historyView(page)), where).toBeLessThanOrEqual(2);
  if (!loading) {
    await expect(page.getByTestId("history-loading-older")).toHaveCount(0);
    await expect(page.getByTestId("history-loading-newer")).toHaveCount(0);
  }
  const after = await historyView(page);
  expect(offBy(after), `${where}, holds ${after.first} to ${after.last}`).toBeLessThanOrEqual(2);
  // Pages without a gap, never more than the limit, and only the rows around the view in the document.
  expect(after.last - after.first + 1).toBeLessThanOrEqual(HISTORY_KEPT);
  expect(after.rendered).toBeLessThan(2 * HISTORY_PAGE);
  return after;
}

test("a message shows up in the history of the other person immediately, in the order of the server", { tag: "@stores" }, async ({
  page,
  newSession,
}) => {
  const { anna, ben, bensPage } = await spaceWithTwo(page, newSession);
  // Nobody has written yet.
  await expect(page.getByTestId("history-empty")).toBeVisible();
  await expect(bensPage.getByTestId("history-empty")).toBeVisible();

  const first = await sendMessage(page, "Hallo Ben");
  await expect(first.getByTestId("message-author")).toHaveText(anna.name);
  await expect(page.getByTestId("history-start")).toBeVisible();
  await expect(page.getByTestId("history-empty")).toHaveCount(0);

  // For Ben it appears without a reload, under Anna's name, and is announced.
  await expect(bodyAt(bensPage, 1)).toHaveText("Hallo Ben");
  await expect(messageAt(bensPage, 1)).toHaveAttribute("data-own", "false");
  await expect(messageAt(bensPage, 1).getByTestId("message-author")).toHaveText(anna.name);
  await expect(bensPage.getByTestId("message-announcer")).toHaveText(`${anna.name}: Hallo Ben`);

  await sendMessage(bensPage, "Hallo Anna");
  await expect(bodyAt(page, 2)).toHaveText("Hallo Anna");
  await expect(messageAt(page, 2).getByTestId("message-author")).toHaveText(ben.name);
  await sendMessage(page, "Schön, dass du da bist");
  await sendMessage(page, "Wie geht es dir?");

  for (const view of [page, bensPage]) {
    await expect(bodies(view)).toHaveText(["Hallo Ben", "Hallo Anna", "Schön, dass du da bist", "Wie geht es dir?"]);
    // Response and event both arrive and still make one message: none appears twice.
    await expect(view.getByTestId("message")).toHaveCount(4);
    await expect(view.getByTestId("outgoing-message")).toHaveCount(0);
    await expect(view.getByTestId("day-divider")).toHaveCount(1);
    // What the same person writes in quick succession appears under one name.
    await expect(messageAt(view, 3)).toHaveAttribute("data-grouped", "false");
    await expect(messageAt(view, 4)).toHaveAttribute("data-grouped", "true");
  }
  // Only what others write is announced: for Anna it has stayed Ben's message.
  await expect(page.getByTestId("message-announcer")).toHaveText(`${ben.name}: Hallo Anna`);
});

test("a history that follows new messages stays at its end without interruption", async ({ page, newSession }) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  await postMessages(page, main, numbered(20));
  await expect(bodyAt(bensPage, 20)).toHaveText("Nachricht 20");
  await expect(history(bensPage)).toHaveAttribute("data-at-bottom", "true");
  await history(bensPage).evaluate((section) => {
    const seen: (string | null)[] = [];
    new MutationObserver((changes) => seen.push(...changes.map((change) => change.oldValue))).observe(section, {
      attributeFilter: ["data-at-bottom"],
      attributeOldValue: true,
    });
    Object.assign(window, { nachoLeftTheEnd: seen });
  });

  // Each is higher than what still counts as the end. If the history took itself for being elsewhere until the browser
  // has scrolled, a quick run of messages on a slow device would exceed React's limit for nested updates, and the whole
  // conversation would give way to an error.
  for (let seq = 21; seq <= 25; seq += 1) {
    await postMessages(page, main, [Array.from({ length: 6 }, () => `Zeile ${seq}`).join("\n")]);
    await expect(messageAt(bensPage, seq)).toBeInViewport();
    await bensPage.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
  }
  expect(await bensPage.evaluate(() => Reflect.get(window, "nachoLeftTheEnd"))).toEqual([]);
});

function fourLines(count: number): string[] {
  return numbered(count).map((text) => `${text}\nmit\nvier\nZeilen`);
}

/** How many messages a page with `holdMessages` holds back. */
function heldMessages(page: Page): Promise<number> {
  return page.evaluate(() => (Reflect.get(window, "nachoHeldMessages") as HeldMessages).count());
}

/** Passes on the next message that a page with `holdMessages` holds back. */
function letMessageIn(page: Page): Promise<void> {
  return page.evaluate(() => (Reflect.get(window, "nachoHeldMessages") as HeldMessages).letIn(1));
}

/** A history at its end that is higher than its view, and messages that the page holds back. */
async function historyWithHeld(page: Page, held: string[]): Promise<void> {
  await signUp(page, newPerson());
  const main = await mainChannel(page, await createSpace(page));
  await postMessages(page, main, fourLines(8));
  await expect(history(page)).toHaveAttribute("data-last-seq", "8");
  const caughtUp = await holdMessages(page);
  await page.reload();
  await caughtUp();
  await expect(history(page)).toHaveAttribute("data-at-bottom", "true");
  await postMessages(page, main, held);
  await expect.poll(() => heldMessages(page)).toBe(held.length);
}

// Between the moment the view goes to the end and the browser's word about it, which comes with the next frame. A message
// of one line is lower than the page assumes before it has measured it, one of four lines higher.
for (const [height, meanwhile] of [
  ["low", "the view gets higher"],
  ["high", "the view gets higher"],
  ["low", "five seconds pass"],
  ["high", "five seconds pass"],
] as const) {
  test(`a quick run of ${height} messages leaves the history at its end, even if ${meanwhile} before the browser reports the last scroll`, async ({
    page,
  }) => {
    await historyWithHeld(page, height === "low" ? numbered(12) : fourLines(12));
    const scroller = page.getByTestId("history-scroller");
    if (meanwhile === "the view gets higher") {
      // As much as the composer loses when it goes back to one line.
      await page.getByTestId("composer").evaluate((composer) => {
        composer.style.marginTop = "41px";
      });
    }
    await scroller.evaluate(async (element, what) => {
      const messages = Reflect.get(window, "nachoHeldMessages") as HeldMessages;
      const frame = () => new Promise(requestAnimationFrame);
      await frame();
      await frame();
      let reported = element.scrollTop;
      element.addEventListener("scroll", () => {
        reported = element.scrollTop;
      });
      const scrollTo = element.scrollTo.bind(element);
      await new Promise<void>((resolve) => {
        element.scrollTo = (options?: ScrollToOptions | number) => {
          scrollTo(options as ScrollToOptions);
          // Further from the last report than what still counts as the end.
          if (element.scrollTop - reported < 100) {
            return;
          }
          Reflect.deleteProperty(element, "scrollTo");
          if (what === "five seconds pass") {
            const now = performance.now.bind(performance);
            performance.now = () => now() + 6_000;
          } else {
            document.querySelector<HTMLElement>('[data-testid="composer"]')?.style.removeProperty("margin-top");
            // The browser moves the view along with its new height at once, not only with the next frame.
            element.getBoundingClientRect();
          }
          messages.letIn(6);
          resolve();
        };
        messages.letIn(6);
      });
    }, meanwhile);

    await expect(messageAt(page, 20)).toBeInViewport({ ratio: 1 });
    await expect(history(page)).toHaveAttribute("data-at-bottom", "true");
  });
}

test("whoever scrolls up during a quick run of messages stays where they are", async ({ page }) => {
  await historyWithHeld(page, fourLines(60));
  const scroller = page.getByTestId("history-scroller");
  const run = (count: number) =>
    page.evaluate(async (total) => {
      for (let index = 0; index < total; index += 1) {
        (Reflect.get(window, "nachoHeldMessages") as HeldMessages).letIn(1);
        await new Promise(requestAnimationFrame);
      }
    }, count);

  await scroller.hover();
  const running = run(30);
  await page.mouse.wheel(0, -600);
  await running;
  await expect(history(page)).toHaveAttribute("data-last-seq", "38");
  await expect(history(page)).toHaveAttribute("data-at-bottom", "false");
  const { shown } = await historyView(page);

  await run(30);
  await expect(history(page)).toHaveAttribute("data-last-seq", "68");
  await expect(history(page)).toHaveAttribute("data-at-bottom", "false");
  expect((await historyView(page)).shown).toEqual(shown);
});

test("a history stays at its end while a message of one's own waits there to be sent again", async ({
  page,
  newSession,
  guard,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  await postAndShow(bensPage, main, numbered(20), page);
  guard.allowConsole(/net::ERR_FAILED/);
  await page.route(
    (url) => MESSAGE_LIST_PATH.test(url.pathname),
    (route) => (route.request().method() === "POST" ? route.abort("failed") : route.fallback()),
  );
  await page.getByTestId("composer-input").fill("Kommt nicht an");
  await page.getByTestId("composer-input").press("Enter");
  const waiting = page.getByTestId("outgoing-message");
  await expect(waiting).toHaveAttribute("data-status", "failed");

  // What others write goes in front of it.
  for (let seq = 21; seq <= 24; seq += 1) {
    await postAndShow(bensPage, main, [Array.from({ length: 6 }, () => `Zeile ${seq}`).join("\n")], page);
    await expect(waiting).toBeInViewport({ ratio: 1 });
  }
});

test("a conversation opens at the first unread message, even close to its end", async ({ page, newSession }) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  await postAndShow(page, main, numbered(20), bensPage);
  await expect.poll(async () => (await readState(bensPage, main)).lastReadSeq).toBe(20);
  await openView(bensPage, "members");
  // Few enough that the first heights the page assumes for them all fit in the view, and higher than the view in truth.
  const lines = Array.from({ length: 12 }, (_, line) => `Zeile ${line + 1}`).join("\n");
  await postMessages(page, main, [lines, lines, lines, lines, lines]);
  await expect(conversationLink(bensPage, main.name)).toHaveAttribute("data-unread", "5");

  await openConversation(bensPage, main.name);
  await expect(messageAt(bensPage, 21)).toBeInViewport({ ratio: 1 });
  await expect(history(bensPage)).toHaveAttribute("data-at-bottom", "false");

  // It stays there when the composer grows and when another message comes.
  await bensPage.getByTestId("composer-input").click();
  await expect(bensPage.getByTestId("composer")).toHaveAttribute("data-active", "true");
  await postMessages(page, main, ["Noch eine"]);
  await expect(history(bensPage)).toHaveAttribute("data-last-seq", "26");
  await expect(messageAt(bensPage, 21)).toBeInViewport({ ratio: 1 });
  await expect(history(bensPage)).toHaveAttribute("data-at-bottom", "false");
});

test("a permalink to a message close to the end opens the history at it", async ({ page }) => {
  await signUp(page, newPerson());
  const main = await mainChannel(page, await createSpace(page));
  await postMessages(page, main, numbered(30));
  // With the heights the page assumes at first, the end of the conversation is in view on the way there.
  const lines = Array.from({ length: 8 }, (_, line) => `Zeile ${line + 1}`).join("\n");
  const [target] = await postMessages(
    page,
    main,
    Array.from({ length: 8 }, () => lines),
  );
  if (target === undefined) {
    throw new Error("nothing was posted");
  }

  await page.goto(target.permalink);
  const anchor = messageAt(page, 31);
  await expect(anchor).toHaveAttribute("data-anchor", "true");
  await expect(anchor).toBeInViewport({ ratio: 1 });
  await postMessages(page, main, ["Noch eine"]);
  await expect(history(page)).toHaveAttribute("data-last-seq", "39");
  await expect(anchor).toBeInViewport({ ratio: 1 });
  await expect(history(page)).toHaveAttribute("data-at-bottom", "false");
});

test("unread messages count up live in the sidebar and the space rail and drop with reading", async ({
  page,
  newSession,
}) => {
  const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const link = conversationLink(bensPage, main.name);
  const rail = railItem(bensPage, space.slug);

  // Ben is in the space, but not in the conversation.
  await openView(bensPage, "members");
  await expect(link).toHaveAttribute("data-unread", "0");
  await sendMessage(page, "eins");
  await expect(link).toHaveAttribute("data-unread", "1");
  await sendMessage(page, "zwei");
  await expect(link).toHaveAttribute("data-unread", "2");
  await expect(link.getByTestId("unread-count")).toHaveText("2");
  await expect(rail).toHaveAttribute("data-unread", "2");
  await expect(railUnread(rail)).toHaveText("2");
  // Anna writes herself: for her nothing is unread.
  await expect(conversationLink(page, main.name)).toHaveAttribute("data-unread", "0");
  await expect(railItem(page, space.slug)).toHaveAttribute("data-unread", "0");

  // Whoever opens the conversation and sees its end has read it.
  await openConversation(bensPage, main.name);
  await expect(bodyAt(bensPage, 2)).toHaveText("zwei");
  await expect(link).toHaveAttribute("data-unread", "0");
  await expect(link.getByTestId("unread-count")).toHaveCount(0);
  await expect(rail).toHaveAttribute("data-unread", "0");
  await expect(railUnread(rail)).toHaveCount(0);
  expect(await readState(bensPage, main)).toEqual({ lastReadSeq: 2, unreadCount: 0 });

  // In another space, after a reload: of the first space the page only knows its counter.
  const other = await createSpace(bensPage);
  await bensPage.reload();
  await expectInSpace(bensPage, other);
  await expectShell(bensPage, ben);
  await expect(rail).toHaveAttribute("data-unread", "0");
  await sendMessage(page, "drei");
  await expect(rail).toHaveAttribute("data-unread", "1");
  await sendMessage(page, "vier");
  await expect(rail).toHaveAttribute("data-unread", "2");
  await expect(railUnread(rail)).toHaveText("2");
  await expect(railItem(bensPage, other.slug)).toHaveAttribute("data-unread", "0");

  // The click on the space leads back to the conversation; reading there also clears the counter on the rail.
  await rail.click();
  await expectInSpace(bensPage, space);
  await expectConversation(bensPage, main.name);
  await expect(bodyAt(bensPage, 4)).toHaveText("vier");
  await expect(rail).toHaveAttribute("data-unread", "0");
  await expect(link).toHaveAttribute("data-unread", "0");
});

test("unread messages from a channel someone was just added to also count on the space the page does not show right now", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const rail = railItem(bensPage, space.slug);

  // Ben switches to another space without a reload: the page still knows the earlier list of the first space.
  const elsewhere = await createSpace(bensPage);
  await expect(rail).toHaveAttribute("data-unread", "0");

  // Anna adds him to a channel that this list does not contain, and writes there.
  const closed = await createChannel(page, space, `intern-${unique()}`, { private: true });
  await addToChannel(page, closed, bensId);
  await postMessages(page, closed, ["eins"]);
  await expect(rail).toHaveAttribute("data-unread", "1");
  await postMessages(page, closed, ["zwei"]);
  await expect(rail).toHaveAttribute("data-unread", "2");
  await expect(railUnread(rail)).toHaveText("2");
  await expect(railItem(bensPage, elsewhere.slug)).toHaveAttribute("data-unread", "0");

  // Ben switches back. The list of the space has already been answered when the next message arrives: the response does
  // not know that message.
  const held = await holdResponses(bensPage, CONVERSATION_LIST_PATH);
  await rail.click();
  await expect.poll(() => held.waiting()).toBeGreaterThan(0);
  await postMessages(page, closed, ["drei"]);
  await expect(rail).toHaveAttribute("data-unread", "3");
  await held.release();

  // Back in the space, the channel appears in the sidebar with its counter, including what came in meanwhile.
  await expectInSpace(bensPage, space);
  await expectConversation(bensPage, main.name);
  await expect(conversationLink(bensPage, closed.name)).toHaveAttribute("data-unread", "3");
  await expect(rail).toHaveAttribute("data-unread", "3");
});

test("a message that the server has counted before the page hears of it counts once on the space the page does not show", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const rail = railItem(bensPage, space.slug);
  const elsewhere = await createSpace(bensPage);
  const closed = await createChannel(page, space, `intern-${unique()}`, { private: true });
  const caughtUp = await holdMessages(bensPage);
  await bensPage.reload();
  await expectInSpace(bensPage, elsewhere);
  // The page asks for the counters at its start and once more after the greeting of the connection. Only then does
  // nothing else ask for them.
  await caughtUp();
  await expect(rail).toHaveAttribute("data-unread", "0");

  // Anna mentions Ben; the event is on its way. When she adds him to a channel, the page asks for the counters, and the
  // answer includes the message.
  const asksForCounters = () =>
    bensPage.waitForResponse((response) => UNREAD_PATH.test(new URL(response.url()).pathname));
  await postMessages(page, main, [`<@${bensId}> eins`]);
  await expect.poll(() => heldMessages(bensPage)).toBe(1);
  await expect(rail).toHaveAttribute("data-unread", "0");
  // The page takes an event for one that may be late only shortly after the answer: its clock stands still, so that a
  // slow run does not use that time up. Timers go on.
  await bensPage.clock.setFixedTime(new Date());
  const counted = asksForCounters();
  await addToChannel(page, closed, bensId);
  await counted;
  await expect(rail).toHaveAttribute("data-unread", "1");
  await expect(rail).toHaveAttribute("data-mentions", "1");

  // Only now does the event arrive. The page cannot tell and asks once more.
  const checked = asksForCounters();
  await letMessageIn(bensPage);
  await checked;
  await expect(rail).toHaveAttribute("data-unread", "1");
  await expect(rail).toHaveAttribute("data-mentions", "1");

  // What it hears of next counts on from there.
  await postMessages(page, main, [`<@${bensId}> zwei`]);
  await expect.poll(() => heldMessages(bensPage)).toBe(1);
  await letMessageIn(bensPage);
  await expect(rail).toHaveAttribute("data-unread", "2");
  await expect(rail).toHaveAttribute("data-mentions", "2");
});

test("if someone is added to a channel while the page switches to its space for the first time, the channel then appears in the sidebar", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const rail = railItem(bensPage, space.slug);
  // Ben loads the page in another space: it knows no list of the first space.
  const elsewhere = await createSpace(bensPage);
  await bensPage.reload();
  await expectInSpace(bensPage, elsewhere);
  await expect(bensPage.getByTestId("connection-status")).toHaveAttribute("data-status", "open");
  const closed = await createChannel(page, space, `intern-${unique()}`, { private: true });

  // He switches over. The list is on its way for the first time and already answered, and nothing shows it yet when
  // Anna adds him and writes there.
  const held = await holdResponses(bensPage, CONVERSATION_LIST_PATH);
  await rail.click();
  await expect.poll(() => held.waiting()).toBeGreaterThan(0);
  await addToChannel(page, closed, bensId);
  await postMessages(page, closed, ["eins"]);
  // The message arrives after the event about the addition: if the rail counts it, the page has processed that event
  // too.
  await expect(rail).toHaveAttribute("data-unread", "1");
  await held.release();

  // The earlier response does not know the channel; the page reloads the list as soon as it is visible.
  await expectInSpace(bensPage, space);
  await expectConversation(bensPage, main.name);
  await expect(conversationLink(bensPage, closed.name)).toHaveAttribute("data-unread", "1");
  await expect(rail).toHaveAttribute("data-unread", "1");
});

test("the counter of a space the page does not show drops with a reply sent from elsewhere and with a deleted channel", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowLosingAccess();
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const rail = railItem(bensPage, space.slug);
  const first = await createChannel(page, space, `eins-${unique()}`);
  const second = await createChannel(page, space, `zwei-${unique()}`);
  await joinChannel(bensPage, space, first);
  await joinChannel(bensPage, space, second);
  await expect(conversationLink(bensPage, second.name)).toBeVisible();
  // Ben shows another space; in the first one unread messages pile up in two channels.
  await createSpace(bensPage);
  await postMessages(page, first, ["a", "b"]);
  await postMessages(page, second, ["c"]);
  await expect(rail).toHaveAttribute("data-unread", "3");

  // He replies from another device: that marks the channel as read, and no event names the read state.
  await postMessages(bensPage, first, ["Antwort von unterwegs"]);
  await expect(rail).toHaveAttribute("data-unread", "1");

  // The other channel is deleted: its unread messages no longer count. Anna's page has it in its list, asks for it and
  // so learns that it no longer exists.
  guard.allowStatus(404, CONVERSATION_PATH);
  await deleteChannel(page, second);
  await expect(rail).toHaveAttribute("data-unread", "0");
});

test("a window in the background reports nothing as read", async ({ page, newSession }) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const link = conversationLink(bensPage, main.name);

  // Ben has the conversation open, but another window in front of him: what arrives stays unread.
  await setFocused(bensPage, false);
  await sendMessage(page, "eins");
  await expect(bodyAt(bensPage, 1)).toHaveText("eins");
  await expect(link).toHaveAttribute("data-unread", "1");
  await sendMessage(page, "zwei");
  await expect(bodyAt(bensPage, 2)).toHaveText("zwei");
  await expect(link).toHaveAttribute("data-unread", "2");
  expect(await readState(bensPage, main)).toEqual({ lastReadSeq: 0, unreadCount: 2 });

  // Back in the window, what is visible is read.
  await setFocused(bensPage, true);
  await expect(link).toHaveAttribute("data-unread", "0");
  expect(await readState(bensPage, main)).toEqual({ lastReadSeq: 2, unreadCount: 0 });
});

test("whoever sends while their read state is still on its way sends only afterwards", async ({ page, newSession }) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);

  // Ben's report that he has read gets stuck on its way to the server until the test lets it through.
  const order: string[] = [];
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await bensPage.route(
    (url) => READ_STATE_PATH.test(url.pathname),
    async (route) => {
      order.push("gemeldet");
      await held;
      const response = await route.fetch();
      order.push("beantwortet");
      await route.fulfill({ response });
    },
  );
  bensPage.on("request", (request) => {
    if (request.method() === "POST" && MESSAGE_LIST_PATH.test(new URL(request.url()).pathname)) {
      order.push("gesendet");
    }
  });
  await sendMessage(page, "eins");
  await expect(bodyAt(bensPage, 1)).toHaveText("eins");
  await expect.poll(() => order).toEqual(["gemeldet"]);

  // Ben replies immediately. If his message arrived before the report, the report would set the read state back behind
  // the message.
  const input = bensPage.getByTestId("composer-input");
  await input.fill("zwei");
  await input.press("Enter");
  await expectField(input).toHaveValue("");
  await expect(bensPage.getByTestId("outgoing-message")).toHaveCount(1);
  expect(order).toEqual(["gemeldet"]);

  release();
  await expect(messageAt(bensPage, 2)).toHaveAttribute("data-own", "true");
  await expect(bensPage.getByTestId("outgoing-message")).toHaveCount(0);
  expect(order).toEqual(["gemeldet", "beantwortet", "gesendet"]);
  await expect(conversationLink(bensPage, main.name)).toHaveAttribute("data-unread", "0");
  expect(await readState(bensPage, main)).toEqual({ lastReadSeq: 2, unreadCount: 0 });
});

test('the "New" divider stands before the first unread message and stays while the conversation is open', async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const link = conversationLink(bensPage, main.name);
  const divider = bensPage.getByTestId("unread-divider");

  // Ben reads the first message as it arrives: it is never new.
  await sendMessage(page, "schon gelesen");
  await expect(bodyAt(bensPage, 1)).toHaveText("schon gelesen");
  await expect(link).toHaveAttribute("data-unread", "0");
  await expect(divider).toHaveCount(0);

  // Ben is elsewhere while Anna keeps writing.
  await openView(bensPage, "members");
  await sendMessage(page, "neu eins");
  await sendMessage(page, "neu zwei");
  await expect(link).toHaveAttribute("data-unread", "2");

  await openConversation(bensPage, main.name);
  await expect(divider).toHaveCount(1);
  await expect(rowOf(bensPage, divider).getByTestId("message")).toHaveAttribute("data-seq", "2");
  // Everything is read now. The divider stays so that the spot can be found, even when new messages come in.
  await expect(link).toHaveAttribute("data-unread", "0");
  await sendMessage(page, "neu drei");
  await expect(bodyAt(bensPage, 4)).toHaveText("neu drei");
  await expect(link).toHaveAttribute("data-unread", "0");
  await expect(divider).toHaveCount(1);
  await expect(rowOf(bensPage, divider).getByTestId("message")).toHaveAttribute("data-seq", "2");

  // On the next opening nothing is new any more.
  await openView(bensPage, "members");
  await openConversation(bensPage, main.name);
  await expect(bodyAt(bensPage, 4)).toHaveText("neu drei");
  await expect(divider).toHaveCount(0);
});

test('"Mark as unread" sets the read state back and keeps it until the conversation is opened again', async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const link = conversationLink(bensPage, main.name);
  const divider = bensPage.getByTestId("unread-divider");
  await postAndShow(page, main, ["eins", "zwei", "drei"], page, bensPage);
  await expect(link).toHaveAttribute("data-unread", "0");

  await openMessageMenu(bensPage, messageAt(bensPage, 2));
  await bensPage.getByTestId("message-mark-unread").click();
  await expect(link).toHaveAttribute("data-unread", "2");
  await expect(railItem(bensPage, space.slug)).toHaveAttribute("data-unread", "2");
  await expect(rowOf(bensPage, divider).getByTestId("message")).toHaveAttribute("data-seq", "2");
  expect(await readState(bensPage, main)).toEqual({ lastReadSeq: 1, unreadCount: 2 });

  // The read state stays, although Ben sees the end and new messages come in.
  await sendMessage(page, "vier");
  await expect(bodyAt(bensPage, 4)).toHaveText("vier");
  await expect(link).toHaveAttribute("data-unread", "3");
  await sendMessage(page, "fünf");
  await expect(bodyAt(bensPage, 5)).toHaveText("fünf");
  await expect(link).toHaveAttribute("data-unread", "4");
  await expect(divider).toHaveCount(1);
  expect(await readState(bensPage, main)).toEqual({ lastReadSeq: 1, unreadCount: 4 });

  // Opened again, Ben reads again: the divider shows the spot, the read state follows the end.
  await openView(bensPage, "members");
  await openConversation(bensPage, main.name);
  await expect(rowOf(bensPage, divider).getByTestId("message")).toHaveAttribute("data-seq", "2");
  await expect(link).toHaveAttribute("data-unread", "0");
  expect(await readState(bensPage, main)).toEqual({ lastReadSeq: 5, unreadCount: 0 });
});

test("whoever keeps scrolling in the history after marking reads again", async ({ page, newSession }) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const link = conversationLink(bensPage, main.name);
  await postAndShow(page, main, numbered(40), bensPage);
  await expect(link).toHaveAttribute("data-unread", "0");

  await openMessageMenu(bensPage, messageAt(bensPage, 38));
  await bensPage.getByTestId("message-mark-unread").click();
  await expect(link).toHaveAttribute("data-unread", "3");

  // Ben scrolls up a bit: the end is no longer visible, and the button leads back there.
  await bensPage.getByTestId("history-scroller").hover();
  await bensPage.mouse.wheel(0, -600);
  await expect(history(bensPage)).toHaveAttribute("data-at-bottom", "false");
  // The button says how many are new.
  await expect(bensPage.getByTestId("new-messages")).toContainText("3");
  await expect(link).toHaveAttribute("data-unread", "3");

  // Back at the end, what is there counts as read.
  await bensPage.mouse.wheel(0, 5_000);
  await expect(history(bensPage)).toHaveAttribute("data-at-bottom", "true");
  await expect(link).toHaveAttribute("data-unread", "0");
  await expect(bensPage.getByTestId("new-messages")).toHaveCount(0);
  expect(await readState(bensPage, main)).toEqual({ lastReadSeq: 40, unreadCount: 0 });
});

test("edits and deletions show up immediately for the other person too", async ({ page, newSession }) => {
  const { bensPage } = await spaceWithTwo(page, newSession);
  const message = await sendMessage(page, "Erste Fassung");
  const untouched = await sendMessage(page, "Bleibt, wie sie ist");
  await expect(bodyAt(bensPage, 2)).toHaveText("Bleibt, wie sie ist");
  const editor = page.getByTestId("message-editor-input");

  // With the keyboard: the menu of the message, then "Edit". The focus is in the field, which already holds the text.
  await message.getByTestId("message-menu").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("message-copy-link")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("message-mark-unread")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("message-save")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("message-remind")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("message-reply-in-thread")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("message-forward")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("message-pin")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("message-edit")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(editor).toBeFocused();
  await expectField(editor).toHaveValue("Erste Fassung");

  // Escape discards what was typed and returns the focus to the menu of the message.
  await editor.fill("Verworfen");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("message-editor")).toHaveCount(0);
  await expect(bodyAt(page, 1)).toHaveText("Erste Fassung");
  await expect(message).toHaveAttribute("data-edited", "false");
  await expect(message.getByTestId("message-menu")).toBeFocused();

  // Enter saves; afterwards the message carries its edited note, for both.
  await openMessageMenu(page, message);
  await page.getByTestId("message-edit").click();
  await editor.fill("Zweite Fassung");
  await editor.press("Enter");
  await expect(page.getByTestId("message-editor")).toHaveCount(0);
  await expect(bodyAt(page, 1)).toHaveText("Zweite Fassung");
  await expect(message).toHaveAttribute("data-edited", "true");
  await expect(message.getByTestId("message-edited")).toBeVisible();
  await expect(bodyAt(bensPage, 1)).toHaveText("Zweite Fassung");
  await expect(messageAt(bensPage, 1).getByTestId("message-edited")).toBeVisible();

  // The same text is not an edit.
  await openMessageMenu(page, untouched);
  await page.getByTestId("message-edit").click();
  await expectField(editor).toHaveValue("Bleibt, wie sie ist");
  await editor.press("Enter");
  await expect(page.getByTestId("message-editor")).toHaveCount(0);
  await expect(untouched).toHaveAttribute("data-edited", "false");
  await expect(untouched.getByTestId("message-edited")).toHaveCount(0);

  // Deleting asks for confirmation. A placeholder stays in place of the message, for both; the focus stays in the
  // history.
  await openMessageMenu(page, message);
  await page.getByTestId("message-delete").click();
  await confirmAlert(page);
  for (const view of [page, bensPage]) {
    await expect(messageAt(view, 1)).toHaveAttribute("data-deleted", "true");
    await expect(messageAt(view, 1).getByTestId("message-deleted")).toBeVisible();
    await expect(messageAt(view, 1).getByTestId("message-body")).toHaveCount(0);
    await expect(messageAt(view, 1).getByTestId("message-menu")).toHaveCount(0);
    await expect(bodies(view)).toHaveText(["Bleibt, wie sie ist"]);
    await expect(view.getByTestId("message")).toHaveCount(2);
  }
  await expect(page.getByTestId("history-scroller")).toBeFocused();
});

test("editing with the mouse: an error shows at the field, and the response closes only the field of its message", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await expectConversation(page, main.name);
  await postMessages(page, main, numbered(48));
  await expect(bodyAt(page, 48)).toHaveText("Nachricht 48");
  const last = messageAt(page, 48);
  const editor = last.getByTestId("message-editor");
  const input = last.getByTestId("message-editor-input");

  // The first attempt fails at the server, the second stays on its way until the test lets it through.
  guard.allowStatus(500, MESSAGE_PATH);
  let saves = 0;
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    (url) => MESSAGE_PATH.test(url.pathname),
    async (route) => {
      if (route.request().method() !== "PATCH") {
        await route.fallback();
        return;
      }
      saves += 1;
      if (saves === 1) {
        await route.fulfill(apiError(500, "internal"));
        return;
      }
      if (saves === 2) {
        await held;
      }
      await route.fallback();
    },
  );

  // The error shows at the field, with the text that did not arrive. "Cancel" discards it.
  await openMessageMenu(page, last);
  await page.getByTestId("message-edit").click();
  await input.fill("Kommt nicht an");
  await last.getByTestId("message-editor-save").click();
  await expect(last.getByTestId("message-editor-error")).toBeVisible();
  await expect(editor).toHaveAttribute("data-saving", "false");
  await expectField(input).toHaveValue("Kommt nicht an");
  await last.getByTestId("message-editor-cancel").click();
  await expect(page.getByTestId("message-editor")).toHaveCount(0);
  await expect(bodyAt(page, 48)).toHaveText("Nachricht 48");
  await expect(last).toHaveAttribute("data-edited", "false");

  // While saving, the field stays: neither Escape nor "Cancel" takes the change back.
  await openMessageMenu(page, last);
  await page.getByTestId("message-edit").click();
  await input.fill("Zweite Fassung");
  await last.getByTestId("message-editor-save").click();
  await expect(editor).toHaveAttribute("data-saving", "true");
  await expect(last.getByTestId("message-editor-save")).toBeDisabled();
  await expect(last.getByTestId("message-editor-cancel")).toBeDisabled();
  await input.press("Escape");
  await expect(editor).toHaveAttribute("data-saving", "true");
  await expectField(input).toHaveValue("Zweite Fassung");

  // Meanwhile the person starts editing another message. The response for the first changes the first and leaves the
  // second field open.
  const other = messageAt(page, 47);
  const otherInput = other.getByTestId("message-editor-input");
  await openMessageMenu(page, other);
  await page.getByTestId("message-edit").click();
  await otherInput.fill("Entwurf an der anderen");
  release();
  await expect(bodyAt(page, 48)).toHaveText("Zweite Fassung");
  await expect(last).toHaveAttribute("data-edited", "true");
  await expect(page.getByTestId("message-editor")).toHaveCount(1);
  await expectField(otherInput).toHaveValue("Entwurf an der anderen");

  // The draft belongs to the history, not to the row: if the row scrolls out of the document and back in, the draft is
  // still there.
  await page.getByTestId("history-scroller").hover();
  await page.mouse.wheel(0, -100_000);
  await expect(messageAt(page, 1)).toBeInViewport();
  await expect(other).toHaveCount(0);
  await page.mouse.wheel(0, 100_000);
  await expect(other).toBeInViewport();
  await expectField(otherInput).toHaveValue("Entwurf an der anderen");
  await otherInput.press("Enter");
  await expect(page.getByTestId("message-editor")).toHaveCount(0);
  await expect(bodyAt(page, 47)).toHaveText("Entwurf an der anderen");
  expect(saves).toBe(3);
});

test("arrow up in the empty composer opens one's last message, and saving or Escape leads back to the composer", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await expectConversation(page, main.name);
  const input = page.getByTestId("composer-input");
  const editor = page.getByTestId("message-editor");
  const field = page.getByTestId("message-editor-input");

  // Nothing written yet: the key does nothing, and the composer keeps the focus.
  await input.press("ArrowUp");
  await expect(input).toBeFocused();
  await expect(editor).toHaveCount(0);

  // Send, arrow up, correct at the end of the text, save, write on: without the mouse.
  await sendMessage(page, "Eine ältere");
  await sendMessage(page, "Treffen um dre");
  await input.press("ArrowUp");
  await expect(messageAt(page, 2).getByTestId("message-editor-input")).toBeFocused();
  await expectField(field).toHaveValue("Treffen um dre");
  await page.keyboard.type("i");
  await page.keyboard.press("Enter");
  await expect(editor).toHaveCount(0);
  await expect(bodyAt(page, 2)).toHaveText("Treffen um drei");
  await expect(messageAt(page, 2)).toHaveAttribute("data-edited", "true");
  await expect(input).toBeFocused();
  await page.keyboard.type("Bis gleich");
  await expectField(input).toHaveValue("Bis gleich");
  await page.keyboard.press("Enter");
  await expect(bodyAt(page, 3)).toHaveText("Bis gleich");
  await expect(page.getByTestId("outgoing-message")).toHaveCount(0);

  // Escape discards the change and leads back too.
  await input.press("ArrowUp");
  await expect(messageAt(page, 3).getByTestId("message-editor-input")).toBeFocused();
  await page.keyboard.type(" doch nicht");
  await page.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);
  await expect(bodyAt(page, 3)).toHaveText("Bis gleich");
  await expect(input).toBeFocused();

  // An edit that is still open keeps what was typed in it: the key leads back into it.
  await input.press("ArrowUp");
  await expect(field).toBeFocused();
  await page.keyboard.type(" am Tor");
  await input.click();
  await input.press("ArrowUp");
  await expect(field).toBeFocused();
  await expectField(field).toHaveValue("Bis gleich am Tor");
  // It is the same field: what was typed can still be undone.
  await page.keyboard.press("ControlOrMeta+z");
  await expectField(field).not.toHaveValue("Bis gleich am Tor");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expectField(field).toHaveValue("Bis gleich am Tor");
  await page.keyboard.press("Enter");
  await expect(bodyAt(page, 3)).toHaveText("Bis gleich am Tor");
  await expect(input).toBeFocused();

  // A deleted message is passed over.
  await openMessageMenu(page, messageAt(page, 3));
  await page.getByTestId("message-delete").click();
  await confirmAlert(page);
  await expect(messageAt(page, 3)).toHaveAttribute("data-deleted", "true");
  await input.press("ArrowUp");
  await expect(messageAt(page, 2).getByTestId("message-editor-input")).toBeFocused();
});

test("arrow up opens no message while the composer holds something or a modifier key is down", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await expectConversation(page, main.name);
  await sendMessage(page, "Schon gesendet");
  const input = page.getByTestId("composer-input");
  const editor = page.getByTestId("message-editor");

  // With text the key moves the cursor, from the second line into the first.
  await input.pressSequentially("eins");
  await input.press("Shift+Enter");
  await input.pressSequentially("zwei");
  await input.press("Home");
  await input.press("ArrowUp");
  await input.pressSequentially("Zeile ");
  await expectField(input).toHaveValue("Zeile eins\nzwei");
  // Whitespace is something too.
  await input.fill(" ");
  await input.press("ArrowUp");
  await expect(input).toBeFocused();
  await expect(editor).toHaveCount(0);

  // With suggestions open it moves there, from the first entry to the last.
  await input.fill("");
  await input.pressSequentially("@");
  const entries = page.getByTestId("suggestion");
  await expect(entries.first()).toHaveAttribute("aria-selected", "true");
  expect(await entries.count()).toBeGreaterThan(1);
  await input.press("ArrowUp");
  await expect(entries.last()).toHaveAttribute("aria-selected", "true");
  await expect(input).toBeFocused();
  await expect(editor).toHaveCount(0);
  await input.press("Escape");
  await input.fill("");

  // A file without text is something to send as well.
  await attach(page, [textFile("notiz.txt", "Notiz")]);
  await expect(pending(page, "notiz.txt")).toHaveAttribute("data-status", "ready");
  await input.press("ArrowUp");
  await expect(input).toBeFocused();
  await expect(editor).toHaveCount(0);
  await pending(page, "notiz.txt").getByTestId("pending-attachment-remove").click();
  await expect(pending(page, "notiz.txt")).toHaveCount(0);

  // The key belongs to a modifier key, and to an input method in the middle of a word.
  await input.press("Shift+ArrowUp");
  await input.dispatchEvent("keydown", { key: "ArrowUp", isComposing: true });
  await expect(input).toBeFocused();
  await expect(editor).toHaveCount(0);

  // Empty again, it opens the message.
  await input.press("ArrowUp");
  await expect(messageAt(page, 1).getByTestId("message-editor-input")).toBeFocused();
});

test("arrow up passes over what others wrote and ends with the channel's archiving", async ({ page, newSession }) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, `pfeil-${unique()}`);
  await joinChannel(bensPage, space, channel);
  await openConversation(page, channel.name);
  await openConversation(bensPage, channel.name);
  await sendMessage(page, "Von Anna");
  await expect(bodyAt(bensPage, 1)).toHaveText("Von Anna");

  // Ben has written nothing here: Anna's message does not open for him.
  const bensInput = bensPage.getByTestId("composer-input");
  await bensInput.press("ArrowUp");
  await expect(bensInput).toBeFocused();
  await expect(bensPage.getByTestId("message-editor")).toHaveCount(0);

  // For Anna, whose message is not the last one, her own opens.
  await sendMessage(bensPage, "Von Ben");
  await expect(bodyAt(page, 2)).toHaveText("Von Ben");
  const input = page.getByTestId("composer-input");
  await input.press("ArrowUp");
  await expect(messageAt(page, 1).getByTestId("message-editor-input")).toBeFocused();
  await expect(page.getByTestId("message-editor")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(input).toBeFocused();

  // The channel is archived while the composer has the focus: there is nothing to write in, and the key opens nothing.
  await archiveChannel(page, channel);
  await expect(page.getByTestId("archived-notice")).toBeVisible();
  await expect(page.getByTestId("composer")).toHaveCount(0);
  await page.keyboard.press("ArrowUp");
  await expect(messageAt(page, 1)).toBeVisible();
  await expect(page.getByTestId("message-editor")).toHaveCount(0);
});

test("arrow up brings one's last message into view and loads nothing", async ({ page, newSession }) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const own = await sendMessage(page, "Weit oben");
  const [stored] = await storedMessages(page, main);
  if (stored === undefined) {
    throw new Error("the message was not created");
  }
  const input = page.getByTestId("composer-input");
  const composer = page.getByTestId("composer");
  const editor = page.getByTestId("message-editor");

  // Ben writes until her message stands at the upper edge, where the field has no room to grow upwards. The whole field
  // is in view all the same, and stays there when the composer goes back to one line.
  await postUntilAtEdge(own, page.getByTestId("history-scroller"), async () => {
    const [posted] = await postMessages(bensPage, main, ["Noch eine"]);
    await expect(messageAt(page, posted?.seq ?? 0)).toBeInViewport();
  });
  await input.press("ArrowUp");
  await expect(own.getByTestId("message-editor-input")).toBeFocused();
  await expect(composer).toHaveAttribute("data-active", "false");
  await expect(editor).toBeInViewport({ ratio: 0.99 });
  await page.keyboard.press("Escape");
  await expect(input).toBeFocused();

  // Further up, the history scrolls there; the message stays in view with its change.
  await postMessages(bensPage, main, numbered(30));
  await page.getByTestId("new-messages").click();
  await expect(history(page)).toHaveAttribute("data-at-bottom", "true");
  await expect(own).not.toBeInViewport();
  await input.press("ArrowUp");
  await expect(own.getByTestId("message-editor-input")).toBeFocused();
  await expect(composer).toHaveAttribute("data-active", "false");
  await expect(editor).toBeInViewport({ ratio: 0.99 });
  await page.keyboard.type(", geändert");
  await page.keyboard.press("Enter");
  await expect(bodyAt(page, 1)).toHaveText("Weit oben, geändert");
  await expect(input).toBeFocused();
  await expect(composer).toHaveAttribute("data-active", "true");
  await expect(own).toBeInViewport();

  // With more messages after it than a page of the history holds, it is not among the loaded ones after a new start:
  // the key does nothing.
  await postMessages(bensPage, main, numbered(50, "Weitere"));
  await page.getByTestId("new-messages").click();
  await expect.poll(async () => (await readState(page, main)).unreadCount).toBe(0);
  await page.reload();
  await expectConversation(page, main.name);
  await expect(history(page)).toHaveAttribute("data-at-bottom", "true");
  const reads = countReads(page, MESSAGE_LIST_PATH);
  await input.press("ArrowUp");
  await expect(input).toBeFocused();
  await expect(editor).toHaveCount(0);
  expect(reads()).toBe(0);

  // At a permalink the history shows her message, but does not reach the end: it need not be her last one.
  await page.goto(stored.permalink);
  await expectConversation(page, main.name);
  await expect(own).toBeInViewport();
  await expect(history(page)).toHaveAttribute("data-at-end", "false");
  await input.press("ArrowUp");
  await expect(input).toBeFocused();
  await expect(editor).toHaveCount(0);
});

test("whoever moves on while the change is being saved keeps their focus there", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await expectConversation(page, main.name);
  const message = await sendMessage(page, "Fassung 0");
  await react(page, message, "daumen", "👍");
  const input = page.getByTestId("composer-input");
  const editor = page.getByTestId("message-editor");

  let held = Promise.resolve();
  await page.route(
    (url) => MESSAGE_PATH.test(url.pathname),
    async (route) => {
      if (route.request().method() === "PATCH") {
        await held;
      }
      await route.fallback();
    },
  );
  // Elsewhere in the history, and on the message itself.
  const places = [page.getByTestId("history-scroller"), reaction(message, "👍")];
  for (const [index, elsewhere] of places.entries()) {
    let release = () => {};
    held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await input.press("ArrowUp");
    await expect(page.getByTestId("message-editor-input")).toBeFocused();
    await page.keyboard.press("Backspace");
    await page.keyboard.type(String(index + 1));
    await page.keyboard.press("Enter");
    await expect(editor).toHaveAttribute("data-saving", "true");
    await elsewhere.focus();
    release();
    await expect(editor).toHaveCount(0);
    await expect(bodyAt(page, 1)).toHaveText(`Fassung ${index + 1}`);
    await expect(elsewhere).toBeFocused();
  }

  // The reaction goes with its button: the focus stays in the message.
  await page.keyboard.press("Space");
  await expect(reaction(message, "👍")).toHaveCount(0);
  await expect(message.locator(":focus")).toHaveCount(1);
});

test("saving and cancelling with the mouse lead back to the composer too, and the message leaves the focus alone afterwards", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await expectConversation(page, main.name);
  const message = await sendMessage(page, "Erste Fassung");
  const input = page.getByTestId("composer-input");
  const field = page.getByTestId("message-editor-input");

  await input.press("ArrowUp");
  await expect(field).toBeFocused();
  await page.getByTestId("message-editor-cancel").click();
  await expect(field).toHaveCount(0);
  await expect(input).toBeFocused();

  await input.press("ArrowUp");
  await expect(field).toBeFocused();
  await page.keyboard.type(" mit Nachtrag");
  // Also after a click into the history, for example to copy something there.
  await page.getByTestId("history-start").click();
  await expect(field).not.toBeFocused();
  await page.getByTestId("message-editor-save").click();
  await expect(bodyAt(page, 1)).toHaveText("Erste Fassung mit Nachtrag");
  await expect(input).toBeFocused();

  // The person gives the focus up, and then the message changes: it does not take the focus.
  await input.blur();
  await expect(page.locator("body")).toBeFocused();
  const [stored] = await storedMessages(page, main);
  await call(
    page,
    "PUT",
    `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/messages/${stored?.id}/reactions/${encodeURIComponent("👍")}`,
  );
  await expect(reaction(message, "👍")).toBeVisible();
  await expect(page.locator("body")).toBeFocused();
});

test("an owner deletes the message of a member; only whoever wrote it can edit it", async ({
  page,
  newSession,
}) => {
  const { ben, bensPage } = await spaceWithTwo(page, newSession);
  await sendMessage(page, "Von Anna");
  await expect(bodyAt(bensPage, 1)).toHaveText("Von Anna");
  await sendMessage(bensPage, "Von Ben");
  await expect(bodyAt(page, 2)).toHaveText("Von Ben");

  // Ben is a member: on Anna's message his menu offers neither editing nor deleting.
  await openMessageMenu(bensPage, messageAt(bensPage, 1));
  await expect(bensPage.getByTestId("message-copy-link")).toBeVisible();
  await expect(bensPage.getByTestId("message-mark-unread")).toBeVisible();
  await expect(bensPage.getByTestId("message-edit")).toHaveCount(0);
  await expect(bensPage.getByTestId("message-delete")).toHaveCount(0);
  await bensPage.keyboard.press("Escape");
  await expect(bensPage.getByTestId("message-menu-content")).toHaveCount(0);
  // On his own, both.
  await openMessageMenu(bensPage, messageAt(bensPage, 2));
  await expect(bensPage.getByTestId("message-edit")).toBeVisible();
  await expect(bensPage.getByTestId("message-delete")).toBeVisible();
  await bensPage.keyboard.press("Escape");
  await expect(bensPage.getByTestId("message-menu-content")).toHaveCount(0);

  // Anna is owner: she can delete Ben's message, but not edit it. The confirmation prompt names whose message it is.
  await openMessageMenu(page, messageAt(page, 2));
  await expect(page.getByTestId("message-delete")).toBeVisible();
  await expect(page.getByTestId("message-edit")).toHaveCount(0);
  await page.getByTestId("message-delete").click();
  await expect(page.getByTestId("alert-dialog")).toContainText(ben.name);
  await confirmAlert(page);
  for (const view of [page, bensPage]) {
    await expect(messageAt(view, 2)).toHaveAttribute("data-deleted", "true");
    await expect(messageAt(view, 2).getByTestId("message-deleted")).toBeVisible();
    await expect(bodies(view)).toHaveText(["Von Anna"]);
  }
});

test("a draft belongs to its conversation and survives switching and reloading", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await expectConversation(page, main.name);
  // A second channel, created through the API: it appears in the sidebar without a reload.
  const other = await createChannel(page, space, `entwurf-${unique()}`);
  await expect(conversationLink(page, other.name)).toHaveAttribute("data-kind", "public");
  const input = page.getByTestId("composer-input");
  // The field names the channel it writes to, with its "#".
  await expectField(input).toHavePlaceholder(`Nachricht an #${main.name}`);

  await input.fill("Halb fertig");
  await openConversation(page, other.name);
  await expectField(input).toHaveValue("");
  await input.fill("Etwas anderes");
  await openConversation(page, main.name);
  await expectField(input).toHaveValue("Halb fertig");

  await page.reload();
  await expectConversation(page, main.name);
  await expectField(input).toHaveValue("Halb fertig");
  await openConversation(page, other.name);
  await expectField(input).toHaveValue("Etwas anderes");

  // Once sent, the draft is gone; the other one stays.
  await input.press("Enter");
  await expect(bodyAt(page, 1)).toHaveText("Etwas anderes");
  await expectField(input).toHaveValue("");

  // Editing belongs to the conversation too: whoever switches and comes back finds no open field.
  await openMessageMenu(page, messageAt(page, 1));
  await page.getByTestId("message-edit").click();
  await page.getByTestId("message-editor-input").fill("Nicht gespeichert");
  await openConversation(page, main.name);
  await expect(page.getByTestId("message-editor")).toHaveCount(0);
  await expectField(input).toHaveValue("Halb fertig");
  await openConversation(page, other.name);
  await expect(bodyAt(page, 1)).toHaveText("Etwas anderes");
  await expect(page.getByTestId("message-editor")).toHaveCount(0);

  await page.reload();
  await expectConversation(page, other.name);
  await expectField(input).toHaveValue("");
  await openConversation(page, main.name);
  await expectField(input).toHaveValue("Halb fertig");
});

test("Markdown is rendered, HTML stays text", async ({ page, newSession }) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  // The Markdown is typed as text: in the rich-text field it would stay text (rich-text.spec.ts).
  await writeMarkdown(page);
  await expectConversation(page, main.name);

  await sendMessage(
    page,
    "**fett** und *kursiv* und ~~gestrichen~~ und `code`\n[ein Link](https://example.com/pfad?a=1)",
  );
  await sendMessage(page, "- eins\n- zwei\n\n> ein Zitat\n\n```\nconst x = 1;\n```");
  await sendMessage(
    page,
    [
      '<b>kein HTML</b> <img src="x"> <script>window.kaputt = 1</script>',
      "# keine Überschrift",
      "![kein Bild](https://example.com/bild.png)",
      "[kein Link](javascript:window.kaputt=1)",
    ].join("\n"),
  );

  // The other person sees the same as the one who wrote.
  for (const view of [page, bensPage]) {
    const inline = bodyAt(view, 1);
    await expect(inline.getByRole("strong")).toHaveText("fett");
    await expect(inline.getByRole("emphasis")).toHaveText("kursiv");
    await expect(inline.getByRole("deletion")).toHaveText("gestrichen");
    await expect(inline.getByRole("code")).toHaveText("code");
    // A link opens in a new tab and tells the target nothing about where it came from.
    const link = inline.getByRole("link", { name: /ein Link/ });
    await expect(link).toHaveAttribute("href", "https://example.com/pfad?a=1");
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");

    const blocks = bodyAt(view, 2);
    await expect(blocks.getByRole("list")).toHaveCount(1);
    await expect(blocks.getByRole("listitem")).toHaveText(["eins", "zwei"]);
    await expect(blocks.getByRole("blockquote")).toHaveText("ein Zitat");
    await expect(blocks.getByRole("code")).toHaveText(/const x = 1;/);

    // What is not part of the subset stays the text that was typed.
    const raw = bodyAt(view, 3);
    await expect(raw).toContainText('<b>kein HTML</b> <img src="x"> <script>window.kaputt = 1</script>');
    await expect(raw).toContainText("# keine Überschrift");
    await expect(raw).toContainText("kein Link");
    await expect(raw.getByRole("heading")).toHaveCount(0);
    await expect(raw.getByRole("img")).toHaveCount(0);
    await expect(raw.getByRole("link", { name: /kein Link/ })).toHaveCount(0);
    expect(await view.evaluate(() => "kaputt" in window)).toBe(false);
  }
});

test("a message nested deeper than can be rendered appears as text in the history", async ({
  page,
  newSession,
}) => {
  const { anna, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const annasId = await ownMemberId(page, space);

  // Through the API, as someone would do on purpose, and as long as a message may be: thousands of list markers in one
  // line, thousands of asterisks around a word. Rendering failed on both, and with it the whole history.
  const lists = `${"- ".repeat(4900)}tief\n**fett** und \`code\` für <@${annasId}>`;
  const stars = `${"*".repeat(4000)}betont${"*".repeat(4000)}`;
  await postMessages(bensPage, main, [lists, stars, "**danach**"]);

  for (const view of [page, bensPage]) {
    // The history stands, and what came afterwards is rendered as always.
    await expect(bodyAt(view, 3)).toHaveText("danach");
    await expect(bodyAt(view, 3)).toHaveAttribute("data-markdown", "true");
    await expect(bodyAt(view, 3).getByRole("strong")).toHaveText("danach");
    // The two appear as they were typed: with their characters, without a list and without emphasis.
    for (const seq of [1, 2]) {
      await expect(bodyAt(view, seq)).toHaveAttribute("data-markdown", "false");
      await expect(bodyAt(view, seq).getByRole("list")).toHaveCount(0);
      await expect(bodyAt(view, seq).getByRole("strong")).toHaveCount(0);
      await expect(bodyAt(view, seq).getByRole("code")).toHaveCount(0);
    }
    await expect(bodyAt(view, 1)).toContainText("- - - tief\n**fett** und `code` für ");
    await expect(bodyAt(view, 2)).toHaveText(stars);
    // A mention in it stays a mention.
    await expect(bodyAt(view, 1).getByTestId("mention")).toHaveText(`@${anna.name}`);
  }
});

test("a worker with a time limit parses a long text: what takes too long appears as text, ordinary text is rendered", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  // Nowhere too deep, but the parser needs a multiple of the time limit for it: parsed on the page, the history would
  // freeze every time.
  const slow = "*a_".repeat(3300);
  // Long, but ordinary: far above what the page parses right away by itself.
  const long = `**Anfang**\n\n${"Ein ganz gewöhnlicher Satz mit `code` darin. ".repeat(40)}\n\n- eins\n- zwei`;
  await postMessages(bensPage, main, [slow, long, "**danach**"]);

  for (const view of [page, bensPage]) {
    await expect(bodyAt(view, 3).getByRole("strong")).toHaveText("danach");
    await expect(bodyAt(view, 1)).toHaveAttribute("data-markdown", "false");
    await expect(bodyAt(view, 1)).toHaveText(slow);
    await expect(bodyAt(view, 1).getByRole("emphasis")).toHaveCount(0);
    await expect(bodyAt(view, 2)).toHaveAttribute("data-markdown", "true");
    await expect(bodyAt(view, 2).getByRole("strong")).toHaveText("Anfang");
    await expect(bodyAt(view, 2).getByRole("listitem")).toHaveText(["eins", "zwei"]);
  }
});

test("Enter sends, Shift+Enter starts a new line", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await expectConversation(page, main.name);
  const input = page.getByTestId("composer-input");
  const send = page.getByTestId("composer-send");

  // Without text nothing goes out, not even with whitespace alone.
  await expect(send).toBeDisabled();
  await input.fill("   ");
  await expect(send).toBeDisabled();
  await input.press("Enter");
  await expect(page.getByTestId("history-empty")).toBeVisible();

  await input.fill("Zeile eins");
  await input.press("Shift+Enter");
  await input.pressSequentially("Zeile zwei");
  await expectField(input).toHaveValue("Zeile eins\nZeile zwei");
  await input.press("Enter");
  await expect(messageAt(page, 1)).toHaveAttribute("data-own", "true");
  await expectField(input).toHaveValue("");
  // One message with two lines, not two messages.
  await expect(page.getByTestId("message")).toHaveCount(1);
  expect((await storedMessages(page, main)).map((message) => message.body)).toEqual(["Zeile eins\nZeile zwei"]);
  expect(await bodyAt(page, 1).innerText()).toBe("Zeile eins\nZeile zwei");

  // The button sends like Enter; the focus stays in the field.
  await input.fill("Mit der Maus");
  await send.click();
  await expect(bodyAt(page, 2)).toHaveText("Mit der Maus");
  await expectField(input).toHaveValue("");

  // When the limit comes into view, the field counts the remaining characters: on the text as the server stores it,
  // that is without the trailing whitespace.
  const counter = page.getByTestId("composer-counter");
  await expect(counter).toHaveCount(0);
  await input.fill(`${"a".repeat(9_000)}  \n`);
  await expect(counter).toHaveAttribute("data-remaining", "1000");
  await expect(send).toBeEnabled();
  // It also counts what is too much, and nothing is sent.
  await input.fill("a".repeat(10_001));
  await expect(counter).toHaveAttribute("data-remaining", "-1");
  await expect(input).toHaveAttribute("aria-invalid", "true");
  // The box around the field turns red like the counter.
  const danger = await counter.evaluate((element) => getComputedStyle(element).color);
  expect(await page.getByTestId("composer-box").evaluate((element) => getComputedStyle(element).borderTopColor)).toBe(
    danger,
  );
  await expect(send).toBeDisabled();
  await input.press("Enter");
  await expectField(input).toHaveValue("a".repeat(10_001));
  await expect(page.getByTestId("outgoing-message")).toHaveCount(0);
  await expect(page.getByTestId("message")).toHaveCount(2);
  await input.fill("a".repeat(8_999));
  await expect(counter).toHaveCount(0);
});

test("a space opens in the last opened conversation", async ({ page }) => {
  await signUp(page, newPerson());
  const first = await createSpace(page);
  const main = await mainChannel(page, first);
  // Newly created, it opens in the main channel.
  await expectConversation(page, main.name);
  await expect(page).toHaveURL(conversationUrl(first.slug, main.id));
  await expect(conversationLink(page, main.name)).toHaveAttribute("aria-current", "page");

  const other = await createChannel(page, first, `zweiter-${unique()}`);
  await openConversation(page, other.name);
  await expect(page).toHaveURL(conversationUrl(first.slug, other.id));

  // Back from another space, the page is there again.
  const second = await createSpace(page);
  const secondMain = await mainChannel(page, second);
  await expect(page).toHaveURL(conversationUrl(second.slug, secondMain.id));
  await railItem(page, first.slug).click();
  await expectInSpace(page, first);
  await expectConversation(page, other.name);
  await expect(page).toHaveURL(conversationUrl(first.slug, other.id));
  await expect(conversationLink(page, other.name)).toHaveAttribute("aria-current", "page");

  // Also through the start URL and after a reload.
  await page.goto("/");
  await expectInSpace(page, first);
  await expectConversation(page, other.name);
  await expect(page).toHaveURL(conversationUrl(first.slug, other.id));

  // The other space remembers its own.
  await railItem(page, second.slug).click();
  await expectInSpace(page, second);
  await expect(page).toHaveURL(conversationUrl(second.slug, secondMain.id));
});

test("a permalink opens the history at its message", async ({ page, newSession, context, baseURL, guard }) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  // Ben is in the space, but not in the conversation: what Anna writes stays unread for him.
  await openView(bensPage, "members");
  const posted = await postMessages(page, main, numbered(120));
  const target = posted[19];
  const last = posted[119];
  if (target === undefined || last === undefined) {
    throw new Error("the messages were not created");
  }
  await expect(bodyAt(page, 120)).toHaveText("Nachricht 120");
  await expect(conversationLink(bensPage, main.name)).toHaveAttribute("data-unread", "120");

  // "Copy link" puts the URL that the server gives the message on the clipboard.
  await context.grantPermissions(
    ["clipboard-read", "clipboard-write"],
    baseURL === undefined ? {} : { origin: baseURL },
  );
  await openMessageMenu(page, messageAt(page, 120));
  await page.getByTestId("message-copy-link").click();
  await expect(page.getByTestId("toast-link-copied")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(last.permalink);

  // The test holds back what the page loads after the loaded part.
  const newer: string[] = [];
  bensPage.on("request", (request) => {
    const url = new URL(request.url());
    if (MESSAGE_LIST_PATH.test(url.pathname) && url.searchParams.has("after")) {
      newer.push(url.search);
    }
  });
  const releaseNewer = await holdReads(bensPage, MESSAGE_LIST_PATH, (url) => url.searchParams.has("after"));

  // Ben opens the link to a message far before the end: it is in view and briefly highlighted.
  await bensPage.goto(target.permalink);
  await expectConversation(bensPage, main.name);
  const anchor = messageAt(bensPage, 20);
  await expect(anchor).toBeInViewport();
  await expect(anchor).toHaveAttribute("data-anchor", "true");
  await expect(anchor).toHaveAttribute("data-highlighted", "true");
  await expect(bodyAt(bensPage, 20)).toHaveText("Nachricht 20");
  // What is loaded is the section around the message, not the end.
  await expect(history(bensPage)).toHaveAttribute("data-at-end", "false");
  await expect(messageAt(bensPage, 120)).toHaveCount(0);
  // The highlight fades, the position stays.
  await expect(anchor).toHaveAttribute("data-highlighted", "false");
  await expect(anchor).toBeInViewport();

  // Nothing is read by that: Ben has not seen the end of the conversation.
  await expect(conversationLink(bensPage, main.name)).toHaveAttribute("data-unread", "120");

  // A bit further down the page loads what follows the loaded part.
  await bensPage.getByTestId("history-scroller").hover();
  await bensPage.mouse.wheel(0, 100);
  await expect(bensPage.getByTestId("history-loading-newer")).toBeVisible();
  await expect(history(bensPage)).toHaveAttribute("data-at-bottom", "false");

  // "New messages" leads to the end of the conversation, even while this loading is still running; there everything is
  // read.
  await bensPage.getByTestId("new-messages").click();
  await expect(messageAt(bensPage, 120)).toBeInViewport();
  await expect(history(bensPage)).toHaveAttribute("data-at-bottom", "true");
  await expect(history(bensPage)).toHaveAttribute("data-first-seq", "71");
  await expect(bensPage.getByTestId("history-loading-newer")).toHaveCount(0);
  await expect(conversationLink(bensPage, main.name)).toHaveAttribute("data-unread", "0");
  await expect(bensPage.getByTestId("new-messages")).toHaveCount(0);
  expect(await readState(bensPage, main)).toEqual({ lastReadSeq: 120, unreadCount: 0 });
  // The jump has replaced the loading: no second one went out, and its response does not restore the old section.
  expect(newer).toHaveLength(1);
  await releaseNewer();
  await postMessages(page, main, ["Noch eine"]);
  await expect(bodyAt(bensPage, 121)).toHaveText("Noch eine");
  await expect(messageAt(bensPage, 121)).toBeInViewport();
  await expect(history(bensPage)).toHaveAttribute("data-first-seq", "71");
  expect(newer).toHaveLength(1);

  // A link to a message that does not exist leads to "not found" instead of the history.
  guard.allowStatus(404, MESSAGE_PATH);
  await bensPage.goto(target.permalink.replace(target.id, randomUUID()));
  await expect(bensPage.getByTestId("not-found")).toBeVisible();
  await expect(bensPage.getByTestId("message-history")).toHaveCount(0);
  guard.allowStatus(400, MESSAGE_PATH);
  await bensPage.goto(target.permalink.replace(target.id, "keine-kennung"));
  await expect(bensPage.getByTestId("not-found")).toBeVisible();
  await expect(bensPage.getByTestId("message-history")).toHaveCount(0);
});

test("a history that stops before its end leads there even with nothing unread, shows what loads next to it, and keeps the focus", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  // Anna writes everything herself: nothing is unread for her.
  const posted = await postMessages(page, main, numbered(120));
  const target = posted[19];
  if (target === undefined) {
    throw new Error("the messages were not created");
  }
  // The test holds back what the page loads after what is loaded, so that the notice about it stays.
  const release = await holdReads(page, MESSAGE_LIST_PATH, (url) => url.searchParams.has("after"));
  await page.goto(target.permalink);
  await expectConversation(page, main.name);
  const section = history(page);
  await expect(section).toHaveAttribute("data-at-end", "false");
  await expect(conversationLink(page, main.name)).toHaveAttribute("data-unread", "0");
  const jump = page.getByTestId("history-jump-latest");
  await expect(jump).toBeVisible();
  await expect(page.getByTestId("new-messages")).toHaveCount(0);

  // Close to the end of what is loaded, the next page loads below it; the notice about it stands above the button.
  // Short rows put the end of what is loaded close to the linked message already; otherwise a little scrolling does.
  const loading = page.getByTestId("history-loading-newer");
  await page.getByTestId("history-scroller").hover();
  await expect(async () => {
    if (!(await loading.isVisible())) {
      await page.mouse.wheel(0, 64);
    }
    await expect(loading).toBeVisible({ timeout: 500 });
  }).toPass();
  await expect(section).toHaveAttribute("data-at-bottom", "false");
  await expect(jump).toBeVisible();
  const notice = await loading.boundingBox();
  const button = await jump.boundingBox();
  expect((notice?.y ?? Number.NaN) + (notice?.height ?? Number.NaN)).toBeLessThanOrEqual(button?.y ?? Number.NaN);
  await release();
  await expect(loading).toHaveCount(0);

  // With the keyboard: the end comes, the button goes, and the history has the focus it had.
  await jump.focus();
  await page.keyboard.press("Enter");
  await expect(messageAt(page, 120)).toBeInViewport();
  await expect(section).toHaveAttribute("data-at-end", "true");
  await expect(section).toHaveAttribute("data-at-bottom", "true");
  await expect(jump).toHaveCount(0);
  await expect(page.getByTestId("history-scroller")).toBeFocused();
});

test("a long history loads more upwards and keeps the position while doing so", async ({ page, newSession, guard }) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  await postMessages(page, main, numbered(150));
  await page.reload();
  await expectConversation(page, main.name);
  const view = history(page);

  // Opened at the end: the newest page, the last message in view.
  await expect(view).toHaveAttribute("data-first-seq", "101");
  await expect(view).toHaveAttribute("data-last-seq", "150");
  await expect(view).toHaveAttribute("data-at-bottom", "true");
  await expect(messageAt(page, 150)).toBeInViewport();
  await expect(page.getByTestId("history-start")).toHaveCount(0);

  // At the top edge the page loads more. The test holds the response back and notes where the topmost message is.
  const release = await holdReads(page, MESSAGE_LIST_PATH);
  await page.getByTestId("history-scroller").hover();
  await page.mouse.wheel(0, -100_000);
  await expect(page.getByTestId("history-loading-older")).toBeVisible();
  await expect(messageAt(page, 101)).toBeInViewport();
  // Until then the top row carries date and name; the measurement therefore uses the message below it.
  const before = await messageAt(page, 102).boundingBox();
  await release();
  await expect(view).toHaveAttribute("data-first-seq", "51");
  await expect(page.getByTestId("history-loading-older")).toHaveCount(0);
  // Afterwards it is where it was: what was added is above it.
  await expect(messageAt(page, 101)).toBeInViewport();
  await expect
    .poll(async () => Math.abs(((await messageAt(page, 102).boundingBox())?.y ?? Number.NaN) - (before?.y ?? 0)))
    .toBeLessThanOrEqual(2);
  await expect(messageAt(page, 100)).toHaveAttribute("data-seq", "100");

  // If loading more fails, the error appears below the history, and what is loaded stays.
  guard.allowStatus(500, MESSAGE_LIST_PATH);
  let failing = true;
  await page.route(
    (url) => MESSAGE_LIST_PATH.test(url.pathname),
    async (route) => {
      if (failing && route.request().method() === "GET") {
        await route.fulfill(apiError(500, "internal"));
        return;
      }
      await route.fallback();
    },
  );
  await page.mouse.wheel(0, -100_000);
  await expect(page.getByTestId("history-error")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("history-loading-older")).toHaveCount(0);
  await expect(view).toHaveAttribute("data-first-seq", "51");
  await expect(messageAt(page, 51)).toBeInViewport();
  // "Try again" fetches the page that was missing.
  failing = false;
  await page.getByTestId("history-retry").click();
  await expect(view).toHaveAttribute("data-first-seq", "1");
  await expect(page.getByTestId("history-error")).toHaveCount(0);

  // On to the start of the conversation.
  await expect(async () => {
    await page.mouse.wheel(0, -100_000);
    await expect(page.getByTestId("history-start")).toBeInViewport({ timeout: 1_000 });
  }).toPass();
  await expect(view).toHaveAttribute("data-first-seq", "1");
  await expect(messageAt(page, 1)).toBeInViewport();
  await expect(bodyAt(page, 1)).toHaveText("Nachricht 1");
  // The document holds only the section around what is visible, without gaps and in the order of the server.
  const shown = await shownSeqs(page);
  expect(shown.length).toBeLessThan(150);
  expect(shown).toEqual(shown.map((_, index) => index + 1));

  // If something new comes now, the position stays; the button leads to the end, and there it is read.
  await postMessages(bensPage, main, ["Von Ben"]);
  await expect(page.getByTestId("new-messages")).toBeVisible();
  await expect(messageAt(page, 1)).toBeInViewport();
  await expect(conversationLink(page, main.name)).toHaveAttribute("data-unread", "1");
  await page.getByTestId("new-messages").click();
  await expect(messageAt(page, 151)).toBeInViewport();
  await expect(bodyAt(page, 151)).toHaveText("Von Ben");
  await expect(view).toHaveAttribute("data-at-bottom", "true");
  await expect(conversationLink(page, main.name)).toHaveAttribute("data-unread", "0");
});

test("scrolling back through thousands of messages and forward again, the page keeps a bounded part of the history and its place", async ({
  page,
  newSession,
}) => {
  // With the higher rows of the new layout, the way back to the first of 3000 messages and forward again takes some
  // 1500 turns of the wheel. With the messages it writes first, that is five minutes on a fast machine of the pipeline
  // and more than eight on a slow one.
  test.setTimeout(720_000);
  const total = 3000;
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  // Nobody shows the conversation while it fills.
  await openView(page, "members");
  await openView(bensPage, "members");
  await fillWith([page, bensPage], main, total - 1);
  // With her own message Anna has read everything: the history opens at its end. Her page starts afresh: while nobody
  // showed the history, events added every message to what it held of it (5.12).
  await postMessages(page, main, [`Nachricht ${total}`]);
  await page.reload();
  await expect(page.getByTestId("members")).toBeVisible();
  await openConversation(page, main.name);
  const section = history(page);
  await expect(section).toHaveAttribute("data-last-seq", String(total));
  await expect(section).toHaveAttribute("data-first-seq", String(total - HISTORY_PAGE + 1));
  await expect(section).toHaveAttribute("data-at-bottom", "true");
  await page.getByTestId("history-scroller").hover();

  // Two pages back the history still reaches its end. Whoever leaves it there and comes back finds its newest page
  // only: what scrolling loaded went with the view.
  let view = await historyView(page);
  while (view.first > total - 3 * HISTORY_PAGE + 1) {
    view = await turnWheel(page, view, -WHEEL_STEP);
  }
  await expect(section).toHaveAttribute("data-at-end", "true");
  await openView(page, "members");
  await openConversation(page, main.name);
  await expect(section).toHaveAttribute("data-first-seq", String(total - HISTORY_PAGE + 1));
  await expect(section).toHaveAttribute("data-last-seq", String(total));
  await expect(section).toHaveAttribute("data-at-bottom", "true");
  await page.getByTestId("history-scroller").hover();

  // Back to the start. From the 21st page on, every page that comes at the top drops one at the bottom.
  view = await historyView(page);
  while (view.first > 1 || (view.shown[0]?.seq ?? 0) > 12) {
    view = await turnWheel(page, view, -WHEEL_STEP);
  }
  // The rows at the top get their height only once they are drawn, which can push the view down once; another turn
  // of the wheel then reaches the start, as in the test with 150 messages above.
  await expect(async () => {
    await page.mouse.wheel(0, -100_000);
    await expect(page.getByTestId("history-start")).toBeInViewport({ timeout: 1_000 });
  }).toPass();
  await expect(messageAt(page, 1)).toBeInViewport();
  await expect(section).toHaveAttribute("data-first-seq", "1");
  await expect(section).toHaveAttribute("data-last-seq", String(HISTORY_KEPT));
  // Without its newest pages the history is not at the end. Nothing is unread, and still a button leads there: the way
  // by scrolling would load page by page.
  await expect(section).toHaveAttribute("data-at-end", "false");
  await expect(page.getByTestId("history-jump-latest")).toBeVisible();
  await expect(page.getByTestId("new-messages")).toHaveCount(0);

  // At the very bottom of what is loaded, the next page comes below and drops one at the top. The view neither moves
  // nor follows to that page's end, as it would follow a new message at the end of the conversation.
  let release = await holdReads(page, MESSAGE_LIST_PATH);
  await page.mouse.wheel(0, 1_000_000);
  await expect(page.getByTestId("history-loading-newer")).toBeVisible();
  await expect(section).toHaveAttribute("data-at-bottom", "true");
  await expect(messageAt(page, HISTORY_KEPT)).toBeInViewport();
  const edge = await restingY(page, HISTORY_KEPT);
  await release();
  await expect(section).toHaveAttribute("data-last-seq", String(HISTORY_KEPT + HISTORY_PAGE));
  await expect(section).toHaveAttribute("data-first-seq", String(HISTORY_PAGE + 1));
  expect(Math.abs((await restingY(page, HISTORY_KEPT)) - edge)).toBeLessThanOrEqual(2);
  await expect(section).toHaveAttribute("data-at-bottom", "false");

  // The page that went left message 51 as the first row, which carries the date from now on and is higher for it.
  // Whoever comes close to it from below, while the page before it is still on its way, sees nothing move by that.
  release = await holdReads(page, MESSAGE_LIST_PATH);
  await page.getByTestId("history-scroller").evaluate((scroller) => scroller.scrollTo(0, 5 * 240));
  await expect.poll(async () => (await historyView(page)).shown[0]?.seq ?? 0).toBeLessThan(3 * HISTORY_PAGE);
  await expect(messageAt(page, HISTORY_PAGE + 1)).toHaveCount(0);
  view = await historyView(page);
  for (let turn = 0; turn < 4; turn++) {
    view = await turnWheel(page, view, -WHEEL_STEP, true);
  }
  await expect(messageAt(page, HISTORY_PAGE + 1)).toHaveCount(1);
  await expect(page.getByTestId("history-loading-older")).toBeVisible();
  // The page before it arrives: the row gives the date back, and again nothing moves.
  const close = view.shown[0];
  if (close === undefined) {
    throw new Error("no message is in view");
  }
  const near = await restingY(page, close.seq);
  await release();
  await expect(section).toHaveAttribute("data-first-seq", "1");
  await expect(section).toHaveAttribute("data-last-seq", String(HISTORY_KEPT));
  expect(Math.abs((await restingY(page, close.seq)) - near)).toBeLessThanOrEqual(2);

  // Forward again, to shortly before the end. Now every page that comes at the bottom drops one at the top.
  view = await historyView(page);
  while (view.last < total - 2 * HISTORY_PAGE) {
    view = await turnWheel(page, view, WHEEL_STEP);
  }
  expect(view.first).toBeGreaterThan(total - 2 * HISTORY_PAGE - HISTORY_KEPT);
  await expect(section).toHaveAttribute("data-at-end", "false");
  await expect(section).toHaveAttribute("data-at-bottom", "false");

  // A message that arrives now does not join what is loaded, and the history stays where it is; the button says so.
  const reading = view.shown[0];
  if (reading === undefined) {
    throw new Error("no message is in view");
  }
  await expect(page.getByTestId("history-jump-latest")).toBeVisible();
  await postMessages(bensPage, main, ["Inzwischen von Ben"]);
  await expect(page.getByTestId("new-messages")).toBeVisible();
  await expect(page.getByTestId("history-jump-latest")).toHaveCount(0);
  await expect(conversationLink(page, main.name)).toHaveAttribute("data-unread", "1");
  await expect(section).toHaveAttribute("data-last-seq", String(view.last));
  const still = (await historyView(page)).shown[0];
  expect(still?.seq).toBe(reading.seq);
  expect(Math.abs((still?.y ?? Number.NaN) - reading.y)).toBeLessThanOrEqual(2);

  // The button loads the end afresh: one page, with the message, and there it is read. While that page is on its way,
  // Anna writes from another device: the page is a message short when it arrives. The view goes to its end; the test
  // holds back what follows until the view rests there, as on a slow connection. Then the view follows that too.
  const newest = await holdResponses(page, MESSAGE_LIST_PATH);
  await page.getByTestId("new-messages").click();
  await expect.poll(() => newest.waiting()).toBe(1);
  await postMessages(page, main, ["Von Anna, anderswo"]);
  let rest = false;
  page.on("request", (request) => {
    if (request.method() === "GET" && new URL(request.url()).searchParams.has("after")) {
      rest = true;
    }
  });
  const releaseRest = await holdReads(page, MESSAGE_LIST_PATH, (url) => url.searchParams.has("after"));
  await newest.release();
  await expect(messageAt(page, total + 1)).toBeInViewport({ ratio: 1 });
  await expect(section).toHaveAttribute("data-at-bottom", "true");
  await expect.poll(() => rest).toBe(true);
  await restingY(page, total + 1);
  await releaseRest();
  await expect(bodyAt(page, total + 1)).toHaveText("Inzwischen von Ben");
  await expect(bodyAt(page, total + 2)).toHaveText("Von Anna, anderswo");
  await expect(messageAt(page, total + 2)).toBeInViewport({ ratio: 1 });
  await expect(section).toHaveAttribute("data-at-end", "true");
  await expect(section).toHaveAttribute("data-at-bottom", "true");
  await expect(section).toHaveAttribute("data-first-seq", String(total + 1 - HISTORY_PAGE + 1));
  await expect(conversationLink(page, main.name)).toHaveAttribute("data-unread", "0");
  await expect(page.getByTestId("new-messages")).toHaveCount(0);
  await expect(page.getByTestId("history-jump-latest")).toHaveCount(0);
});

test("an edit that arrives while the page with its message is loading shows up in the history afterwards", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  // Anna writes herself: her history then opens at the end.
  const posted = await postMessages(page, main, numbered(120));
  const changing = posted[68];
  if (changing === undefined) {
    throw new Error("the messages were not created");
  }
  expect(changing.seq).toBe(69);
  await page.reload();
  await expectConversation(page, main.name);
  const view = history(page);
  await expect(view).toHaveAttribute("data-first-seq", "71");
  await expect(view).toHaveAttribute("data-at-bottom", "true");

  // She pages back. The server has already answered with the older page when she changes one of her messages on another
  // device.
  const held = await holdResponses(page, MESSAGE_LIST_PATH);
  await page.getByTestId("history-scroller").hover();
  await page.mouse.wheel(0, -100_000);
  await expect(page.getByTestId("history-loading-older")).toBeVisible();
  await expect.poll(() => held.waiting()).toBeGreaterThan(0);
  await editMessage(page, main, changing, "Nachricht 69, geändert");
  // Events of the same conversation arrive in their order: once the new message is there, the change was too.
  await postMessages(bensPage, main, ["Marke"]);
  await expect(page.getByTestId("new-messages")).toBeVisible();
  await held.release();

  // The earlier page brings the old text; the change shows anyway.
  await expect(view).toHaveAttribute("data-first-seq", "21");
  await expect(async () => {
    await page.mouse.wheel(0, -200);
    await expect(messageAt(page, 69)).toBeInViewport({ timeout: 1_000 });
  }).toPass();
  await expect(bodyAt(page, 69)).toHaveText("Nachricht 69, geändert");
});

test("an edit that arrives while the history loads for the first time shows up in the history afterwards", async ({
  page,
  newSession,
}) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const open = await createChannel(page, space, `offen-${unique()}`);
  await joinChannel(bensPage, space, open);
  const [changing] = await postMessages(page, open, ["erste Fassung"]);
  if (changing === undefined) {
    throw new Error("the message was not created");
  }
  const link = conversationLink(bensPage, open.name);
  await expect(link).toHaveAttribute("data-unread", "1");

  // Ben opens the channel for the first time. Loader and view (see below) have already requested the history from the
  // server when Anna changes her message.
  const held = await holdResponses(bensPage, MESSAGE_LIST_PATH);
  await link.click();
  await expect.poll(() => held.waiting()).toBeGreaterThanOrEqual(2);
  await editMessage(page, open, changing, "zweite Fassung");
  // Events of the same conversation arrive in their order: if the sidebar counts the new message, the change was there
  // too.
  await postMessages(page, open, ["Marke"]);
  await expect(link).toHaveAttribute("data-unread", "2");
  await held.release();

  // The earlier response brings the old text; the change shows anyway.
  await expectConversation(bensPage, open.name);
  await expect(bodyAt(bensPage, 2)).toHaveText("Marke");
  await expect(bodyAt(bensPage, 1)).toHaveText("zweite Fassung");
});

test("what happened in a channel before the connection followed it shows up in the displayed history as soon as the page hears about its conversations", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const open = await createChannel(page, space, `offen-${unique()}`);
  const closed = await createChannel(page, space, `intern-${unique()}`, { private: true });
  const [changing] = await postMessages(page, open, ["erste Fassung"]);
  if (changing === undefined) {
    throw new Error("the message was not created");
  }
  // Ben's connection follows the channel only after the edit: his page misses the event about it.
  await loseEvents(bensPage, "message.updated");
  await bensPage.reload();
  await expectConversation(bensPage, main.name);
  await joinChannel(bensPage, space, open);
  await openConversation(bensPage, open.name);
  await expect(bodyAt(bensPage, 1)).toHaveText("erste Fassung");
  await editMessage(page, open, changing, "zweite Fassung");
  await postMessages(page, open, ["Marke"]);
  await expect(bodyAt(bensPage, 2)).toHaveText("Marke");
  await expect(bodyAt(bensPage, 1)).toHaveText("erste Fassung");

  // The event that tells him about other conversations arrives as soon as the connection follows them: the displayed
  // history reloads.
  await addToChannel(page, closed, bensId);
  await expect(conversationLink(bensPage, closed.name)).toBeVisible();
  await expect(bodyAt(bensPage, 1)).toHaveText("zweite Fassung");
});

test("a history that is still loading when the page hears about its conversations reloads as soon as it is visible", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const open = await createChannel(page, space, `offen-${unique()}`);
  const closed = await createChannel(page, space, `intern-${unique()}`, { private: true });
  const [changing] = await postMessages(page, open, ["erste Fassung"]);
  if (changing === undefined) {
    throw new Error("the message was not created");
  }
  // Ben's connection follows the channel only after the edit: his page misses the event about it.
  await loseEvents(bensPage, "message.updated");
  await bensPage.reload();
  await expectConversation(bensPage, main.name);
  await joinChannel(bensPage, space, open);
  const link = conversationLink(bensPage, open.name);
  await expect(link).toBeVisible();

  // He opens the channel for the first time. The loader fetches the history first; if it waits longer than the view
  // does (`defaultPendingMs`), the view fetches its page itself, bypassing the cache. Both responses are given, but
  // have not arrived and are not visible yet when Anna changes her message and adds him to another channel.
  const held = await holdResponses(bensPage, MESSAGE_LIST_PATH);
  await link.click();
  await expect.poll(() => held.waiting()).toBeGreaterThanOrEqual(2);
  await editMessage(page, open, changing, "zweite Fassung");
  await addToChannel(page, closed, bensId);
  // Once the new channel appears in the sidebar, the page has heard about its conversations.
  await expect(conversationLink(bensPage, closed.name)).toBeVisible();
  await held.release();

  // The earlier response brings the old text; once it appears, the history reloads.
  await expectConversation(bensPage, open.name);
  await expect(bodyAt(bensPage, 1)).toHaveText("zweite Fassung");
});

test("if the conversation at the URL cannot be loaded, the window carries the title of the error", async ({
  page,
  newSession,
  guard,
}) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const open = await createChannel(page, space, `offen-${unique()}`);
  await openConversation(page, open.name);
  const openPath = new URL(page.url()).pathname;

  // Ben does not belong to the channel: his page asks for it individually. An error the page does not retry by itself;
  // React reports what the view catches in the console.
  guard.allowStatus(403, CONVERSATION_PATH);
  guard.allowConsole(/^ApiError: forbidden/);
  await bensPage.route(
    (url) => CONVERSATION_PATH.test(url.pathname),
    (route) => route.fulfill(apiError(403, "forbidden")),
  );
  await bensPage.goto(openPath);
  await expect(bensPage.getByTestId("conversation").getByTestId("error-panel")).toHaveAttribute(
    "data-code",
    "forbidden",
  );
  // The error comes before the name of the space, not nothing and not the title of an earlier view.
  await expect(bensPage).toHaveTitle(new RegExp(`^.+ · ${space.name} · Nacho$`));
});

test('if sending fails, the message stays and goes out exactly once with "Try again"', async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  // Without events: the page learns what the server already has only from its responses.
  await muteEvents(page);
  await page.reload();
  await expectConversation(page, main.name);

  // The first attempt does not get out. The second reaches the server, but its response is lost.
  guard.allowConsole(/net::ERR_FAILED/);
  const fates = ["lost-request", "lost-response", "arrives", "lost-request"];
  let attempts = 0;
  // This many failed attempts have been reported to the browser; with a lost response the server has already stored the
  // message by then.
  let reported = 0;
  await page.route(
    (url) => MESSAGE_LIST_PATH.test(url.pathname),
    async (route) => {
      if (route.request().method() !== "POST") {
        await route.fallback();
        return;
      }
      const fate = fates[attempts] ?? "arrives";
      attempts += 1;
      if (fate === "arrives") {
        await route.fallback();
        return;
      }
      if (fate === "lost-response") {
        await route.fetch();
      }
      await route.abort("failed");
      reported += 1;
    },
  );
  const input = page.getByTestId("composer-input");
  const outgoing = page.getByTestId("outgoing-message");
  await input.fill("Kommt an");
  await input.press("Enter");
  await expect(outgoing).toHaveAttribute("data-status", "failed");
  await expect(outgoing.getByTestId("message-body")).toHaveText("Kommt an");
  await expect(outgoing.getByRole("alert")).toBeVisible();
  // The text is in the history, no longer in the field.
  await expectField(input).toHaveValue("");
  await expect(page.getByTestId("message")).toHaveCount(0);

  // The message still counts as failed from the first attempt: only the reported second failure shows that the server
  // has it.
  await outgoing.getByTestId("outgoing-retry").click();
  await expect.poll(() => reported).toBe(2);
  await expect(outgoing).toHaveAttribute("data-status", "failed");
  expect(attempts).toBe(2);
  expect(await storedMessages(page, main)).toHaveLength(1);

  // The third attempt carries the same ID: the server responds with the message it already has.
  await outgoing.getByTestId("outgoing-retry").click();
  await expect(bodyAt(page, 1)).toHaveText("Kommt an");
  await expect(messageAt(page, 1)).toHaveAttribute("data-own", "true");
  await expect(outgoing).toHaveCount(0);
  await expect(page.getByTestId("message")).toHaveCount(1);
  expect(await storedMessages(page, main)).toHaveLength(1);

  // Discarding removes a failed message from the history without sending it.
  await input.fill("Wird verworfen");
  await input.press("Enter");
  await expect(outgoing).toHaveAttribute("data-status", "failed");
  await outgoing.getByTestId("outgoing-discard").click();
  await expect(outgoing).toHaveCount(0);
  await expect(page.getByTestId("message")).toHaveCount(1);

  await page.reload();
  await expectConversation(page, main.name);
  await expect(bodies(page)).toHaveText(["Kommt an"]);
  await expect(outgoing).toHaveCount(0);
  expect(await storedMessages(page, main)).toHaveLength(1);
});

test("if a message arrived despite the error, its failed entry is settled as soon as the history brings it", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  // Without events: the page learns what the server already has only from its responses.
  const caughtUp = await muteEvents(page);
  await page.reload();
  await expectConversation(page, main.name);
  // Not even from one that is still on its way from loading the page.
  await caughtUp();

  // The first message reaches the server, its response is lost.
  guard.allowConsole(/net::ERR_FAILED/);
  let lost = false;
  await page.route(
    (url) => MESSAGE_LIST_PATH.test(url.pathname),
    async (route) => {
      if (route.request().method() !== "POST" || lost) {
        await route.fallback();
        return;
      }
      lost = true;
      await route.fetch();
      await route.abort("failed");
    },
  );
  const input = page.getByTestId("composer-input");
  const outgoing = page.getByTestId("outgoing-message");
  await input.fill("Kam doch an");
  await input.press("Enter");
  await expect(outgoing).toHaveAttribute("data-status", "failed");
  expect(await storedMessages(page, main)).toHaveLength(1);

  // The next one does not follow on from what is loaded: the history reloads and brings the first one along. It appears
  // once, confirmed.
  await input.fill("Zweite");
  await input.press("Enter");
  await expect(bodies(page)).toHaveText(["Kam doch an", "Zweite"]);
  await expect(messageAt(page, 1)).toHaveAttribute("data-own", "true");
  await expect(outgoing).toHaveCount(0);
});

test("after an interrupted connection the history is complete again", async ({ page, newSession }) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  // A second channel that Ben does not have open: its counter must be right after the disconnect too.
  const other = await createChannel(page, space, `nebenan-${unique()}`);
  await joinChannel(bensPage, space, other);
  await expect(conversationLink(bensPage, other.name)).toHaveAttribute("data-unread", "0");
  await sendMessage(page, "vor dem Abriss");
  await expect(bodyAt(bensPage, 1)).toHaveText("vor dem Abriss");

  // From the reload on, Ben's connection runs through the test, which cuts it.
  const line = await controlEvents(bensPage);
  await bensPage.reload();
  await expectConversation(bensPage, main.name);
  await line.cut();
  await expect(bensPage.getByTestId("connection-status")).not.toHaveAttribute("data-status", "open");

  // Ben does not hear what happens now.
  await sendMessage(page, "währenddessen eins");
  await sendMessage(page, "währenddessen zwei");
  await postMessages(page, other, ["nebenan"]);

  // Once the connection is back, the page loads what is missing.
  line.restore();
  await expect(bensPage.getByTestId("connection-status")).toHaveAttribute("data-status", "open", { timeout: 30_000 });
  await expect(bodies(bensPage)).toHaveText(["vor dem Abriss", "währenddessen eins", "währenddessen zwei"]);
  await expect(conversationLink(bensPage, other.name)).toHaveAttribute("data-unread", "1");
  await expect(conversationLink(bensPage, main.name)).toHaveAttribute("data-unread", "0");

  // And new messages arrive by themselves again, each message once.
  await sendMessage(page, "danach");
  await expect(bodyAt(bensPage, 4)).toHaveText("danach");
  await expect(bensPage.getByTestId("message")).toHaveCount(4);
});

test("the page catches up once on what happens between the start and the setup of the real-time connection", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  // Ben also belongs to a space that comes before this one in the list of his spaces.
  const id = unique();
  const elsewhere = await createSpace(bensPage, { name: `Aaa ${id}`, slug: `e2e-aaa-${id}` });
  await railItem(bensPage, space.slug).click();
  await expectInSpace(bensPage, space);
  await expectConversation(bensPage, main.name);
  // A second channel that Ben does not have open: its counter must be right afterwards too.
  const other = await createChannel(page, space, `nebenan-${unique()}`);
  await joinChannel(bensPage, space, other);
  await expect(conversationLink(bensPage, other.name)).toHaveAttribute("data-unread", "0");
  const [first] = await postMessages(page, main, ["vor dem Start"]);
  if (first === undefined) {
    throw new Error("the message was not created");
  }
  await expect(bodyAt(page, 1)).toHaveText("vor dem Start");
  await expect(bodyAt(bensPage, 1)).toHaveText("vor dem Start");

  // From the reload on, Ben's connection is only established when the test lets it.
  let connect = () => {};
  const waiting = new Promise<void>((resolve) => {
    connect = resolve;
  });
  await bensPage.routeWebSocket(/\/ws$/, async (socket) => {
    await waiting;
    socket.connectToServer();
  });
  // The space for which the start should bring the conversations along.
  const starts: (string | null)[] = [];
  bensPage.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/v1/bootstrap") {
      starts.push(url.searchParams.get("spaceId"));
    }
  });
  await bensPage.reload();
  await expect(bensPage.getByTestId("conversation-name")).toHaveText(main.name);
  await expect(history(bensPage)).toHaveAttribute("data-ready", "true");
  await expect(bodies(bensPage)).toHaveText(["vor dem Start"]);
  await expect(bensPage.getByTestId("connection-status")).not.toHaveAttribute("data-status", "open");
  expect(starts).toEqual([main.spaceId]);
  // Ben looks into the other space briefly and comes back: the page now knows the conversations of both.
  await railItem(bensPage, elsewhere.slug).click();
  await expectInSpace(bensPage, elsewhere);
  await railItem(bensPage, space.slug).click();
  await expectInSpace(bensPage, space);
  await expect(bensPage.getByTestId("conversation-name")).toHaveText(main.name);
  await expect(history(bensPage)).toHaveAttribute("data-ready", "true");
  await expect(bodies(bensPage)).toHaveText(["vor dem Start"]);

  // The start has responded, the connection is not up yet: Ben does not hear what happens now.
  await sendMessage(page, "in der Lücke");
  await postMessages(page, other, ["nebenan"]);
  await editMessage(page, main, first, "vor dem Start, dann geändert");
  await expect(bodyAt(page, 1)).toHaveText("vor dem Start, dann geändert");
  await expect(bodies(bensPage)).toHaveText(["vor dem Start"]);
  await expect(conversationLink(bensPage, other.name)).toHaveAttribute("data-unread", "0");

  // With the first greeting of the connection the page catches up on what is missing: with one request, the same as at
  // the start, for the space it shows.
  connect();
  await expect(bensPage.getByTestId("connection-status")).toHaveAttribute("data-status", "open");
  // Including the edit, which no list and no counter reveals: the visible history reloads.
  await expect(bodies(bensPage)).toHaveText(["vor dem Start, dann geändert", "in der Lücke"]);
  await expect(messageAt(bensPage, 1)).toHaveAttribute("data-edited", "true");
  await expect(conversationLink(bensPage, other.name)).toHaveAttribute("data-unread", "1");
  await expect(conversationLink(bensPage, main.name)).toHaveAttribute("data-unread", "0");
  expect(starts).toEqual([main.spaceId, main.spaceId]);

  // And new messages arrive by themselves, each message once; catching up happens only this one time.
  await sendMessage(page, "danach");
  await expect(bodyAt(bensPage, 3)).toHaveText("danach");
  await expect(bensPage.getByTestId("message")).toHaveCount(3);
  expect(starts).toHaveLength(2);
});

test("whoever opens the URL of a public channel joins it; a private one stays hidden", async ({
  page,
  newSession,
  guard,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const open = await createChannel(page, space, `offen-${unique()}`, { description: "Worum es hier geht" });
  const closed = await createChannel(page, space, `privat-${unique()}`, { private: true });
  await openConversation(page, closed.name);
  await expect(page.getByTestId("conversation-header")).toHaveAttribute("data-kind", "private");
  const closedPath = new URL(page.url()).pathname;
  await openConversation(page, open.name);
  const openPath = new URL(page.url()).pathname;
  await sendMessage(page, "Schon vor dem Beitritt da");

  // Ben belongs to neither: his sidebar only shows the main channel and the chat with himself.
  await expect(conversationLink(bensPage, main.name)).toBeVisible();
  await expect(bensPage.getByTestId("conversation-link")).toHaveCount(2);

  // The public one shows what it is about, but neither history nor composer.
  await bensPage.goto(openPath);
  await expect(bensPage.getByTestId("join-channel")).toBeVisible();
  await expect(bensPage.getByTestId("conversation-name")).toHaveText(open.name);
  await expect(bensPage.getByTestId("join-channel-description")).toHaveText("Worum es hier geht");
  await expect(bensPage.getByTestId("message-history")).toHaveCount(0);
  await expect(bensPage.getByTestId("composer")).toHaveCount(0);
  await expect(bensPage.getByTestId("conversation-link")).toHaveCount(2);

  await bensPage.getByTestId("join-channel-submit").click();
  await expectConversation(bensPage, open.name);
  await expect(bodyAt(bensPage, 1)).toHaveText("Schon vor dem Beitritt da");
  await expect(conversationLink(bensPage, open.name)).toHaveAttribute("aria-current", "page");
  await expect(bensPage.getByTestId("composer-input")).toBeVisible();
  // Anna sees without a reload that the channel has one more member, and reads what Ben writes.
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "2");
  await sendMessage(bensPage, "Jetzt bin ich dabei");
  await expect(bodyAt(page, 2)).toHaveText("Jetzt bin ich dabei");

  // The private one does not exist for Ben.
  guard.allowStatus(404, CONVERSATION_PATH);
  await bensPage.goto(closedPath);
  await expect(bensPage.getByTestId("not-found")).toBeVisible();
  await expect(bensPage.getByTestId("join-channel")).toHaveCount(0);
  await expect(bensPage.getByTestId("conversation-name")).toHaveCount(0);
  const hidden = await bensPage.getByTestId("not-found").innerText();
  // The view is the same as at a URL that never had anything behind it: it does not reveal whether the channel exists.
  await bensPage.goto(closedPath.replace(/[^/]+$/, randomUUID()));
  await expect(bensPage.getByTestId("not-found")).toBeVisible();
  expect(await bensPage.getByTestId("not-found").innerText()).toBe(hidden);
  await expect(bensPage).toHaveTitle(/Nacho/);
});

test("an archived channel can be read but accepts nothing more", async ({ page, newSession }) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, `archiv-${unique()}`);
  await joinChannel(bensPage, space, channel);
  await openConversation(page, channel.name);
  await openConversation(bensPage, channel.name);
  await sendMessage(page, "Noch schnell");
  // Only once her message shows for Ben does his history know the position for his own.
  await expect(bodyAt(bensPage, 1)).toHaveText("Noch schnell");
  await sendMessage(bensPage, "Ich auch");
  await expect(bodyAt(page, 2)).toHaveText("Ich auch");
  await expect(page.getByTestId("composer-input")).toBeVisible();

  // Anna archives while both have the channel open.
  await archiveChannel(page, channel);
  for (const view of [page, bensPage]) {
    await expect(view.getByTestId("archived-notice")).toBeVisible();
    await expect(view.getByTestId("composer")).toHaveCount(0);
    await expect(view.getByTestId("conversation-archived")).toBeVisible();
    await expect(conversationLink(view, channel.name)).toHaveAttribute("data-archived", "true");
    // The history stays readable.
    await expect(bodies(view)).toHaveText(["Noch schnell", "Ich auch"]);
  }

  // On the messages only what does not change them remains: on her own as well, and for the owner as well.
  for (const seq of [1, 2]) {
    await openMessageMenu(page, messageAt(page, seq));
    await expect(page.getByTestId("message-copy-link")).toBeVisible();
    await expect(page.getByTestId("message-mark-unread")).toBeVisible();
    await expect(page.getByTestId("message-edit")).toHaveCount(0);
    await expect(page.getByTestId("message-delete")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("message-menu-content")).toHaveCount(0);
  }

  // The read state belongs to the person, not to the channel: marking as unread works here too.
  const link = conversationLink(bensPage, channel.name);
  await expect(link).toHaveAttribute("data-unread", "0");
  await openMessageMenu(bensPage, messageAt(bensPage, 1));
  await bensPage.getByTestId("message-mark-unread").click();
  await expect(link).toHaveAttribute("data-unread", "2");
  await expect(rowOf(bensPage, bensPage.getByTestId("unread-divider")).getByTestId("message")).toHaveAttribute(
    "data-seq",
    "1",
  );
  expect(await readState(bensPage, channel)).toEqual({ lastReadSeq: 0, unreadCount: 2 });
});

test("a direct message is named after the other person and counts unread messages like a channel", async ({
  page,
  newSession,
}) => {
  const { anna, ben, space, bensPage } = await spaceWithTwo(page, newSession);
  await openDirect(page, space, [await ownMemberId(bensPage, space)]);

  // For Anna it appears under Ben's name without a reload.
  const annasLink = conversationLink(page, ben.name);
  await expect(annasLink).toHaveAttribute("data-kind", "dm");
  // Next to it stands only the chat with herself.
  await expect(page.getByTestId("direct-list").getByTestId("conversation-link")).toHaveCount(2);
  await openConversation(page, ben.name);
  await expect(page.getByTestId("conversation-header")).toHaveAttribute("data-kind", "dm");
  await expect(page).toHaveTitle(`${ben.name} · ${space.name} · Nacho`);
  await sendMessage(page, "Unter vier Augen");

  // For Ben under Anna's, with the counter.
  const bensLink = conversationLink(bensPage, anna.name);
  await expect(bensLink).toHaveAttribute("data-kind", "dm");
  await expect(bensLink).toHaveAttribute("data-unread", "1");
  await expect(railItem(bensPage, space.slug)).toHaveAttribute("data-unread", "1");
  await openConversation(bensPage, anna.name);
  await expect(bodyAt(bensPage, 1)).toHaveText("Unter vier Augen");
  await expect(bensLink).toHaveAttribute("data-unread", "0");
  await sendMessage(bensPage, "Hallo zurück");
  await expect(bodyAt(page, 2)).toHaveText("Hallo zurück");
});
