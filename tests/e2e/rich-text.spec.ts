import type { Locator, Page } from "@playwright/test";
import { createSpace, signUp } from "./support/app.ts";
import {
  bodyAt,
  mainChannel,
  messageAt,
  openConversation,
  openMessageMenu,
  ownMemberId,
  spaceWithTwo,
  storedMessages,
} from "./support/chat.ts";
import { expectField } from "./support/composer.ts";
import { expect, test } from "./support/fixtures.ts";
import { suggestion } from "./support/interaction.ts";
import { newPerson } from "./support/sign-in.ts";

/** Signs a new person up into a Space of their own and opens its main channel; returns the channel. */
async function ownChannel(page: Page) {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  return main;
}

/** A button of the composer's formatting toolbar, by the shortcut it shares its name with. */
function formatButton(page: Page, id: string): Locator {
  return page
    .getByTestId("composer-toolbar")
    .locator(`[data-testid="format-button"][data-format=${JSON.stringify(id)}]`);
}

test("a list with a bold word and a mention needs no Markdown character, and is stored as Markdown", async ({
  page,
  newSession,
}) => {
  const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const input = page.getByTestId("composer-input");
  await expect(input).toHaveAttribute("data-field", "rich");

  await input.click();
  await expect(page.getByRole("toolbar", { name: "Formatierung" })).toBeVisible();
  await formatButton(page, "format.bulletList").click();
  await expect(formatButton(page, "format.bulletList")).toHaveAttribute("aria-pressed", "true");
  await formatButton(page, "format.bold").click();
  await expect(formatButton(page, "format.bold")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("format-announcer")).toHaveText("Fett an");
  await input.pressSequentially("Wichtig");
  await formatButton(page, "format.bold").click();
  await expect(page.getByTestId("format-announcer")).toHaveText("Fett aus");
  await input.pressSequentially(" für ");
  await input.pressSequentially(`@${ben.name}`);
  await expect(suggestion(page, `member:${bensId}`)).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  await expect(input.getByTestId("composer-mention")).toHaveText(`@${ben.name}`);
  await input.press("Shift+Enter");
  await input.pressSequentially("Zweiter Punkt");
  await input.press("Enter");

  await expect(messageAt(page, 1)).toHaveAttribute("data-own", "true");
  await expect(input).toHaveText("");
  expect((await storedMessages(page, main)).map((message) => message.body)).toEqual([
    `- **Wichtig** für <@${bensId}>\n- Zweiter Punkt`,
  ]);
  await expect(bodyAt(page, 1).locator("li")).toHaveCount(2);
  await expect(bodyAt(page, 1).locator("strong")).toHaveText("Wichtig");
  await expect(bodyAt(page, 1).getByTestId("mention")).toHaveAttribute("data-member-id", bensId);
});

test("Markdown typed into the rich-text field becomes formatting, and the shortcuts format too", async ({ page }) => {
  const main = await ownChannel(page);
  const input = page.getByTestId("composer-input");
  await expect(input).toHaveAttribute("data-field", "rich");

  await input.pressSequentially("Das ist **fett** und *schräg* und `code` ");
  await expect(input.locator("strong")).toHaveText("fett");
  await input.press("ControlOrMeta+b");
  await expect(formatButton(page, "format.bold")).toHaveAttribute("aria-pressed", "true");
  await input.pressSequentially("mehr");
  await input.press("ControlOrMeta+b");
  await input.press("Enter");
  await expect(messageAt(page, 1)).toHaveAttribute("data-own", "true");
  expect((await storedMessages(page, main)).map((message) => message.body)).toEqual([
    "Das ist **fett** und *schräg* und `code` **mehr**",
  ]);

  // Editing shows the same formatting, and saving unchanged keeps the text as it is.
  await openMessageMenu(page, messageAt(page, 1));
  await page.getByTestId("message-edit").click();
  const editor = page.getByTestId("message-editor-input");
  await expect(editor).toHaveAttribute("data-field", "rich");
  await expect(editor).toHaveText("Das ist fett und schräg und code mehr");
  await editor.press("End");
  await editor.pressSequentially("!");
  await editor.press("Enter");
  await expect(messageAt(page, 1)).toHaveAttribute("data-edited", "true");
  expect((await storedMessages(page, main)).map((message) => message.body)).toEqual([
    "Das ist **fett** und *schräg* und `code` **mehr**!",
  ]);
});

test("the switch leads to the text field with Markdown and back, with the same text; the account keeps the choice", async ({
  page,
}) => {
  await ownChannel(page);
  const input = page.getByTestId("composer-input");
  const toggle = page.getByRole("button", { name: "Formatierter Text" });
  await input.pressSequentially("Hallo **Welt** und mehr");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(input.locator("strong")).toHaveText("Welt");

  await toggle.click();
  await expect(input).toHaveAttribute("data-field", "text");
  await expect(input).toHaveValue("Hallo **Welt** und mehr");
  await expect(input).toBeFocused();
  await expect(page.getByTestId("composer-toolbar")).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-pressed", "false");

  // The choice belongs to the account: a new start keeps it.
  await page.reload();
  await expect(input).toHaveAttribute("data-field", "text");
  await expect(input).toHaveValue("Hallo **Welt** und mehr");

  await toggle.click();
  await expect(input).toHaveAttribute("data-field", "rich");
  await expect(input.locator("strong")).toHaveText("Welt");
  await expect(input).toBeFocused();
  await page.reload();
  await expect(input).toHaveAttribute("data-field", "rich");
});

test("pasted formatted text becomes the subset, and no HTML reaches the text", async ({ page }) => {
  const main = await ownChannel(page);
  const input = page.getByTestId("composer-input");
  await input.click();
  await input.evaluate((element) => {
    const data = new DataTransfer();
    data.setData(
      "text/html",
      [
        "<h1>Titel</h1>",
        '<p><b>fett</b>, <u>unterstrichen</u>, <span style="color: red">rot</span>, ',
        '<a href="javascript:alert(1)">böse</a>, <a href="https://example.com/doku">gut</a></p>',
        "<ul><li>eins</li><li><i>zwei</i></li></ul>",
        "<script>alert(1)</script><img src=x onerror=alert(1)>",
      ].join(""),
    );
    data.setData("text/plain", "Titel");
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(input.locator("li")).toHaveCount(2);
  await input.press("Enter");
  await expect(messageAt(page, 1)).toHaveAttribute("data-own", "true");
  const [stored] = await storedMessages(page, main);
  expect(stored?.body).toBe(
    "# Titel\n**fett**, unterstrichen, rot, böse, [gut](https://example.com/doku)\n- eins\n- *zwei*",
  );
  await expect(bodyAt(page, 1).locator("strong")).toHaveText("fett");
  await expect(bodyAt(page, 1).locator("a")).toHaveAttribute("href", "https://example.com/doku");
  await expect(bodyAt(page, 1).locator("li")).toHaveCount(2);
});

test("a link comes from the toolbar or its shortcut, only to an address a message links", async ({ page }) => {
  const main = await ownChannel(page);
  const input = page.getByTestId("composer-input");
  await input.pressSequentially("Siehe Doku");
  for (let step = 0; step < 4; step++) {
    await input.press("Shift+ArrowLeft");
  }
  await input.press("ControlOrMeta+Shift+u");
  const dialog = page.getByTestId("format-link-dialog");
  const address = dialog.getByTestId("format-link-input");
  await expect(address).toBeFocused();
  await address.fill("javascript:alert(1)");
  await dialog.getByTestId("format-link-apply").click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await address.fill("example.com/doku");
  await address.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(input).toBeFocused();
  await expect(input.locator("a")).toHaveText("Doku");
  await expect(formatButton(page, "format.link")).toHaveAttribute("aria-pressed", "true");

  // In a link, the dialog shows where it leads; another address changes it, an invalid one is pointed out as typed.
  await input.press("End");
  await input.press("ArrowLeft");
  await input.press("ControlOrMeta+Shift+u");
  await expect(address).toHaveValue("https://example.com/doku");
  await address.fill("javascript:alert(1)");
  await address.press("Enter");
  await expect(dialog.getByRole("alert")).toBeVisible();
  await address.fill("ftp://example.org");
  await expect(dialog.getByRole("alert")).toBeVisible();
  await address.fill("example.org/neu");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await address.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(input.locator("a")).toHaveAttribute("href", "https://example.org/neu");
  await input.press("End");
  await input.press("Enter");
  await expect(messageAt(page, 1)).toHaveAttribute("data-own", "true");
  expect((await storedMessages(page, main)).map((message) => message.body)).toEqual([
    "Siehe [Doku](https://example.org/neu)",
  ]);

  // Editing, "Remove link" leaves the text.
  await openMessageMenu(page, messageAt(page, 1));
  await page.getByTestId("message-edit").click();
  const editor = page.getByTestId("message-editor-input");
  await expect(editor.locator("a")).toHaveText("Doku");
  await editor.press("End");
  await editor.press("ArrowLeft");
  await editor.press("ControlOrMeta+Shift+u");
  await expect(address).toHaveValue("https://example.org/neu");
  await dialog.getByTestId("format-link-remove").click();
  await expect(dialog).toBeHidden();
  await expect(editor.locator("a")).toHaveCount(0);
  await expect(editor).toHaveText("Siehe Doku");
  await editor.press("Enter");
  await expect(messageAt(page, 1)).toHaveAttribute("data-edited", "true");
  expect((await storedMessages(page, main)).map((message) => message.body)).toEqual(["Siehe Doku"]);
  await expect(bodyAt(page, 1).locator("a")).toHaveCount(0);
});

test("where the editor cannot be loaded, the text field stays, the switch says why, and sending works", async ({
  page,
  guard,
}) => {
  // The editor's file does not arrive; its failure is reported in the console.
  guard.allowConsole(/Failed to fetch dynamically imported module|ERR_FAILED/);
  await page.route(/\/assets\/controller-[^/]+\.js$/, (route) => route.abort());
  const main = await ownChannel(page);
  const input = page.getByTestId("composer-input");
  const toggle = page.getByTestId("composer-mode");
  await expect(toggle).toHaveAttribute("data-unavailable", "");
  await expect(toggle).toHaveAttribute(
    "title",
    "Formatierter Text ließ sich nicht laden. Du schreibst im Textfeld mit Markdown.",
  );
  await expect(input).toHaveAttribute("data-field", "text");
  await input.fill("Trotzdem **fett**");
  await input.press("Enter");
  await expect(messageAt(page, 1)).toHaveAttribute("data-own", "true");
  expect((await storedMessages(page, main)).map((message) => message.body)).toEqual(["Trotzdem **fett**"]);
});

test("an edit opened before the editor arrives takes the focus only where nobody moved it", async ({ page }) => {
  await ownChannel(page);
  const input = page.getByTestId("composer-input");
  await input.pressSequentially("Erste Fassung");
  await input.press("Enter");
  await expect(messageAt(page, 1)).toHaveAttribute("data-own", "true");

  // The page starts anew, and the editor's file takes its time.
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/\/assets\/controller-[^/]+\.js$/, async (route) => {
    await held;
    await route.continue();
  });
  await page.reload();
  await expect(input).toHaveAttribute("data-field", "text");
  await openMessageMenu(page, messageAt(page, 1));
  await page.getByTestId("message-edit").click();
  const editor = page.getByTestId("message-editor-input");
  await expect(editor).toBeFocused();

  // Meanwhile the person moves on to the buttons; the editor that arrives then leaves the focus there.
  const cancel = page.getByTestId("message-editor-cancel");
  await cancel.focus();
  release();
  await expect(editor).toHaveAttribute("data-field", "rich");
  await expect(cancel).toBeFocused();
});

test("an input method composes in the rich-text field: Enter during a composition sends nothing", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "The composition comes through the DevTools protocol of Chromium.");
  const main = await ownChannel(page);
  const input = page.getByTestId("composer-input");
  const cdp = await page.context().newCDPSession(page);
  await input.click();

  // Japanese in bold: kana while composing, the kanji the person chooses when committing.
  await input.press("ControlOrMeta+b");
  await cdp.send("Input.imeSetComposition", { text: "にほんご", selectionStart: 4, selectionEnd: 4 });
  await expectField(input).toHaveValue("にほんご");
  // The key with which the input method confirms its choice, as the browser reports it.
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true, keyCode: 229 });
  await cdp.send("Input.insertText", { text: "日本語" });
  await expectField(input).toHaveValue("日本語");
  await expect(input.locator("strong")).toHaveText("日本語");
  await input.press("ControlOrMeta+b");

  // Korean composes syllable by syllable; committing repeats no letter.
  await input.pressSequentially(" ");
  for (const step of ["ㅎ", "하", "한"]) {
    await cdp.send("Input.imeSetComposition", { text: step, selectionStart: 1, selectionEnd: 1 });
  }
  await cdp.send("Input.insertText", { text: "한" });
  for (const step of ["ㄱ", "그", "글"]) {
    await cdp.send("Input.imeSetComposition", { text: step, selectionStart: 1, selectionEnd: 1 });
  }
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true, keyCode: 229 });
  await cdp.send("Input.insertText", { text: "글" });
  await expectField(input).toHaveValue("日本語 한글");
  expect(await storedMessages(page, main)).toEqual([]);

  await input.press("Enter");
  await expect(messageAt(page, 1)).toHaveAttribute("data-own", "true");
  expect((await storedMessages(page, main)).map((message) => message.body)).toEqual(["**日本語** 한글"]);
});

test("the toolbar is a labeled toolbar operated by keyboard, and the field a labeled text box", async ({ page }) => {
  const main = await ownChannel(page);
  const input = page.getByTestId("composer-input");
  await expect(page.getByRole("textbox", { name: `Nachricht an #${main.name}` })).toHaveAttribute(
    "data-testid",
    "composer-input",
  );
  // It shows as soon as the person writes.
  await input.click();
  await expect(page.getByTestId("composer-toolbar")).toMatchAriaSnapshot(`
    - toolbar "Formatierung":
      - 'button "Textgröße: Text"'
      - button "Fett" [pressed=false]
      - button "Kursiv" [pressed=false]
      - button "Durchgestrichen" [pressed=false]
      - button "Code" [pressed=false]
      - button "Link" [pressed=false]
      - button "Aufzählung" [pressed=false]
      - button "Nummerierte Liste" [pressed=false]
      - button "Zitat" [pressed=false]
      - button "Codeblock" [pressed=false]
      - button "Tabelle"
      - button "Formel"
  `);
  await expect(formatButton(page, "format.bold")).toHaveAttribute("title", /^Fett \(.+\)$/);

  // The toolbar is one stop for Tab, before the switch, the paper clip, the buttons that record a clip and the one for
  // the priority; the arrow keys move within it.
  await input.press("Shift+Tab");
  await expect(page.getByTestId("composer-priority")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByTestId("composer-record-video")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByTestId("composer-record-audio")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByTestId("composer-attach")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByTestId("composer-mode")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(formatButton(page, "format.size")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(formatButton(page, "format.bold")).toBeFocused();
  await page.keyboard.press("End");
  await expect(formatButton(page, "format.formula")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(formatButton(page, "format.size")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Space");
  // The format applies at the caret in the field, which has focus again; a screen reader hears the change.
  await expect(page.getByTestId("format-announcer")).toHaveText("Kursiv an");
  await expect(input).toBeFocused();
  await expect(formatButton(page, "format.italic")).toHaveAttribute("aria-pressed", "true");
  await input.pressSequentially("schräg");
  for (let step = 0; step < 6; step++) {
    await page.keyboard.press("Shift+Tab");
  }
  await expect(formatButton(page, "format.italic")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("format-announcer")).toHaveText("Kursiv aus");
  await input.pressSequentially(" gerade");
  await input.press("Enter");
  await expect(messageAt(page, 1)).toHaveAttribute("data-own", "true");
  expect((await storedMessages(page, main)).map((message) => message.body)).toEqual(["*schräg* gerade"]);
});
