import type { Locator, Page } from "@playwright/test";
import { createSpace, openProfile, type SpaceSeed, signUp } from "./support/app.ts";
import {
  bodyAt,
  type Conversation,
  call,
  createChannel,
  expectConversation,
  mainChannel,
  messageAt,
  openConversation,
  openMessageMenu,
  postMessages,
  storedMessages,
} from "./support/chat.ts";
import { expectField } from "./support/composer.ts";
import { addEmoji, customEmoji, expectPicture } from "./support/emoji.ts";
import { expect, test } from "./support/fixtures.ts";
import { animatedGif } from "./support/gif.ts";
import { holdSend, suggestion } from "./support/interaction.ts";
import { newPerson } from "./support/sign-in.ts";

// The rich-text field shows an emoji of the Space as its picture (docs/specification.md 3.7, 3.28). How the text field
// with Markdown deals with one is part of emoji.spec.ts, which runs with both fields.

interface Emoji {
  id: string;
  name: string;
}

/** Signs a new person up into a Space of their own with one emoji, `:taco:`, and opens its main channel. */
async function channelWithTaco(
  page: Page,
  picture?: Buffer,
): Promise<{ space: SpaceSeed; main: Conversation; taco: Emoji }> {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  const taco = await addEmoji(page, picture === undefined ? "taco.png" : "taco.gif", picture);
  await openConversation(page, main.name);
  await expect(page.getByTestId("composer-input")).toHaveAttribute("data-field", "rich");
  return { space, main, taco };
}

function formatButton(page: Page, id: string): Locator {
  return page
    .getByTestId("composer-toolbar")
    .locator(`[data-testid="format-button"][data-format=${JSON.stringify(id)}]`);
}

/** Takes the emoji out of its Space, as its Emoji page does. */
async function removeEmoji(page: Page, main: Conversation, emoji: Emoji): Promise<void> {
  await call(page, "DELETE", `/api/v1/spaces/${main.spaceId}/emoji/${emoji.id}`);
}

test("an emoji picked, taken from the list after : or typed shows as its picture before it is sent, and one Backspace removes it", async ({
  page,
}) => {
  const { main, taco } = await channelWithTaco(page);
  const input = page.getByTestId("composer-input");
  const shown = customEmoji(input, taco.id);

  // Typed: the picture comes with the closing colon.
  await input.click();
  await input.pressSequentially("Mittag :taco");
  await expect(shown).toHaveCount(0);
  await input.press("Escape");
  await input.pressSequentially(":");
  await expect(shown).toHaveAttribute("alt", ":taco:");
  await expectPicture(shown, "still");
  await expectField(input).toHaveValue("Mittag :taco:");
  await input.press("Backspace");
  await expect(shown).toHaveCount(0);
  await expectField(input).toHaveValue("Mittag ");
  await input.press("ControlOrMeta+z");
  await expect(shown).toHaveCount(1);
  await input.press("Backspace");

  // From the list after `:`; the space behind it is typed along.
  await input.pressSequentially(":tac");
  await expect(suggestion(page, `customEmoji:${taco.id}`)).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  await expect(shown).toHaveCount(1);
  await expectField(input).toHaveValue("Mittag :taco: ");

  // From the picker, at the caret.
  await page.getByTestId("composer-emoji").click();
  const picker = page.getByTestId("emoji-picker");
  await picker.getByTestId("emoji-tab-space").click();
  await picker.locator(`[data-testid="space-emoji-option"][data-emoji-id="${taco.id}"]`).click();
  await expect(picker).toBeHidden();
  await expect(shown).toHaveCount(2);

  // The caret passes a picture in one step, and Delete takes the one behind it.
  await input.press("Home");
  for (let step = 0; step < "Mittag ".length + 1; step++) {
    await input.press("ArrowRight");
  }
  await input.pressSequentially("!");
  await expectField(input).toHaveValue(/^Mittag :taco:! :taco: ?$/);
  await input.press("ArrowRight");
  await input.press("Delete");
  await expect(shown).toHaveCount(1);
  await input.press("Enter");

  await expect(messageAt(page, 1)).toHaveAttribute("data-own", "true");
  await expect(customEmoji(bodyAt(page, 1), taco.id)).toHaveCount(1);
  expect((await storedMessages(page, main))[0]?.body.trimEnd()).toBe(`Mittag <:${taco.id}>!`);
});

test("what goes out as text stays text in the field: in code, in an address and without such an emoji", async ({
  page,
}) => {
  const { main, taco } = await channelWithTaco(page);
  const input = page.getByTestId("composer-input");

  await input.click();
  await input.pressSequentially("`:taco:` und :pizza: und https://example.com/:taco: ");
  await expect(input.locator("code")).toHaveText(":taco:");
  await expect(input.getByTestId("custom-emoji")).toHaveCount(0);
  await input.press("Enter");
  await expect(messageAt(page, 1)).toHaveAttribute("data-own", "true");
  await expect(bodyAt(page, 1).getByTestId("custom-emoji")).toHaveCount(0);

  await input.click();
  await input.pressSequentially("Mittag");
  await formatButton(page, "format.codeBlock").click();
  await expect(input.locator("code")).toHaveText("Mittag");
  await input.pressSequentially(" :taco:");
  await expect(input.locator("code")).toHaveText("Mittag :taco:");
  await expect(input.getByTestId("custom-emoji")).toHaveCount(0);
  await input.press("Enter");
  await expect(messageAt(page, 2)).toHaveAttribute("data-own", "true");
  await expect(bodyAt(page, 2).locator("pre")).toContainText(":taco:");

  // Inline code over a picture shows the name again, and without it the picture.
  await input.click();
  await input.pressSequentially("Mittag :taco:");
  await expect(customEmoji(input, taco.id)).toBeVisible();
  await input.press("ControlOrMeta+a");
  await formatButton(page, "format.code").click();
  await expect(input.locator("code")).toHaveText("Mittag :taco:");
  await expect(input.getByTestId("custom-emoji")).toHaveCount(0);
  await formatButton(page, "format.code").click();
  await expect(input.locator("code")).toHaveCount(0);
  await expect(customEmoji(input, taco.id)).toBeVisible();
  await formatButton(page, "format.code").click();
  await input.press("Enter");
  await expect(messageAt(page, 3)).toHaveAttribute("data-own", "true");

  expect((await storedMessages(page, main)).map((message) => message.body)).toEqual([
    "`:taco:` und :pizza: und https://example.com/:taco:",
    "```\nMittag :taco:\n```",
    "`Mittag :taco:`",
  ]);
});

test("a draft shows the picture after a reload, the text field its name, and the way back the picture", async ({
  page,
}) => {
  const { main, taco } = await channelWithTaco(page);
  const input = page.getByTestId("composer-input");
  const toggle = page.getByRole("button", { name: "Formatierter Text" });

  await input.click();
  const saved = page.waitForResponse(
    (response) => response.url().endsWith("/draft") && response.request().method() === "PUT" && response.ok(),
  );
  await input.pressSequentially("Mittag **heute** :taco: um eins");
  await saved;
  await page.reload();
  await expectConversation(page, main.name);
  await expect(customEmoji(input, taco.id)).toBeVisible();
  await expectField(input).toHaveValue("Mittag heute :taco: um eins");

  // The toolbar with the switch is there for whoever writes.
  await input.click();
  await toggle.click();
  await expect(input).toHaveAttribute("data-field", "text");
  await expect(input).toHaveValue("Mittag **heute** :taco: um eins");
  await toggle.click();
  await expect(input).toHaveAttribute("data-field", "rich");
  await expect(customEmoji(input, taco.id)).toBeVisible();
  await expect(input.locator("strong")).toHaveText("heute");
});

test("a message opened for editing shows its picture and is saved as it was, also once the emoji has left the Space", async ({
  page,
}) => {
  const { main, taco } = await channelWithTaco(page);
  const [sent] = await postMessages(page, main, [`Mittag <:${taco.id}> um eins`]);
  const editor = page.getByTestId("message-editor-input");
  const edit = async () => {
    await openMessageMenu(page, messageAt(page, 1));
    await page.getByTestId("message-edit").click();
    await expect(customEmoji(editor, taco.id)).toBeVisible();
    await expectField(editor).toHaveValue("Mittag :taco: um eins");
  };

  await edit();
  await page.getByTestId("message-editor-save").click();
  await expect(editor).toHaveCount(0);
  expect((await storedMessages(page, main))[0]).toEqual(expect.objectContaining({ id: sent?.id, body: sent?.body }));
  await expect(messageAt(page, 1)).toHaveAttribute("data-edited", "false");

  // The edit remembers the emoji the message names: it stays one when the Space no longer has it.
  await edit();
  await removeEmoji(page, main, taco);
  await editor.press("ControlOrMeta+End");
  await editor.pressSequentially(" oder zwei");
  await expect(customEmoji(editor, taco.id)).toBeVisible();
  await page.getByTestId("message-editor-save").click();
  await expect(messageAt(page, 1)).toHaveAttribute("data-edited", "true");
  await expect(customEmoji(bodyAt(page, 1), taco.id)).toBeVisible();
  expect((await storedMessages(page, main))[0]?.body).toBe(`Mittag <:${taco.id}> um eins oder zwei`);
});

test("an emoji that leaves the Space while it is in the field becomes its name, and goes out as text", async ({
  page,
}) => {
  const { main, taco } = await channelWithTaco(page);
  const input = page.getByTestId("composer-input");
  await input.click();
  await input.pressSequentially("Mittag :taco: um eins");
  await expect(customEmoji(input, taco.id)).toBeVisible();

  await removeEmoji(page, main, taco);
  await expect(input.getByTestId("custom-emoji")).toHaveCount(0);
  await expectField(input).toHaveValue("Mittag :taco: um eins");
  // The caret is where it was, and undoing brings no picture back.
  await input.pressSequentially("!");
  await expectField(input).toHaveValue("Mittag :taco: um eins!");
  await input.press("ControlOrMeta+z");
  await input.press("ControlOrMeta+z");
  await expect(input.getByTestId("custom-emoji")).toHaveCount(0);
  await input.press("ControlOrMeta+Shift+z");
  await input.press("ControlOrMeta+Shift+z");
  await expect(input.getByTestId("custom-emoji")).toHaveCount(0);
  await expectField(input).toHaveValue("Mittag :taco: um eins!");
  await input.press("Enter");
  await expect(bodyAt(page, 1)).toHaveText("Mittag :taco: um eins!");
  expect((await storedMessages(page, main))[0]?.body).toBe("Mittag :taco: um eins!");
});

test("an emoji that leaves the Space while an input method writes becomes its name once that is done", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "The composition comes through the DevTools protocol of Chromium.");
  const { main, taco } = await channelWithTaco(page);
  const input = page.getByTestId("composer-input");
  const cdp = await page.context().newCDPSession(page);
  await input.click();
  await input.pressSequentially("Mittag :taco: ");
  await expect(customEmoji(input, taco.id)).toBeVisible();
  await cdp.send("Input.imeSetComposition", { text: "にほ", selectionStart: 2, selectionEnd: 2 });
  await removeEmoji(page, main, taco);
  await expect(input.getByTestId("custom-emoji")).toHaveCount(0);
  await expect(input.getByTestId("composer-emoji-unit")).toHaveText(":taco:");
  // It goes on with what it has written so far.
  await cdp.send("Input.imeSetComposition", { text: "にほん", selectionStart: 3, selectionEnd: 3 });
  await cdp.send("Input.insertText", { text: "日本" });
  await expectField(input).toHaveValue("Mittag :taco: 日本");
  await input.press("Enter");
  await expect(bodyAt(page, 1)).toHaveText("Mittag :taco: 日本");
});

test("a message opened for editing keeps a name that is spelled as text, and typing behind a link that ends with an emoji goes on behind it", async ({
  page,
}) => {
  const { main, taco } = await channelWithTaco(page);
  const spelled = "Schreib :taco\\: für __einen__ Taco";
  const link = `Siehe [Doku <:${taco.id}>](https://example.com/)`;
  await postMessages(page, main, [spelled, link]);

  await openMessageMenu(page, messageAt(page, 1));
  await page.getByTestId("message-edit").click();
  const editor = page.getByTestId("message-editor-input");
  await expectField(editor).toHaveValue("Schreib :taco: für einen Taco");
  await expect(editor.getByTestId("custom-emoji")).toHaveCount(0);
  await editor.press("Enter");
  await expect(editor).toHaveCount(0);

  await openMessageMenu(page, messageAt(page, 2));
  await page.getByTestId("message-edit").click();
  await expect(customEmoji(editor.locator("a"), taco.id)).toBeVisible();
  await expect(editor).toBeFocused();
  await editor.press("End");
  await editor.pressSequentially(" bitte");
  await expectField(editor).toHaveValue("Siehe Doku :taco: bitte");
  await editor.press("Enter");
  await expect(messageAt(page, 2)).toHaveAttribute("data-edited", "true");
  await expect(messageAt(page, 1)).toHaveAttribute("data-edited", "false");
  expect((await storedMessages(page, main)).map((message) => message.body)).toEqual([spelled, `${link} bitte`]);
});

test("a command whose arguments name nobody keeps the names, and the caret stays while its name is corrected", async ({
  page,
}) => {
  const { taco } = await channelWithTaco(page);
  const input = page.getByTestId("composer-input");
  await input.click();
  await input.pressSequentially("/topic :taco: heute");
  await expectField(input).toHaveValue("/topic :taco: heute");
  await expect(input.getByTestId("custom-emoji")).toHaveCount(0);

  // No command any more: the text would go out as a message.
  await input.press("Home");
  for (let step = 0; step < "/topic".length; step++) {
    await input.press("ArrowRight");
  }
  await input.press("Backspace");
  await expect(customEmoji(input, taco.id)).toBeVisible();
  await input.pressSequentially("k");
  await expectField(input).toHaveValue("/topik :taco: heute");
  await input.press("Backspace");
  await input.pressSequentially("c");
  await expectField(input).toHaveValue("/topic :taco: heute");
  await expect(input.getByTestId("custom-emoji")).toHaveCount(0);
});

test("a copied picture is its name in other programs, and the picture again in the field", async ({
  page,
  context,
}) => {
  const { taco } = await channelWithTaco(page);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const input = page.getByTestId("composer-input");
  await input.click();
  await input.pressSequentially("Mittag :taco:");
  await expect(customEmoji(input, taco.id)).toBeVisible();
  await input.press("ControlOrMeta+a");
  await input.press("ControlOrMeta+x");
  await expectField(input).toHaveValue("");
  const copied = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const html = await item?.getType("text/html");
    const text = new DOMParser().parseFromString((await html?.text()) ?? "", "text/html").body.textContent;
    return { html: text, plain: await navigator.clipboard.readText() };
  });
  expect(copied).toEqual({ html: "Mittag :taco:", plain: "Mittag :taco:" });
  await input.press("ControlOrMeta+v");
  await expect(customEmoji(input, taco.id)).toBeVisible();
  await expectField(input).toHaveValue("Mittag :taco:");

  // Two clicks on the picture select it alone.
  await customEmoji(input, taco.id).dblclick();
  await input.pressSequentially(":taco:!");
  await expectField(input).toHaveValue("Mittag :taco:!");

  // Text from another program that names the emoji becomes the picture as well. Three clicks select the line with it.
  await input.click({ clickCount: 3 });
  await page.evaluate(() => navigator.clipboard.writeText("Abend :taco: und :pizza:"));
  await input.press("ControlOrMeta+v");
  await expect(customEmoji(input, taco.id)).toHaveCount(1);
  await expectField(input).toHaveValue("Abend :taco: und :pizza:");
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`the composer keeps its height with a picture, and an animated one stands still for whoever wants no movement (${colorScheme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    const { main, taco } = await channelWithTaco(page, animatedGif());
    const input = page.getByTestId("composer-input");
    const composer = page.getByTestId("composer");
    const height = async () => (await composer.boundingBox())?.height;
    const shown = customEmoji(input, taco.id);

    await input.click();
    await input.pressSequentially("Mittag ");
    await expect(page.getByTestId("composer-toolbar")).toBeVisible();
    const before = await height();
    await input.pressSequentially(":taco:");
    await expectPicture(shown, "moving");
    expect(await height()).toBe(before);
    // Alone it stays as small as in a text: large emoji are for the message.
    const width = (await shown.boundingBox())?.width;
    await input.fill(":taco:");
    await expectPicture(shown, "moving");
    expect((await shown.boundingBox())?.width).toBe(width);
    expect(await height()).toBe(before);

    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await expectPicture(shown, "still");
    await page.emulateMedia({ colorScheme, reducedMotion: "no-preference" });
    await expectPicture(shown, "moving");

    await openProfile(page);
    const playing = page.getByTestId("animated-emoji");
    await expect(playing).toBeChecked();
    await expect(playing).not.toHaveAttribute("aria-disabled");
    await playing.click();
    await expect(playing).not.toBeChecked();
    await expect(playing).not.toHaveAttribute("aria-disabled");
    await page.goBack();
    await expectConversation(page, main.name);
    await expectPicture(shown, "still");
  });
}

test("where its pictures do not load, the field shows the name, and it goes out as the emoji", async ({
  page,
  guard,
}) => {
  const { main, taco } = await channelWithTaco(page);
  guard.allowStatus(404, /\/emoji\/[^/]+\/image$/);
  await page.route("**/emoji/*/image*", (route) => route.fulfill({ status: 404 }));
  await page.reload();
  await expectConversation(page, main.name);
  const input = page.getByTestId("composer-input");
  await input.click();
  await input.pressSequentially("Mittag :taco:");
  await expect(input.locator(`[data-testid="custom-emoji"][data-emoji-id="${taco.id}"]`)).toHaveAttribute(
    "data-failed",
  );
  await expectField(input).toHaveValue("Mittag :taco:");
  await input.press("Enter");
  await expect(messageAt(page, 1)).toHaveAttribute("data-own", "true");
  expect((await storedMessages(page, main))[0]?.body).toBe(`Mittag <:${taco.id}>`);
});

test("the comment of a forward and the edit of a scheduled message show the pictures as well", async ({ page }) => {
  const { space, main, taco } = await channelWithTaco(page);
  const channel = await createChannel(page, space, "ablage");
  await postMessages(page, main, ["Der Termin steht"]);

  await openMessageMenu(page, messageAt(page, 1));
  await page.getByTestId("message-forward").click();
  const dialog = page.getByTestId("forward-dialog");
  await dialog.getByTestId("forward-search").fill("ablage");
  await dialog.locator('[data-testid="forward-target"][data-kind="conversation"][data-name="ablage"]').click();
  const comment = dialog.getByTestId("forward-comment");
  await comment.pressSequentially("Siehe :taco:");
  await expect(customEmoji(comment, taco.id)).toBeVisible();
  await dialog.getByTestId("forward-send").click();
  await expect(dialog).toHaveCount(0);
  expect((await storedMessages(page, channel))[0]?.body).toBe(`Siehe <:${taco.id}>`);

  const input = page.getByTestId("composer-input");
  await input.click();
  await input.pressSequentially("Später :taco:");
  const menu = await holdSend(page, page.getByTestId("composer"));
  await menu.locator('[data-testid="send-later-option"][data-kind="tomorrow"]').click();
  await expect(page.getByTestId("toast-scheduled")).toBeVisible();
  await page.getByTestId("nav-drafts").click();
  const row = page.getByTestId("scheduled-row");
  await expect(customEmoji(row, taco.id)).toBeVisible();
  await row.getByTestId("scheduled-edit").click();
  const edited = page.getByTestId("scheduled-edit-input");
  await expect(customEmoji(edited, taco.id)).toBeVisible();
  await expectField(edited).toHaveValue("Später :taco:");
});
