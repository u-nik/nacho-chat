import type { Locator, Page } from "@playwright/test";
import { confirmAlert, openProfile, openView } from "./support/app.ts";
import {
  call,
  clickOnMessage,
  expectConversation,
  openConversation,
  postMessages,
  sendMessage,
  spaceWithTwo,
} from "./support/chat.ts";
import { expectField } from "./support/composer.ts";
import { expect, test } from "./support/fixtures.ts";
import { animatedGif } from "./support/gif.ts";
import { createGroup } from "./support/groups.ts";
import { reaction, suggestion } from "./support/interaction.ts";

// A picture of 16 by 8 pixels, half red and half blue: small, and still a picture with proportions.
const PICTURE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAABAAAAAICAYAAADwdn+XAAAAGElEQVR4nGP47+DwHx8mIP2fYdSA4WAAALF1PxDGETJaAAAAAElFTkSuQmCC",
  "base64",
);

/** Opens the dialog that adds an emoji on the Emoji page of the space and chooses a file in it. */
async function chooseEmoji(page: Page, fileName: string, buffer: Buffer): Promise<Locator> {
  await openView(page, "emoji");
  await page.getByTestId("emoji-add").click();
  const dialog = page.getByTestId("add-emoji-dialog");
  await expect(dialog).toBeVisible();
  const mimeType = fileName.endsWith(".gif") ? "image/gif" : "image/png";
  await dialog.getByTestId("add-emoji-file").setInputFiles({ name: fileName, mimeType, buffer });
  await expect(dialog.getByTestId("add-emoji-preview")).toBeVisible();
  return dialog;
}

/** Adds the emoji the dialog holds; its name comes from the file. */
async function submitEmoji(page: Page, dialog: Locator): Promise<{ id: string; name: string }> {
  const name = await dialog.getByTestId("add-emoji-name").inputValue();
  expect(name).not.toBe("");
  await dialog.getByTestId("add-emoji-submit").click();
  // The message about an emoji added just before may still show.
  await expect(page.getByTestId("toast-emoji-added").filter({ hasText: `:${name}:` })).toBeVisible();
  const row = emojiRow(page, name);
  await expect(row).toBeVisible();
  const id = await row.getAttribute("data-emoji-id");
  expect(id).not.toBeNull();
  return { id: id ?? "", name };
}

/** Adds an emoji on the Emoji page of the space, which the page shows; its name comes from the file. */
async function addEmoji(page: Page, fileName: string, buffer: Buffer = PICTURE): Promise<{ id: string; name: string }> {
  return submitEmoji(page, await chooseEmoji(page, fileName, buffer));
}

function emojiRow(page: Page, name: string): Locator {
  return page.locator(`[data-testid="emoji-row"][data-name=${JSON.stringify(name)}]`);
}

/** The picture of an emoji of the space within an area of the page. */
function customEmoji(scope: Locator, id: string): Locator {
  return scope.locator(`img[data-testid="custom-emoji"][data-emoji-id="${id}"]`);
}

/** The picture the browser took for an emoji is its animation, or the still one, and has loaded. */
async function expectPicture(emoji: Locator, picture: "moving" | "still"): Promise<void> {
  const loaded = () =>
    emoji.evaluate((node) => {
      const image = node as HTMLImageElement;
      return image.complete && image.naturalWidth > 0 ? new URL(image.currentSrc).pathname.split("/").at(-1) : null;
    });
  await expect.poll(loaded).toBe(picture === "moving" ? "animation" : "image");
}

test("one person adds an emoji to the space; another uses it in a message and as a reaction", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  // Ben's composer has the space's emoji already: the new one reaches it through the event.
  await expect(bensPage.getByTestId("composer-input")).toBeVisible();
  const parrot = await addEmoji(page, "Party Parrot.png");
  expect(parrot.name).toBe("party_parrot");
  await expect(customEmoji(emojiRow(page, parrot.name), parrot.id)).toHaveJSProperty("complete", true);

  // Ben writes it after `:`, from the list of the space's emoji.
  const input = bensPage.getByTestId("composer-input");
  await input.fill("Schaut mal :party_p");
  const offered = suggestion(bensPage, `customEmoji:${parrot.id}`);
  await expect(offered).toBeVisible();
  await offered.click();
  await expectField(input).toHaveValue("Schaut mal :party_parrot: ");
  await input.press("Enter");
  await expectField(input).toHaveValue("");
  const bens = bensPage.locator('[data-testid="message"][data-own="true"]').last();
  await expect(customEmoji(bens, parrot.id)).toBeVisible();
  await expect(customEmoji(bens, parrot.id)).toHaveAttribute("alt", ":party_parrot:");

  // Anna reads it from the event, with the picture.
  await openConversation(page, main.name);
  const annas = page.locator('[data-testid="message"][data-own="false"]').last();
  await expect(customEmoji(annas, parrot.id)).toBeVisible();

  // Anna reacts with it from the picker's tab of the space; Ben sees the reaction with its picture and joins in.
  await clickOnMessage(annas, "message-react");
  const picker = page.getByTestId("emoji-picker");
  await picker.getByTestId("emoji-tab-space").click();
  await picker.getByTestId("space-emoji-search").fill("parrot");
  await picker.locator(`[data-testid="space-emoji-option"][data-emoji-id="${parrot.id}"]`).click();
  await expect(picker).toBeHidden();
  const token = `<:${parrot.id}>`;
  await expect(reaction(annas, token)).toHaveAttribute("data-count", "1");
  await expect(reaction(bens, token)).toHaveAttribute("data-count", "1");
  await expect(customEmoji(reaction(bens, token), parrot.id)).toBeVisible();
  await expect(reaction(bens, token)).toHaveAttribute("aria-label", /:party_parrot:/);
  await reaction(bens, token).click();
  await expect(reaction(annas, token)).toHaveAttribute("data-count", "2");
  // In Ben's activity nothing but the emoji says how Anna reacted: it has its name there.
  await bensPage.getByTestId("nav-activity").click();
  const reacted = bensPage.getByTestId("activity-entry").getByTestId("activity-what");
  await expect(customEmoji(reacted, parrot.id)).toHaveAttribute("alt", ":party_parrot:");

  // A pinned message shows its emoji in the list of pins, and a group it mentions by its handle.
  const design = await createGroup(page, main.spaceId, "design", "Design");
  const [pinned] = await postMessages(page, main, [`<@&${design.id}> ${token}`]);
  await call(page, "PUT", `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/pins/${pinned?.id}`);
  await page.getByTestId("conversation-pins").click();
  const pin = page.getByTestId("pins").getByTestId("pin-link").first();
  await expect(pin).toContainText("@design");
  await expect(customEmoji(pin, parrot.id)).toBeVisible();
});

test("a message of up to three emoji shows them large, for both people; with text or a fourth one they stay small", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const parrot = await addEmoji(page, "Party Parrot.png");
  await openConversation(page, main.name);
  const body = (message: Locator) => message.getByTestId("message-body");
  const newest = bensPage.locator('[data-testid="message"][data-own="false"]').last();

  const text = await sendMessage(page, "Hallo 🫶");
  await expect(body(text)).toHaveAttribute("data-large-emoji", "false");
  const one = await sendMessage(page, "😀");
  await expect(body(one)).toHaveAttribute("data-large-emoji", "true");
  await expect(body(newest)).toHaveText("😀");
  await expect(body(newest)).toHaveAttribute("data-large-emoji", "true");
  const height = async (message: Locator) => (await body(message).boundingBox())?.height ?? 0;
  expect(await height(one)).toBeGreaterThan(await height(text));

  // An emoji of the Space counts like any other, and its picture grows along.
  const mixed = await sendMessage(page, "😀 :party_parrot: ❤️");
  await expect(body(mixed)).toHaveAttribute("data-large-emoji", "true");
  await expect(customEmoji(newest, parrot.id)).toBeVisible();
  await expect(body(newest)).toHaveAttribute("data-large-emoji", "true");
  const small = await sendMessage(page, "Schaut :party_parrot:");
  await expect(body(small)).toHaveAttribute("data-large-emoji", "false");
  const width = async (message: Locator) => (await customEmoji(message, parrot.id).boundingBox())?.width ?? 0;
  expect(await width(mixed)).toBeGreaterThan(await width(small));

  const four = await sendMessage(page, "😀😀😀😀");
  await expect(body(four)).toHaveAttribute("data-large-emoji", "false");
  // After `/me` the emoji continues the sentence.
  await sendMessage(page, "/me 🎉");
  const action = page.locator('[data-testid="message"][data-kind="action"]');
  await expect(body(action)).toHaveText("🎉");
  await expect(body(action)).toHaveAttribute("data-large-emoji", "false");

  // The search shows the messages as the history does.
  await openView(page, "search");
  await page.getByTestId("search-input").fill("-hallo");
  await page.getByTestId("search-input").press("Enter");
  const hits = page.getByTestId("search-hit");
  await expect(body(hits.filter({ hasText: "🎉" }))).toHaveAttribute("data-large-emoji", "false");
  await expect(body(hits.last())).toHaveText("😀");
  await expect(body(hits.last())).toHaveAttribute("data-large-emoji", "true");
});

test("whoever added an emoji removes it: what used it keeps it, and only owners and admins add more once the switch is off", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  // Members add emoji by default.
  const taco = await addEmoji(bensPage, "taco.png");
  await openConversation(bensPage, main.name);
  const said = await sendMessage(bensPage, "Mittag? :taco:");
  await expect(customEmoji(said, taco.id)).toBeVisible();

  // Ben removes his own after a confirmation; the message keeps showing it, also after a reload.
  await openView(bensPage, "emoji");
  await emojiRow(bensPage, taco.name).getByTestId("emoji-remove").click();
  await confirmAlert(bensPage);
  await expect(bensPage.getByTestId("toast-emoji-removed")).toBeVisible();
  await expect(bensPage.getByTestId("emoji-empty")).toBeVisible();
  await openConversation(bensPage, main.name);
  await bensPage.reload();
  await expectConversation(bensPage, main.name);
  const kept = bensPage.locator('[data-testid="message"][data-own="true"]').last();
  await expect(customEmoji(kept, taco.id)).toBeVisible();
  // A new message no longer takes it: its name stays text, and the picker's tab of the space is empty.
  const later = await sendMessage(bensPage, "Noch mal :taco:");
  await expect(later.getByTestId("message-body")).toHaveText("Noch mal :taco:");
  await bensPage.getByTestId("composer-emoji").click();
  await bensPage.getByTestId("emoji-picker").getByTestId("emoji-tab-space").click();
  await expect(bensPage.getByTestId("space-emoji-none")).toBeVisible();
  await bensPage.keyboard.press("Escape");

  // Anna turns the switch off: Ben's Emoji page no longer offers to add one, without a reload. The settings lead to the
  // Emoji page as well.
  await openView(page, "settings");
  await page.getByTestId("space-emoji-link").click();
  await expect(page.getByTestId("emoji")).toBeVisible();
  await openView(page, "settings");
  await page.getByTestId("setting-membersMayAddEmoji").click();
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();
  await openView(bensPage, "emoji");
  await expect(bensPage.getByTestId("emoji-empty")).toBeVisible();
  await expect(bensPage.getByTestId("emoji-add")).toHaveCount(0);
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`an animated emoji moves in messages and reactions, and stands still for whoever wants no movement (${colorScheme})`, async ({
    page,
    newSession,
  }) => {
    const { bensPage, main } = await spaceWithTwo(page, newSession);
    await page.emulateMedia({ colorScheme });
    await bensPage.emulateMedia({ colorScheme });

    // It moves in the form already, and in the list of the space.
    const dialog = await chooseEmoji(page, "Party.gif", animatedGif());
    await expect(dialog.getByTestId("add-emoji-preview").locator("source")).toHaveCount(1);
    await expect(dialog.getByTestId("add-emoji-image-error")).toHaveCount(0);
    const party = await submitEmoji(page, dialog);
    await expectPicture(customEmoji(emojiRow(page, party.name), party.id), "moving");

    // Ben sees it move in the message that reaches him, and in the reaction.
    await openConversation(page, main.name);
    const annas = await sendMessage(page, `Feierabend :${party.name}:`);
    await expectPicture(customEmoji(annas, party.id), "moving");
    const bens = bensPage.locator('[data-testid="message"][data-own="false"]').last();
    const inText = customEmoji(bens.getByTestId("message-body"), party.id);
    await expectPicture(inText, "moving");
    const messageId = await annas.getAttribute("data-message-id");
    const token = `<:${party.id}>`;
    await call(
      page,
      "PUT",
      `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/messages/${messageId}/reactions/${encodeURIComponent(token)}`,
    );
    const inReaction = customEmoji(reaction(bens, token), party.id);
    await expectPicture(inReaction, "moving");

    // Next to a name, the emoji of a status never moves.
    await call(page, "PUT", `/api/v1/spaces/${main.spaceId}/members/me/status`, { emoji: token, text: "Feiert" });
    await expectPicture(customEmoji(bens.getByTestId("custom-status"), party.id), "still");

    // Whose system asks for reduced motion sees it still, everywhere and at once.
    await bensPage.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await expectPicture(inText, "still");
    await expectPicture(inReaction, "still");
    await bensPage.emulateMedia({ colorScheme, reducedMotion: "no-preference" });
    await expectPicture(inText, "moving");

    // So does whoever switches it off in the profile, also after a new start; for Anna it goes on moving.
    const playing = bensPage.getByTestId("animated-emoji");
    await bensPage.goto("/account");
    await expect(playing).toBeChecked();
    // Before the account has named the setting, the switch takes no key.
    await expect(playing).not.toHaveAttribute("aria-disabled");
    // While a change is on its way, the switch says that it waits, and keeps the focus.
    let answer = () => {};
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    await bensPage.route("**/api/v1/account/client-settings/animated-emoji", async (route) => {
      if (route.request().method() === "PUT") {
        await answered;
      }
      await route.continue();
    });
    await playing.focus();
    await playing.press("Space");
    await expect(playing).not.toBeChecked();
    await expect(playing).toHaveAttribute("aria-disabled", "true");
    await expect(playing).toBeFocused();
    answer();
    await expect(playing).not.toHaveAttribute("aria-disabled");
    await expect(playing).not.toBeChecked();
    await bensPage.goBack();
    await expectConversation(bensPage, main.name);
    await expectPicture(inText, "still");
    await expectPicture(inReaction, "still");
    await bensPage.reload();
    await expectConversation(bensPage, main.name);
    await expectPicture(inText, "still");
    await expectPicture(customEmoji(annas.getByTestId("message-body"), party.id), "moving");
  });
}

test("in the picker and in the list after : only the emoji pointed at or with the focus moves", async ({
  page,
  newSession,
}) => {
  const { main } = await spaceWithTwo(page, newSession);
  const first = await addEmoji(page, "party_a.gif", animatedGif());
  const second = await addEmoji(page, "party_b.gif", animatedGif());
  await openConversation(page, main.name);

  await page.getByTestId("composer-emoji").click();
  const picker = page.getByTestId("emoji-picker");
  await picker.getByTestId("emoji-tab-space").click();
  const option = (id: string) => picker.locator(`[data-testid="space-emoji-option"][data-emoji-id="${id}"]`);
  await picker.getByTestId("space-emoji-search").focus();
  await expectPicture(customEmoji(option(first.id), first.id), "still");
  await expectPicture(customEmoji(option(second.id), second.id), "still");
  await option(second.id).hover();
  await expectPicture(customEmoji(option(second.id), second.id), "moving");
  await expectPicture(customEmoji(option(first.id), first.id), "still");
  await picker.getByTestId("space-emoji-search").hover();
  await expectPicture(customEmoji(option(second.id), second.id), "still");
  // The arrow down leads from the search into the grid, the next key to its neighbour.
  await page.keyboard.press("ArrowDown");
  await expect(option(first.id)).toBeFocused();
  await expectPicture(customEmoji(option(first.id), first.id), "moving");
  await page.keyboard.press("ArrowRight");
  await expectPicture(customEmoji(option(second.id), second.id), "moving");
  await expectPicture(customEmoji(option(first.id), first.id), "still");
  await page.keyboard.press("Escape");

  // In the list after `:`, the entry that Enter inserts moves.
  await page.getByTestId("composer-input").fill(":party_");
  const offered = (id: string) => customEmoji(suggestion(page, `customEmoji:${id}`), id);
  await expectPicture(offered(first.id), "moving");
  await expectPicture(offered(second.id), "still");
  await page.keyboard.press("ArrowDown");
  await expectPicture(offered(second.id), "moving");
  await expectPicture(offered(first.id), "still");
});

test("a GIF beyond the limits of an animation, or one the server refuses, can be added as a still emoji", async ({
  page,
  newSession,
  guard,
}) => {
  const { main } = await spaceWithTwo(page, newSession);
  const dialog = await chooseEmoji(page, "wide.gif", animatedGif({ width: 129, height: 4, frames: 101 }));
  // The form names the limits before anything is sent, and shows what can be added.
  const problem = dialog.getByTestId("add-emoji-image-error");
  await expect(problem).toHaveAttribute("data-code", "side frames");
  await expect(problem).toContainText("128");
  await expect(problem).toContainText("100");
  await dialog.getByTestId("add-emoji-submit").click();
  await expect(problem).toBeVisible();
  await dialog.getByTestId("add-emoji-still").click();
  await expect(problem).toHaveCount(0);
  await expect(dialog.getByTestId("add-emoji-still")).toHaveCount(0);
  await expect(dialog.getByTestId("add-emoji-still-note")).toBeVisible();
  await expect(dialog.getByTestId("add-emoji-choose")).toBeFocused();
  const wide = await submitEmoji(page, dialog);
  await expectPicture(customEmoji(emojiRow(page, wide.name), wide.id), "still");

  // The pixels of the second frame are missing: a browser shows the first one, the server takes no such animation.
  guard.allowStatus(400, `/api/v1/spaces/${main.spaceId}/emoji`);
  const damaged = await chooseEmoji(page, "damaged.gif", animatedGif({ width: 32, height: 32 }).subarray(0, 1300));
  await expect(damaged.getByTestId("add-emoji-image-error")).toHaveCount(0);
  await damaged.getByTestId("add-emoji-submit").click();
  await expect(damaged.getByTestId("add-emoji-image-error")).toHaveAttribute("data-code", "invalid");
  await damaged.getByTestId("add-emoji-still").click();
  const still = await submitEmoji(page, damaged);
  await expectPicture(customEmoji(emojiRow(page, still.name), still.id), "still");
});

test("an animation that does not load leaves the still picture", async ({ page, newSession, guard }) => {
  await spaceWithTwo(page, newSession);
  await page.route("**/emoji/*/animation*", (route) => route.fulfill({ status: 404 }));
  guard.allowStatus(404, /\/emoji\/[^/]+\/animation$/);
  const party = await addEmoji(page, "party.gif", animatedGif());
  await expectPicture(customEmoji(emojiRow(page, party.name), party.id), "still");
});

test("a setting that could not be loaded leaves emoji still, and the profile asks for it again", async ({
  page,
  newSession,
  guard,
}) => {
  await spaceWithTwo(page, newSession);
  const party = await addEmoji(page, "party.gif", animatedGif());
  const shown = customEmoji(emojiRow(page, party.name), party.id);
  await expectPicture(shown, "moving");

  const setting = "**/api/v1/account/client-settings/animated-emoji";
  guard.allowStatus(503, "/api/v1/account/client-settings/animated-emoji");
  await page.route(setting, (route) => route.fulfill({ status: 503 }));
  await page.reload();
  await expectPicture(shown, "still");
  await openProfile(page);
  const playing = page.getByTestId("animated-emoji");
  await expect(page.getByTestId("animated-emoji-lock")).toHaveAttribute("data-lock", "unknown", { timeout: 15_000 });
  await expect(playing).toBeDisabled();
  await page.goBack();
  await expectPicture(shown, "still");

  await page.unroute(setting);
  await openProfile(page);
  await expect(playing).toBeEnabled();
  await expect(playing).toBeChecked();
  await page.goBack();
  await expectPicture(shown, "moving");
});
