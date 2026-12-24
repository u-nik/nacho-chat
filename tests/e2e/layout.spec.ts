import type { Locator } from "@playwright/test";
import { controlEvents, openProfile, openSpaceMenu } from "./support/app.ts";
import {
  conversationLink,
  expectConversation,
  openDirect,
  openMessageMenu,
  ownMemberId,
  sendMessage,
  spaceWithTwo,
} from "./support/chat.ts";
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
