import type { Locator, Page } from "@playwright/test";
import { controlEvents, openProfile, openSpaceMenu } from "./support/app.ts";
import { expectFloatingBars, expectStrips } from "./support/bars.ts";
import {
  bodyAt,
  conversationLink,
  expectConversation,
  history,
  numbered,
  openDirect,
  openMessageMenu,
  ownMemberId,
  postMessages,
  postReplies,
  sendMessage,
  spaceWithTwo,
} from "./support/chat.ts";
import { expectField, projectComposer } from "./support/composer.ts";
import { expect, test } from "./support/fixtures.ts";
import { inHistory, openThread, presence, replyAt, thread } from "./support/interaction.ts";
import { fakeBrowser } from "./support/notifications.ts";

// The layout of docs/specification.md 3.16 (since v0.39): the shell, the floating panels, the sidebar and the composer.

/** What between a panel and the Space's columns cuts off the panel's shadow. */
function clipping(panel: Locator): Promise<string[]> {
  return panel.evaluate((node) => {
    const clipped: string[] = [];
    for (let up = node.parentElement; up !== null && up.dataset.testid !== "space-columns"; up = up.parentElement) {
      if (getComputedStyle(up).overflow !== "visible") {
        clipped.push(up.dataset.testid ?? up.tagName);
      }
    }
    return clipped;
  });
}

test("rail and sidebar lie on the shell, the conversation floats on it, and in a narrow window it fills the width", async ({
  page,
  newSession,
}) => {
  await spaceWithTwo(page, newSession);
  await expect(page.getByTestId("app-shell")).toHaveCSS("background-image", /radial-gradient/);
  // Neither has a background of its own: the glow shows through.
  await expect(page.getByTestId("space-rail")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(page.getByTestId("space-sidebar")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  const conversation = page.getByTestId("conversation");
  await expect(conversation).toHaveCSS("border-top-left-radius", "14px");
  await expect(conversation).not.toHaveCSS("box-shadow", "none");
  expect(await clipping(conversation)).toEqual([]);
  // So does the column on the right, where the pins open in place of a thread.
  await page.getByTestId("conversation-pins").click();
  const pins = page.getByTestId("pins");
  await expect(pins).not.toHaveCSS("box-shadow", "none");
  expect(await clipping(pins)).toEqual([]);
  await page.getByTestId("pins-close").click();
  await expect(pins).toHaveCount(0);

  // Outside a Space too, a panel floats 8 px from the window's edge.
  const size = page.viewportSize();
  await openProfile(page);
  const profile = await page.getByTestId("profile").boundingBox();
  expect(profile?.y).toBe(8);
  expect((profile?.x ?? 0) + (profile?.width ?? 0)).toBe((size?.width ?? 0) - 8);
  await page.goBack();
  // So does a page with a card in the middle, here for a Space that does not exist.
  await page.goto("/s/no-such-space");
  const missing = await page.getByTestId("space-not-found").boundingBox();
  expect(missing?.y).toBe(8);
  await page.goBack();
  await expect(conversation).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("app-shell")).toHaveAttribute("data-layout", "narrow");
  await expect(conversation).toHaveCSS("border-top-left-radius", "0px");
  await expect(conversation).toHaveCSS("box-shadow", "none");
});

test("the connection shows only while it is missing, as a notice that screen readers hear", async ({
  page,
  newSession,
}) => {
  const { space, main } = await spaceWithTwo(page, newSession);
  const line = await controlEvents(page);
  await page.reload();
  await expectConversation(page, main.name);
  // Connected, nothing says so: the rail's foot shows the account with one's presence and no second dot.
  const connection = page.getByTestId("connection-status");
  await expect(connection).toBeEmpty();
  const rail = page.getByTestId("space-rail");
  await expect(rail.getByRole("status")).toHaveCount(0);
  await expect(presence(rail, await ownMemberId(page, space))).toHaveAttribute("data-status", "online");

  await line.cut();
  await expect(page.getByTestId("connection-banner")).toBeVisible();
  // The region was there before the notice, and the notice is in the accessibility tree: that is what is announced.
  await expect(page.getByRole("status").filter({ has: page.getByTestId("connection-banner") })).toHaveText(
    "Keine Verbindung. Nacho versucht es erneut.",
  );

  line.restore();
  await expect(connection).toHaveAttribute("data-status", "open", { timeout: 30_000 });
  await expect(connection).toBeEmpty();
});

test("the bars above the content float like the panels below them, alone and together, and are strips in a narrow window", async ({
  page,
  newSession,
}) => {
  await fakeBrowser(page, { access: "default" });
  const line = await controlEvents(page);
  await spaceWithTwo(page, newSession);
  const conversation = page.getByTestId("conversation");
  await expectFloatingBars(page, ["notification-prompt"], conversation);

  await line.cut();
  await expectFloatingBars(page, ["connection-banner", "notification-prompt"], conversation);
  await page.emulateMedia({ colorScheme: "dark" });
  await expectFloatingBars(page, ["connection-banner", "notification-prompt"], conversation);
  const wide = page.viewportSize();
  await expectStrips(page, ["connection-banner", "notification-prompt"]);
  await page.setViewportSize(wide ?? { width: 1280, height: 720 });

  await page.getByTestId("notification-prompt-dismiss").click();
  await expect(page.getByTestId("notification-prompt")).toHaveCount(0);
  await expectFloatingBars(page, ["connection-banner"], conversation);
  // Without a bar, nothing is left of it: the content stands 8 px below the window's edge.
  line.restore();
  await expect(page.getByTestId("connection-status")).toBeEmpty({ timeout: 30_000 });
  await expectFloatingBars(page, [], conversation);
});

/** A channel with 40 messages, and beside it the thread of the last one with 40 replies. */
async function spaceWithThread(page: Page, newSession: () => Promise<Page>): Promise<void> {
  const { main } = await spaceWithTwo(page, newSession);
  const last = (await postMessages(page, main, numbered(40))).at(-1);
  if (last === undefined) {
    throw new Error("no message was created");
  }
  await postReplies(page, main, last, numbered(40, "Antwort"));
  await expect(bodyAt(page, 40)).toHaveText("Nachricht 40");
  await openThread(page, inHistory(page, 40));
}

/** Scrolls the list until this much of the message lies above its upper edge. */
async function scrollPast(message: Locator, hidden: number): Promise<void> {
  const step = () =>
    message.evaluate((row, wanted) => {
      const scroller = row.closest('[data-testid$="-scroller"]');
      if (scroller === null) {
        throw new Error("the message is in no list");
      }
      const off = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top + wanted;
      scroller.scrollTop += off;
      return Math.round(off);
    }, hidden);
  await expect.poll(step).toBe(0);
}

/** Whether nothing lies over the actions this far below their upper edge. */
function uncovered(actions: Locator, below: number): Promise<boolean> {
  return actions.evaluate((node, distance) => {
    const { left, top, width } = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(left + width / 2, top + distance));
  }, below);
}

/**
 * Hovers the part of the message that is in view: its actions lie inside the list, and nothing lies over them. Returns
 * how far they are from the upper edge of the list and from that of the message.
 */
async function wholeActions(page: Page, message: Locator, scroller: Locator): Promise<{ list: number; row: number }> {
  const actions = message.getByTestId("message-actions");
  const [row, view] = [await message.boundingBox(), await scroller.boundingBox()];
  if (row === null || view === null) {
    throw new Error("the message or its list is not shown");
  }
  // Not `hover()`: it would scroll the message into view first.
  await page.mouse.move(row.x + 100, Math.max(row.y, view.y) + 2);
  await expect(actions).toHaveCSS("opacity", "1");
  const box = await actions.boundingBox();
  if (box === null) {
    throw new Error("the actions are not shown");
  }
  expect(box.y).toBeGreaterThanOrEqual(view.y);
  expect(box.y + box.height).toBeLessThanOrEqual(view.y + view.height);
  expect(await uncovered(actions, 2)).toBe(true);
  expect(await uncovered(actions, box.height - 2)).toBe(true);
  return { list: box.y - view.y, row: box.y - row.y };
}

/** Takes the mouse away and returns the highest place of the actions in the frames in which they can still be seen. */
async function highestWhileFading(page: Page, message: Locator): Promise<number> {
  await message.getByTestId("message-actions").evaluate((node) => {
    const sampled = new Promise<number>((resolve) => {
      let highest = Number.POSITIVE_INFINITY;
      const sample = () => {
        if (getComputedStyle(node).opacity === "0") {
          resolve(highest);
          return;
        }
        highest = Math.min(highest, node.getBoundingClientRect().top);
        requestAnimationFrame(sample);
      };
      sample();
    });
    Object.assign(window, { actionsSampled: sampled });
  });
  await page.mouse.move(0, 0);
  return page.evaluate(() => (window as unknown as { actionsSampled: Promise<number> }).actionsSampled);
}

test("a message's actions are never cut off at the upper edge of the thread or the history", async ({
  page,
  newSession,
}) => {
  await spaceWithThread(page, newSession);

  // The first message of the thread.
  const replies = thread(page).getByTestId("thread-scroller");
  await replies.evaluate((node) => node.scrollTo(0, 0));
  const root = thread(page).getByTestId("thread-root").getByTestId("message");
  expect((await wholeActions(page, root, replies)).list).toBeCloseTo(4, 1);
  // They keep their place until they have faded out.
  const top = (await root.getByTestId("message-actions").boundingBox())?.y ?? Number.NaN;
  expect(await highestWhileFading(page, root)).toBeCloseTo(top, 1);

  for (const [at, scroller] of [
    [(number: number) => replyAt(page, number), replies],
    [(number: number) => inHistory(page, number), page.getByTestId("history-scroller")],
  ] as const) {
    const message = at(20);
    // One at the upper edge, and one of which only a few pixels are left. The message after it has the focus: its
    // actions show too, and those of the message under the mouse lie above them.
    await at(21).getByTestId("message-react").focus();
    for (const hidden of [0, 12, 26]) {
      await scrollPast(message, hidden);
      expect((await wholeActions(page, message, scroller)).list).toBeCloseTo(4, 1);
    }
    // With room above the message, they cover none of its text: they stand half above it.
    await scrollPast(message, -100);
    expect((await wholeActions(page, message, scroller)).row).toBeCloseTo(-20, 1);
    // Nor does the message under the mouse cover those of the one after it, which reach 20 px into it.
    expect(await uncovered(at(21).getByTestId("message-actions"), 16)).toBe(true);
  }
});

test("from the keyboard, the actions of a message out of view bring the message with them", async ({
  page,
  newSession,
}) => {
  await spaceWithThread(page, newSession);
  for (const [at, scroller] of [
    [(number: number) => replyAt(page, number), thread(page).getByTestId("thread-scroller")],
    [(number: number) => inHistory(page, number), page.getByTestId("history-scroller")],
  ] as const) {
    const message = at(20);
    await scrollPast(message, 60);
    // Back from a message after it, whose own actions are in view.
    await at(22).getByTestId("message-react").focus();
    await expect(async () => {
      await page.keyboard.press("Shift+Tab");
      await expect(message.getByTestId("message-menu")).toBeFocused({ timeout: 100 });
    }).toPass();
    await expect(message.getByTestId("message-actions")).toHaveCSS("opacity", "1");
    const [row, actions, view] = [
      await message.boundingBox(),
      await message.getByTestId("message-actions").boundingBox(),
      await scroller.boundingBox(),
    ];
    expect(actions?.y).toBeGreaterThanOrEqual(view?.y ?? Number.NaN);
    expect((row?.y ?? 0) - (actions?.y ?? 0)).toBeCloseTo(20, 1);

    // The other way, to the message right below the view.
    const next = at(21);
    await scrollPast(next, -(view?.height ?? Number.NaN));
    await expect(async () => {
      await page.keyboard.press("Tab");
      await expect(next.getByTestId("message-react")).toBeFocused({ timeout: 100 });
    }).toPass();
    const below = await next.boundingBox();
    expect((below?.y ?? Number.NaN) + (below?.height ?? 0)).toBeLessThanOrEqual((view?.y ?? 0) + (view?.height ?? 0));
  }
});

test("closing the menu or the emoji of a long message with a key leaves the reading position where it is", async ({
  page,
  newSession,
}) => {
  const { main } = await spaceWithTwo(page, newSession);
  await postMessages(page, main, [numbered(60, "Zeile").join("\n"), "zwei", "drei", "vier"]);
  await expect(bodyAt(page, 4)).toHaveText("vier");
  const scroller = page.getByTestId("history-scroller");
  const fromEnd = () => scroller.evaluate((node) => Math.round(node.scrollHeight - node.clientHeight - node.scrollTop));
  await expect.poll(fromEnd).toBe(0);
  const message = inHistory(page, 1);
  for (const [button, layer] of [
    ["message-menu", "message-menu-content"],
    ["message-react", "emoji-picker"],
  ] as const) {
    expect((await wholeActions(page, message, scroller)).list).toBeCloseTo(4, 1);
    await message.getByTestId(button).click();
    await expect(page.getByTestId(layer)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(message.getByTestId(button)).toBeFocused();
    expect(await fromEnd()).toBe(0);
  }
});

test("the Space menu holds the administration; the current entry floats; a direct message shows its counterpart", async ({
  page,
  newSession,
}) => {
  const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);

  // The owner finds every view of the administration and the colors there; Escape returns to the Space's name.
  await openSpaceMenu(page);
  for (const entry of ["nav-members", "nav-groups", "nav-invitations", "nav-integrations", "nav-settings"]) {
    await expect(page.getByTestId(entry)).toBeVisible();
  }
  await expect(page.getByTestId("space-colors-link")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("space-menu-content")).toBeHidden();
  await expect(page.getByTestId("space-menu")).toBeFocused();

  const current = conversationLink(page, main.name);
  await expect(current).toHaveAttribute("aria-current", "page");
  await expect(current).not.toHaveCSS("box-shadow", "none");

  // A direct message carries the counterpart's avatar, with one letter on their tone and their presence at its corner.
  const bensId = await ownMemberId(bensPage, space);
  await openDirect(page, space, [bensId]);
  const avatar = conversationLink(page, ben.name).getByTestId("conversation-avatar");
  await expect(avatar.getByTestId("avatar")).toHaveAttribute("data-tone", /^[1-6]$/);
  await expect(avatar.getByTestId("avatar")).toHaveText(ben.name.charAt(0));
  await expect(presence(avatar, bensId)).toHaveAttribute("data-status", "online");
});

test("the composer is one box with the focus ring around it, Send stands out once a message can go, and the menu stays a dropdown", async ({
  page,
  newSession,
}) => {
  await spaceWithTwo(page, newSession);
  const box = page.getByTestId("composer-box");
  const input = page.getByTestId("composer-input");
  const send = page.getByTestId("composer-send");
  await expect(send).toHaveCSS("background-image", "none");

  // The ring goes around the whole box, not around the field inside it.
  await input.focus();
  await expect(box).toHaveCSS("outline-style", "solid");
  await expect(input).toHaveCSS("outline-style", "none");
  await input.fill("Hallo");
  await expect(send).toHaveCSS("background-image", /linear-gradient/);

  // Side by side a message's menu opens at the message, not as a sheet from the bottom.
  const message = await sendMessage(page, "Hallo");
  await openMessageMenu(page, message);
  await expect(page.getByTestId("message-menu-content")).toHaveAttribute("data-slot", "dropdown-menu-content");
});

test("the composer is one line high until someone writes in it, with a draft too", async ({ page, newSession }) => {
  await spaceWithTwo(page, newSession);
  const message = await sendMessage(page, "Doppelklick");
  await page.reload();
  const composer = page.getByTestId("composer");
  const box = composer.getByTestId("composer-box");
  const input = composer.getByTestId("composer-input");
  const toolbar = composer.getByTestId("composer-toolbar");
  const heightOf = async () => (await box.boundingBox())?.height ?? 0;
  await expect(input).toHaveAttribute("data-field", projectComposer() === "rich" ? "rich" : "text");
  await expect(composer).toHaveAttribute("data-active", "false");
  await expect(toolbar).toBeHidden();
  const rest = await heightOf();
  expect(rest).toBeLessThanOrEqual(52);

  // A button of the composer does its work without the composer growing.
  await composer.getByTestId("composer-attach").focus();
  await expect(composer).toHaveAttribute("data-active", "false");

  // In the field, the toolbar shows, and the text has room; the history keeps its end in view.
  await input.click();
  await expect(composer).toHaveAttribute("data-active", "true");
  await expect(toolbar).toBeVisible();
  await input.fill("Zeile eins\nZeile zwei\nZeile drei");
  await expect.poll(heightOf).toBeGreaterThan(rest + 48);
  await expect(history(page)).toHaveAttribute("data-at-bottom", "true");

  // A menu of the composer belongs to it, although it lies elsewhere on the page.
  await composer.getByTestId("composer-emoji").click();
  await expect(page.getByTestId("emoji-search")).toBeFocused();
  await page.waitForTimeout(500);
  await expect(composer).toHaveAttribute("data-active", "true");
  await page.keyboard.press("Escape");
  await expect(input).toBeFocused();

  // Whoever presses in the history finds what they pressed on in the same place until they let go, and with the second
  // press of a double click as well: the word is selected.
  const word = await bodyAt(page, Number(await message.getAttribute("data-seq"))).boundingBox();
  const at = { x: (word?.x ?? 0) + 12, y: (word?.y ?? 0) + (word?.height ?? 0) / 2 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.waitForTimeout(500);
  await expect(composer).toHaveAttribute("data-active", "true");
  await page.mouse.up();
  await page.mouse.dblclick(at.x, at.y);
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("Doppelklick");

  // Then the composer is one line again: the draft stays, and Send stays in reach.
  await expect(composer).toHaveAttribute("data-active", "false");

  // A menu on a message stays where it opened, and with it what the person is about to click on.
  await input.click();
  await expect(composer).toHaveAttribute("data-active", "true");
  await openMessageMenu(page, message);
  const row = await message.boundingBox();
  await page.waitForTimeout(700);
  expect(await message.boundingBox()).toEqual(row);
  await expect(composer).toHaveAttribute("data-active", "true");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("message-menu-content")).toHaveCount(0);
  await expect(composer).toHaveAttribute("data-active", "false");
  expect(await message.boundingBox()).not.toEqual(row);

  // On a Mac, the browser reports no release for a right click that opens its own menu.
  await input.hover();
  await page.mouse.down({ button: "right" });
  await expect(composer).toHaveAttribute("data-active", "true");
  await page.mouse.up({ button: "right" });
  await input.blur();
  await expect(composer).toHaveAttribute("data-active", "false");
  expect(await heightOf()).toBe(rest);
  await expect(toolbar).toBeHidden();
  await expectField(input).toHaveValue("Zeile eins\nZeile zwei\nZeile drei");
  expect(await input.evaluate((element) => element.scrollTop)).toBe(0);
  await expect(history(page)).toHaveAttribute("data-at-bottom", "true");
  await composer.getByTestId("composer-send").click();
  await expect(bodyAt(page, 2)).toHaveText(/Zeile drei$/);
  await expect(composer).toHaveAttribute("data-active", "false");
  expect(await heightOf()).toBe(rest);
});
