import type { Locator, Page } from "@playwright/test";
import { confirmAlert, openView } from "./support/app.ts";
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
import { createGroup } from "./support/groups.ts";
import { reaction, suggestion } from "./support/interaction.ts";

// A picture of 16 by 8 pixels, half red and half blue: small, and still a picture with proportions.
const PICTURE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAABAAAAAICAYAAADwdn+XAAAAGElEQVR4nGP47+DwHx8mIP2fYdSA4WAAALF1PxDGETJaAAAAAElFTkSuQmCC",
  "base64",
);

/** Adds an emoji on the Emoji page of the space, which the page shows; its name comes from the file. */
async function addEmoji(page: Page, fileName: string): Promise<{ id: string; name: string }> {
  await openView(page, "emoji");
  await page.getByTestId("emoji-add").click();
  const dialog = page.getByTestId("add-emoji-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("add-emoji-file").setInputFiles({ name: fileName, mimeType: "image/png", buffer: PICTURE });
  await expect(dialog.getByTestId("add-emoji-preview")).toBeVisible();
  const name = await dialog.getByTestId("add-emoji-name").inputValue();
  expect(name).not.toBe("");
  await dialog.getByTestId("add-emoji-submit").click();
  await expect(page.getByTestId("toast-emoji-added")).toBeVisible();
  const row = emojiRow(page, name);
  await expect(row).toBeVisible();
  const id = await row.getAttribute("data-emoji-id");
  expect(id).not.toBeNull();
  return { id: id ?? "", name };
}

function emojiRow(page: Page, name: string): Locator {
  return page.locator(`[data-testid="emoji-row"][data-name=${JSON.stringify(name)}]`);
}

/** The picture of an emoji of the space within an area of the page. */
function customEmoji(scope: Locator, id: string): Locator {
  return scope.locator(`img[data-testid="custom-emoji"][data-emoji-id="${id}"]`);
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
