import type { Page } from "@playwright/test";
import { apiError, cancelAlert, confirmAlert, errorToast } from "./support/app.ts";
import {
  archiveChannel,
  createChannel,
  expectConversation,
  openDirect,
  ownMemberId,
  spaceWithTwo,
} from "./support/chat.ts";
import { addLink, expectLinks, linkEntry } from "./support/conversation.ts";
import { expect, test } from "./support/fixtures.ts";
import { afterDeferredWork, pickEmoji } from "./support/interaction.ts";

// The links below a conversation's header (docs/specification.md 3.33): everybody who writes in the conversation adds,
// changes, moves and removes them, for everybody in it.

const LINKS_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/links$/;
const LINK_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/links\/[^/]+$/;
const POSITION_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/links\/[^/]+\/position$/;

/** Opens "Add link" in the menu of the open conversation. */
async function openAddLink(page: Page): Promise<void> {
  await page.getByTestId("conversation-menu").click();
  await page.getByTestId("conversation-menu-add-link").click();
  await expect(page.getByTestId("link-title-input")).toBeFocused();
}

/** Chooses an entry of a link's menu with the keyboard alone. */
async function chooseByKeyboard(page: Page, title: string, entry: string): Promise<void> {
  // A dialog that has just closed hands focus back first.
  await afterDeferredWork(page);
  // From the link itself, Tab leads to its menu.
  await linkEntry(page, title).getByTestId("link-open").focus();
  await page.keyboard.press("Tab");
  await expect(linkEntry(page, title).getByTestId("link-menu")).toBeFocused();
  await page.keyboard.press("Enter");
  const item = page.getByTestId(entry);
  await expect(page.getByTestId("link-edit")).toBeFocused();
  for (let presses = 0; presses < 4 && !(await item.evaluate((node) => node === document.activeElement)); presses++) {
    await page.keyboard.press("ArrowDown");
    // The menu moves focus after the key.
    await afterDeferredWork(page);
  }
  await expect(item).toBeFocused();
  await page.keyboard.press("Enter");
}

test("links are added, moved with the keyboard, changed and removed, and everybody in the conversation sees it at once", async ({
  page,
  newSession,
}) => {
  const { bensPage } = await spaceWithTwo(page, newSession);
  // Without links there is no row; the conversation's menu adds the first one.
  await expect(page.getByTestId("conversation-menu")).toBeVisible();
  await expect(page.getByTestId("links")).toHaveCount(0);

  await openAddLink(page);
  const dialog = page.getByTestId("create-link-dialog");
  const submit = dialog.getByTestId("create-link-submit");
  await submit.click();
  await expect(dialog.getByTestId("link-title-input-error")).toHaveAttribute("data-code", "required");
  await expect(dialog.getByTestId("link-url-input-error")).toHaveAttribute("data-code", "required");
  await dialog.getByTestId("link-title-input").fill("Handbuch");
  await dialog.getByTestId("link-url-input").fill("javascript:alert(1)");
  await submit.click();
  await expect(dialog.getByTestId("link-url-input-error")).toHaveAttribute("data-code", "invalid");
  await expect(dialog.getByTestId("link-title-input-error")).toHaveCount(0);
  // An address without a scheme is a web address, and an emoji may stand in front of the title.
  await dialog.getByTestId("link-url-input").fill("example.com/handbuch");
  await dialog.getByTestId("link-emoji").click();
  await pickEmoji(page, "augen", "👀");
  await expect(dialog.getByTestId("link-title-input")).toBeFocused();
  await submit.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("conversation-menu")).toBeFocused();

  // Both see the row; the link opens in a new tab that knows nothing of this one.
  for (const person of [page, bensPage]) {
    const link = linkEntry(person, "Handbuch").getByTestId("link-open");
    await expect(link).toBeVisible();
    await expect(link).toContainText("👀");
    await expect(link).toHaveAttribute("href", "https://example.com/handbuch");
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  }
  // Nothing was posted for it.
  await expect(bensPage.getByTestId("message")).toHaveCount(0);

  // Ben adds one as well, at the end of the row.
  await bensPage.getByTestId("link-add").click();
  await bensPage.getByTestId("link-title-input").fill("Wiki");
  await bensPage.getByTestId("link-url-input").fill("http://wiki.example.com");
  await bensPage.getByTestId("create-link-submit").click();
  await expectLinks(page, ["Handbuch", "Wiki"]);
  await expect(bensPage.getByTestId("link-add")).toBeFocused();

  // Anna moves her link with the keyboard; focus stays with it.
  await chooseByKeyboard(page, "Handbuch", "link-move-right");
  await expectLinks(page, ["Wiki", "Handbuch"]);
  await expect(linkEntry(page, "Handbuch").getByTestId("link-menu")).toBeFocused();
  await expectLinks(bensPage, ["Wiki", "Handbuch"]);

  // Ben changes the link that Anna added: the title, and the emoji goes.
  await chooseByKeyboard(bensPage, "Handbuch", "link-edit");
  const edit = bensPage.getByTestId("edit-link-dialog");
  await expect(edit.getByTestId("link-url-input")).toHaveValue("https://example.com/handbuch");
  await edit.getByTestId("link-title-input").fill("Handbuch für alle");
  await edit.getByTestId("link-emoji-remove").click();
  await edit.getByTestId("edit-link-submit").click();
  await expect(edit).toBeHidden();
  await expectLinks(page, ["Wiki", "Handbuch für alle"]);
  await expect(linkEntry(page, "Handbuch für alle").getByTestId("link-open")).not.toContainText("👀");

  // Removing asks first, since the link goes for everybody. With the last one, the row goes.
  await chooseByKeyboard(page, "Wiki", "link-remove");
  await cancelAlert(page);
  await expectLinks(page, ["Wiki", "Handbuch für alle"]);
  await chooseByKeyboard(page, "Wiki", "link-remove");
  await confirmAlert(page);
  await expectLinks(page, ["Handbuch für alle"]);
  await expectLinks(bensPage, ["Handbuch für alle"]);
  await chooseByKeyboard(page, "Handbuch für alle", "link-remove");
  await confirmAlert(page);
  await expect(page.getByTestId("links")).toHaveCount(0);
  await expect(bensPage.getByTestId("links")).toHaveCount(0);
  // Focus did not fall to the start of the page.
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
});

test("a link is dragged to its place, and the row keeps the order after a reload", async ({ page, newSession }) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  for (const title of ["Eins", "Zwei", "Drei"]) {
    await addLink(page, main, title);
  }
  await expectLinks(page, ["Eins", "Zwei", "Drei"]);
  // Over the first half of a link the dragged one goes before it, over the second half after it.
  await linkEntry(page, "Drei")
    .getByTestId("link-open")
    .dragTo(linkEntry(page, "Eins"), { targetPosition: { x: 4, y: 12 } });
  await expectLinks(page, ["Drei", "Eins", "Zwei"]);
  const target = await linkEntry(page, "Zwei").boundingBox();
  await linkEntry(page, "Drei")
    .getByTestId("link-open")
    .dragTo(linkEntry(page, "Zwei"), { targetPosition: { x: (target?.width ?? 0) - 4, y: 12 } });
  await expectLinks(page, ["Eins", "Zwei", "Drei"]);
  await linkEntry(page, "Eins")
    .getByTestId("link-open")
    .dragTo(linkEntry(page, "Zwei"), { targetPosition: { x: (target?.width ?? 0) - 4, y: 12 } });
  await expectLinks(page, ["Zwei", "Eins", "Drei"]);
  await expectLinks(bensPage, ["Zwei", "Eins", "Drei"]);
  await bensPage.reload();
  await expectLinks(bensPage, ["Zwei", "Eins", "Drei"]);
});

test("whoever saves a link that somebody else has changed meanwhile decides whose words count", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  await addLink(page, main, "Plan");
  await linkEntry(page, "Plan").hover();
  await linkEntry(page, "Plan").getByTestId("link-menu").click();
  await page.getByTestId("link-edit").click();
  await page.getByTestId("link-title-input").fill("Annas Plan");
  await linkEntry(bensPage, "Plan").hover();
  await linkEntry(bensPage, "Plan").getByTestId("link-menu").click();
  await bensPage.getByTestId("link-edit").click();
  await bensPage.getByTestId("link-title-input").fill("Bens Plan");
  await bensPage.getByTestId("edit-link-submit").click();
  await expect(bensPage.getByTestId("edit-link-dialog")).toBeHidden();

  await expect(page.getByTestId("conflict-notice")).toBeVisible();
  await expect(page.getByTestId("edit-link-submit")).toBeDisabled();
  await page.getByTestId("conflict-keep").click();
  await page.getByTestId("edit-link-submit").click();
  await expectLinks(page, ["Annas Plan"]);
  await expectLinks(bensPage, ["Annas Plan"]);
});

test("in a direct message both sides change the links; an archived channel keeps them as they are", async ({
  page,
  newSession,
}) => {
  const { ben, space, bensPage } = await spaceWithTwo(page, newSession);
  const direct = await openDirect(page, space, [await ownMemberId(bensPage, space)]);
  await page.goto(`/s/${space.slug}/c/${direct.id}`);
  await expectConversation(page, ben.name);
  await openAddLink(page);
  await page.getByTestId("link-title-input").fill("Unser Plan");
  await page.getByTestId("link-url-input").fill("https://example.com/plan");
  await page.getByTestId("create-link-submit").click();
  await expectLinks(page, ["Unser Plan"]);
  await bensPage.goto(`/s/${space.slug}/c/${direct.id}`);
  await chooseByKeyboard(bensPage, "Unser Plan", "link-remove");
  await confirmAlert(bensPage);
  await expect(page.getByTestId("links")).toHaveCount(0);

  const channel = await createChannel(page, space, "abgeschlossen");
  await addLink(page, channel, "Ergebnis");
  await page.goto(`/s/${space.slug}/c/${channel.id}`);
  await expectLinks(page, ["Ergebnis"]);
  await expect(page.getByTestId("link-add")).toBeVisible();
  await archiveChannel(page, channel);
  await expect(page.getByTestId("link-add")).toHaveCount(0);
  await expect(page.getByTestId("link-menu")).toHaveCount(0);
  await expectLinks(page, ["Ergebnis"]);
  await page.getByTestId("conversation-menu").click();
  await expect(page.getByTestId("conversation-menu-members")).toBeVisible();
  await expect(page.getByTestId("conversation-menu-add-link")).toHaveCount(0);
});

test("a full row scrolls sideways by itself, and nobody adds a link beyond the limit", async ({ page, newSession }) => {
  const { main } = await spaceWithTwo(page, newSession);
  const titles = Array.from({ length: 25 }, (_, index) => `Seite ${index + 1}`);
  for (const title of titles.slice(0, 24)) {
    await addLink(page, main, title);
  }
  const add = page.getByTestId("link-add");
  await expectLinks(page, titles.slice(0, 24));
  await expect(add).toBeInViewport({ ratio: 1 });
  await add.click();
  await page.getByTestId("link-title-input").fill("Seite 25");
  await page.getByTestId("link-url-input").fill("https://example.com/25");
  await page.getByTestId("create-link-submit").click();
  await expectLinks(page, titles);
  // There is no room for another one: the button goes, and focus stays in the row.
  await expect(add).toHaveCount(0);
  await expect(linkEntry(page, "Seite 1").getByTestId("link-open")).toBeFocused();
  const list = page.getByTestId("link-list");
  expect(await list.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(
    0,
  );
  // With the keyboard, the row brings what has focus into view.
  const last = linkEntry(page, "Seite 25").getByTestId("link-open");
  await expect(last).not.toBeInViewport();
  await last.focus();
  await expect(last).toBeInViewport({ ratio: 1 });
  await page.getByTestId("conversation-menu").click();
  await expect(page.getByTestId("conversation-menu-add-link")).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByTestId("conversation-menu-links-full")).toBeVisible();
});

test("if a move is refused, the link goes back to its place and a notice says so", async ({
  page,
  newSession,
  guard,
}) => {
  const { main } = await spaceWithTwo(page, newSession);
  await addLink(page, main, "Eins");
  await addLink(page, main, "Zwei");
  await expectLinks(page, ["Eins", "Zwei"]);
  guard.allowStatus(500, POSITION_PATH);
  await page.route(
    (url) => POSITION_PATH.test(url.pathname),
    (route) => route.fulfill(apiError(500, "internal")),
  );
  await chooseByKeyboard(page, "Eins", "link-move-right");
  await expect(errorToast(page, "internal")).toBeVisible();
  await expectLinks(page, ["Eins", "Zwei"]);
});

test("removing a link that somebody else has just removed is no error; one that is still there says so", async ({
  page,
  newSession,
  guard,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  await addLink(page, main, "Eins");
  await addLink(page, main, "Zwei");
  await expectLinks(page, ["Eins", "Zwei"]);
  guard.allowStatus(404, LINK_PATH);

  // Ben removes the link while Anna is still being asked.
  await chooseByKeyboard(page, "Eins", "link-remove");
  await chooseByKeyboard(bensPage, "Eins", "link-remove");
  await confirmAlert(bensPage);
  await expectLinks(page, ["Zwei"]);
  const refused = page.waitForResponse((response) => response.request().method() === "DELETE");
  // The page looks whether the link is still there.
  const looked = page.waitForResponse((response) => LINKS_PATH.test(new URL(response.url()).pathname));
  await confirmAlert(page);
  expect((await refused).status()).toBe(404);
  await looked;
  await afterDeferredWork(page);
  await expectLinks(page, ["Zwei"]);
  await expect(errorToast(page)).toHaveCount(0);

  // A pod of the previous release answers the same, but the link is still there.
  await page.route(
    (url) => LINK_PATH.test(url.pathname),
    (route) => route.fulfill(apiError(404, "not_found")),
  );
  await chooseByKeyboard(page, "Zwei", "link-remove");
  await confirmAlert(page);
  await expect(errorToast(page, "not_found")).toBeVisible();
  await expectLinks(page, ["Zwei"]);
});
