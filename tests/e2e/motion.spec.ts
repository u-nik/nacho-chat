import type { Locator } from "@playwright/test";
import { createSpace, openView, signUp } from "./support/app.ts";
import {
  conversationLink,
  createChannel,
  history,
  joinChannel,
  mainChannel,
  messageAt,
  openConversation,
  openMessageMenu,
  postMessages,
  postReply,
  spaceWithTwo,
  untilFound,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/sign-in.ts";

// Motion (docs/specification.md 3.16, apps/web/DESIGN.md "Focus and motion"): what moves and when, and that nothing
// moves with reduced motion.

/** The animation an element has; "none" without one. */
function animation(element: Locator): Promise<string> {
  return element.evaluate((node) => getComputedStyle(node).animationName);
}

test("a message rises in only when it arrives live: not one's own, not after loading, not with reduced motion", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const [first] = await postMessages(page, main, ["Von Anna"]);
  if (first === undefined) {
    throw new Error("the message was not created");
  }
  await expect(messageAt(page, first.seq)).toHaveAttribute("data-live", "false");
  const arrived = messageAt(bensPage, first.seq);
  await expect(arrived).toHaveAttribute("data-live", "true");
  expect(await animation(arrived)).toBe("rise");

  // Loaded anew, the same message stays where it is.
  await bensPage.reload();
  await expect(messageAt(bensPage, first.seq)).toHaveAttribute("data-live", "false");
  expect(await animation(messageAt(bensPage, first.seq))).toBe("none");

  // With reduced motion it arrives just the same, without moving.
  await bensPage.emulateMedia({ reducedMotion: "reduce" });
  const [second] = await postMessages(page, main, ["Noch einmal"]);
  if (second === undefined) {
    throw new Error("the message was not created");
  }
  const still = messageAt(bensPage, second.seq);
  await expect(still).toHaveAttribute("data-live", "true");
  expect(await animation(still)).toBe("none");
});

test("a counter pops when its number changes, not when it first shows, not for the conversation being read and not with reduced motion", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  await openView(bensPage, "members");
  await postMessages(page, main, ["Eins"]);
  const counter = conversationLink(bensPage, main.name).getByTestId("unread-count");
  const rail = bensPage.getByTestId("space-unread");
  await expect(counter).toHaveText("1");
  await expect(rail).toHaveText("1");
  expect(await animation(counter)).toBe("pop");
  expect(await animation(rail)).toBe("pop");

  // After loading, the same numbers simply show.
  await bensPage.reload();
  await expect(counter).toHaveText("1");
  await expect(rail).toHaveText("1");
  expect(await animation(counter)).toBe("none");
  expect(await animation(rail)).toBe("none");

  // While Ben reads a conversation of the Space, what changes there would pop and vanish with every message until the
  // read state comes back: the rail does not pop then, another conversation's counter does.
  const other = await createChannel(page, space, "projekt");
  await joinChannel(bensPage, space, other);
  await openConversation(bensPage, main.name);
  await expect(rail).toHaveCount(0);
  await postMessages(page, other, ["Zwei"]);
  const otherCounter = conversationLink(bensPage, "projekt").getByTestId("unread-count");
  await expect(otherCounter).toHaveText("1");
  await expect(rail).toHaveText("1");
  expect(await animation(otherCounter)).toBe("pop");
  expect(await animation(rail)).toBe("none");

  // With reduced motion the new number simply shows, without growing into place.
  await bensPage.emulateMedia({ reducedMotion: "reduce" });
  await postMessages(page, other, ["Drei"]);
  await expect(otherCounter).toHaveText("2");
  expect(await animation(otherCounter)).toBe("none");
});

test("a menu opens with an animation and closes without one; with reduced motion it stands still, and a permalink's message takes focus", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  const [target] = await postMessages(page, main, ["Ziel"]);
  if (target === undefined) {
    throw new Error("the message was not created");
  }
  const message = messageAt(page, target.seq);

  // A permalink's message flashes, and focus stays where it is.
  await page.goto(target.permalink);
  await expect(message).toHaveAttribute("data-highlighted", "true");
  expect(await animation(message)).toBe("flash");
  await expect(history(page)).toHaveAttribute("data-ready", "true");
  await expect(message).not.toBeFocused();

  // The toolbar stays while its menu closes from the keyboard and focus returns to the menu's button: it does not blink.
  const toolbar = message.getByTestId("message-actions");
  await message.getByTestId("message-menu").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("message-menu-content")).toBeVisible();
  await expect.poll(() => toolbar.evaluate((node) => getComputedStyle(node).opacity)).toBe("1");
  // Sampled in every frame from before the key until well after focus is back.
  await toolbar.evaluate((node) => {
    const sampled = new Promise<number>((resolve) => {
      let lowest = 1;
      const start = performance.now();
      const sample = () => {
        lowest = Math.min(lowest, Number(getComputedStyle(node).opacity));
        if (performance.now() - start < 300) {
          requestAnimationFrame(sample);
        } else {
          resolve(lowest);
        }
      };
      requestAnimationFrame(sample);
    });
    Object.assign(window, { toolbarSampled: sampled });
  });
  await page.keyboard.press("Escape");
  expect(await page.evaluate(() => (window as unknown as { toolbarSampled: Promise<number> }).toolbarSampled)).toBe(1);
  await expect(message.getByTestId("message-menu")).toBeFocused();
  await page.getByTestId("composer-input").focus();

  await openMessageMenu(page, message);
  const menu = page.getByTestId("message-menu-content");
  expect(await animation(menu)).toBe("open");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await openMessageMenu(page, message);
  expect(await animation(menu)).toBe("none");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  // Now it does not flash: it takes focus, and its ring shows also when a click led there.
  await untilFound(page, main.spaceId, "Ziel", 1);
  await page.goto(`/s/${space.slug}/search?q=Ziel`);
  await page.getByTestId("search-hit-link").click();
  await expect(message).toHaveAttribute("data-highlighted", "true");
  expect(await animation(message)).toBe("none");
  await expect(message).toBeFocused();
  expect(await message.evaluate((node) => getComputedStyle(node).outlineStyle)).toBe("solid");
  // Once focus leaves it, it is an ordinary row again.
  await page.getByTestId("composer-input").click();
  await expect(message).not.toHaveAttribute("tabindex");

  // In a thread, the reply a permalink leads to takes focus the same way, not the message it answers, at which the
  // history next to it opens: also when the thread is loaded already and shows before the history is in place.
  const reply = await postReply(page, main, target, "Antwort");
  const linkedReply = page.getByTestId("thread").locator(`[data-message-id="${reply.id}"]`);
  await page.goto(reply.permalink);
  await expect(history(page)).toHaveAttribute("data-ready", "true");
  await expect(linkedReply).toBeFocused();
  await untilFound(page, main.spaceId, "Antwort", 1);
  await page.goto(`/s/${space.slug}/search?q=Antwort`);
  for (const visit of ["loads the thread", "finds it loaded"]) {
    await page.getByTestId("search-hit-link").click();
    await expect(history(page), visit).toHaveAttribute("data-ready", "true");
    await expect(linkedReply, visit).toBeFocused();
    await page.goBack();
  }
});
