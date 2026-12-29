import { expect, type Locator, type Page } from "@playwright/test";
import { openView } from "./app.ts";

// A picture of 16 by 8 pixels, half red and half blue: small, and still a picture with proportions.
const PICTURE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAABAAAAAICAYAAADwdn+XAAAAGElEQVR4nGP47+DwHx8mIP2fYdSA4WAAALF1PxDGETJaAAAAAElFTkSuQmCC",
  "base64",
);

/** Opens the dialog that adds an emoji on the Emoji page of the space and chooses a file in it. */
export async function chooseEmoji(page: Page, fileName: string, buffer: Buffer): Promise<Locator> {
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
export async function submitEmoji(page: Page, dialog: Locator): Promise<{ id: string; name: string }> {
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
export async function addEmoji(
  page: Page,
  fileName: string,
  buffer: Buffer = PICTURE,
): Promise<{ id: string; name: string }> {
  return submitEmoji(page, await chooseEmoji(page, fileName, buffer));
}

export function emojiRow(page: Page, name: string): Locator {
  return page.locator(`[data-testid="emoji-row"][data-name=${JSON.stringify(name)}]`);
}

/** The picture of an emoji of the space within an area of the page. */
export function customEmoji(scope: Locator, id: string): Locator {
  return scope.locator(`img[data-testid="custom-emoji"][data-emoji-id="${id}"]`);
}

/** The picture the browser took for an emoji is its animation, or the still one, and has loaded. */
export async function expectPicture(emoji: Locator, picture: "moving" | "still"): Promise<void> {
  const loaded = () =>
    emoji.evaluate((node) => {
      const image = node as HTMLImageElement;
      return image.complete && image.naturalWidth > 0 ? new URL(image.currentSrc).pathname.split("/").at(-1) : null;
    });
  await expect.poll(loaded).toBe(picture === "moving" ? "animation" : "image");
}
