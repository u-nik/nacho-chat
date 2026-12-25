import type { Locator } from "@playwright/test";
import { controlEvents, openProfile, openSpaceMenu } from "./support/app.ts";
import {
  bodyAt,
  conversationLink,
  expectConversation,
  history,
  openDirect,
  openMessageMenu,
  ownMemberId,
  sendMessage,
  spaceWithTwo,
} from "./support/chat.ts";
import { expectField, projectComposer } from "./support/composer.ts";
import { expect, test } from "./support/fixtures.ts";
import { presence } from "./support/interaction.ts";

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
