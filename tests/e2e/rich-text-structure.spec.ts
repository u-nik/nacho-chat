import type { Locator, Page } from "@playwright/test";
import { accessibilityProblems, expectAccessible } from "./support/accessibility.ts";
import { createSpace, memberRow, openView, roleOption, signUp } from "./support/app.ts";
import {
  bodyAt,
  type Conversation,
  changeSettings,
  mainChannel,
  messageAt,
  openConversation,
  openMessageMenu,
  postMessages,
  spaceWithTwo,
  storedMessages,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/sign-in.ts";

// Headings, tables and formulas (docs/specification.md 3.7): made without Markdown, shown the same to everybody. These
// tests run in Chromium, WebKit and Firefox: each draws formulas and moves the caret in a table in its own way.

const INTEGRAL = "\\int_0^1 x^2 dx = \\frac{1}{3}";

/** Signs a new person up into a Space of their own, with formulas, and opens its main channel; returns the channel. */
async function ownChannel(page: Page): Promise<Conversation> {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await changeSettings(page, main.spaceId, { formulas: true });
  await openConversation(page, main.name);
  await expect(formatButton(page, "format.formula")).toHaveCount(1);
  return main;
}

/** What the page asks for from now on that only formulas need: their font, KaTeX and its worker. */
function partsForFormulas(page: Page): () => string[] {
  const parts: string[] = [];
  page.on("request", (request) => {
    const file = new URL(request.url()).pathname.split("/").at(-1) ?? "";
    if (/stix|katex|formula/i.test(file)) {
      // Without the hash of the build, which can have a hyphen of its own.
      parts.push(["formula-worker", "stix-two-math"].find((name) => file.startsWith(`${name}-`)) ?? file);
    }
  });
  return () => [...new Set(parts)].sort();
}

function field(page: Page): Locator {
  return page.getByTestId("composer-input");
}

/** A button of a formatting toolbar, by the ID of its action. */
function formatButton(page: Page, id: string, toolbar = "composer-toolbar"): Locator {
  return page.getByTestId(toolbar).locator(`[data-testid="format-button"][data-format=${JSON.stringify(id)}]`);
}

/** Types the cells of a table one after the other, with Tab between them. */
async function typeCells(page: Page, cells: readonly string[]): Promise<void> {
  for (const [index, cell] of cells.entries()) {
    if (index > 0) {
      await page.keyboard.press("Tab");
    }
    await page.keyboard.type(cell);
  }
}

/** Pastes as another program would hand it over. */
async function paste(input: Locator, data: Record<string, string>): Promise<void> {
  await input.evaluate((element, formats) => {
    const clipboard = new DataTransfer();
    for (const [type, value] of Object.entries(formats)) {
      clipboard.setData(type, value);
    }
    const event = new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true });
    if ((event.clipboardData?.types.length ?? 0) === 0) {
      // Firefox leaves the data of an event made by a script out.
      Object.defineProperty(event, "clipboardData", { value: clipboard });
    }
    element.dispatchEvent(event);
  }, data);
}

async function storedBodies(page: Page, channel: Conversation): Promise<string[]> {
  return (await storedMessages(page, channel)).map((message) => message.body);
}

test.beforeEach(({ guard }) => {
  // Playwright's own part in Firefox, when the application ends a worker that took too long.
  guard.allowConsole(/chrome:\/\/juggler\//);
  // WebKit does not know this key of the viewport.
  guard.allowConsole(/^Viewport argument key "interactive-widget" not recognized and ignored\.$/);
});

test("a Space has no formulas until an owner switches them on, and its pages load nothing for them", async ({
  page,
  newSession,
}) => {
  const parts = partsForFormulas(page);
  const { ben, bensPage, main } = await spaceWithTwo(page, newSession);
  await openConversation(page, main.name);
  const input = field(page);
  await input.click();
  await expect(formatButton(page, "format.table")).toBeVisible();
  await expect(formatButton(page, "format.formula")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+Alt+Shift+KeyM");
  await page.keyboard.type("Es gilt $$E = mc^2$$");
  await expect(page.getByTestId("format-formula-dialog")).toHaveCount(0);
  await expect(input).toHaveText("Es gilt $$E = mc^2$$");
  await page.keyboard.press("Enter");
  await expect(messageAt(page, 1)).toHaveAttribute("data-own", "true");
  await expect(bodyAt(page, 1)).toHaveText("Es gilt $$E = mc^2$$");
  await page.keyboard.press("ControlOrMeta+/");
  const shortcuts = page.getByTestId("shortcuts-dialog").getByTestId("shortcut");
  await expect(shortcuts.and(page.locator('[data-id="format.table"]'))).toHaveCount(1);
  await expect(shortcuts.and(page.locator('[data-id="format.formula"]'))).toHaveCount(0);
  // Its keys stay its own, for the Spaces that have formulas.
  const other = shortcuts.and(page.locator('[data-id="format.table"]'));
  await other.getByTestId("shortcut-change").click();
  await expect(other.getByTestId("shortcut-recording")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Alt+Shift+KeyM");
  await expect(other.getByTestId("shortcut-problem")).toContainText("Schon belegt in Spaces, die Formeln zeichnen");
  await page.keyboard.press("Escape");
  await expect(other.getByTestId("shortcut-recording")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("shortcuts-dialog")).toHaveCount(0);
  // The field for editing and the one with Markdown leave it alone as well.
  await openMessageMenu(page, messageAt(page, 1));
  await page.getByTestId("message-edit").click();
  await expect(page.getByTestId("message-editor-input")).toHaveText("Es gilt $$E = mc^2$$");
  await expect(formatButton(page, "format.formula", "message-editor-toolbar")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await input.click();
  await page.getByTestId("composer-mode").click();
  await expect(input).toHaveAttribute("data-field", "text");
  await input.fill("$$x$$");
  await page.getByTestId("composer-mode").click();
  await expect(input).toHaveAttribute("data-field", "rich");
  await expect(input).toHaveText("$$x$$");
  await expect(page.getByTestId("formula")).toHaveCount(0);
  expect(parts()).toEqual([]);

  // An admin sees the switch locked.
  await openView(page, "members");
  await memberRow(page, ben).getByTestId("member-menu").click();
  await roleOption(page, "admin").click();
  await expect(page.getByTestId("toast-role-changed")).toBeVisible();
  await bensPage.reload();
  await openView(bensPage, "settings");
  await expect(bensPage.getByTestId("setting-formulas")).toBeDisabled();
  await expect(bensPage.getByTestId("setting-formulas-lock")).toHaveAttribute("data-lock", "owner");
  await openConversation(bensPage, main.name);
  await expect(bodyAt(bensPage, 1)).toHaveText("Es gilt $$E = mc^2$$");
  await expect(formatButton(bensPage, "format.formula")).toHaveCount(0);

  // An owner switches them on: what was written earlier is a formula at once, also on a page that is open.
  await openView(page, "settings");
  await expect(page.getByTestId("setting-formulas")).toHaveAttribute("aria-checked", "false");
  await page.getByTestId("setting-formulas").click();
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();
  await expect(bodyAt(bensPage, 1).locator('[data-formula="drawn"] math')).toHaveCount(1);
  await expect(formatButton(bensPage, "format.formula")).toHaveCount(1);
  await page.getByTestId("space-audit-log-link").click();
  await expect(page.locator('[data-action="space.updated"]').getByTestId("audit-entry-text")).toContainText("Formeln");
  await openConversation(page, main.name);
  await expect(bodyAt(page, 1).locator('[data-formula="drawn"] math')).toHaveCount(1);
  await expect(input.locator('[data-formula="drawn"]')).toHaveCount(1);
  expect(parts()).toEqual(["formula-worker", "stix-two-math"]);

  // What the toolbar has open goes with the field it was opened for, and does not come back with the next one.
  const button = formatButton(page, "format.formula");
  await input.click();
  await button.click();
  await expect(page.getByTestId("format-formula-dialog")).toBeVisible();
  await changeSettings(page, main.spaceId, { formulas: false });
  await expect(button).toHaveCount(0);
  await expect(input).toHaveText("$$x$$");
  await changeSettings(page, main.spaceId, { formulas: true });
  await expect(button).toHaveCount(1);
  await expect(page.getByTestId("format-formula-dialog")).toHaveCount(0);
  await input.click();
  await formatButton(page, "format.link").click();
  await expect(page.getByTestId("format-link-dialog")).toBeVisible();
  await changeSettings(page, main.spaceId, { formulas: false });
  await expect(button).toHaveCount(0);
  await expect(page.getByTestId("format-link-dialog")).toHaveCount(0);
});

test("a page without a formula loads neither the font nor the worker, also where the Space has formulas", async ({
  page,
}) => {
  const parts = partsForFormulas(page);
  const main = await ownChannel(page);
  await postMessages(page, main, ["# Plan\n\n| a | b |\n| --- | --- |\n| 1 | **2** |\n\n`$$x$$` kostet $5"]);
  await expect(bodyAt(page, 1).locator("td")).toHaveCount(2);
  await field(page).click();
  await page.keyboard.type("Nur $5 oder $$ und `code`");
  await page.reload();
  await expect(bodyAt(page, 1).locator("td")).toHaveCount(2);
  await expect(formatButton(page, "format.formula")).toHaveCount(1);
  expect(parts()).toEqual([]);

  await postMessages(page, main, ["$$x^2$$"]);
  await expect(bodyAt(page, 2).locator('[data-formula="drawn"] math')).toHaveCount(1);
  expect(parts()).toEqual(["formula-worker", "stix-two-math"]);
  // It is there, and the formula is drawn with it.
  await expect.poll(() => page.evaluate(() => document.fonts.check('1em "Nacho Math"'))).toBe(true);
});

test("the toolbar makes a heading, a table and a formula; the message shows them, and editing keeps and changes them", async ({
  page,
  guard,
}) => {
  const main = await ownChannel(page);
  const input = field(page);
  await input.click();
  await formatButton(page, "format.size").click();
  await page.getByTestId("format-size-menu").getByRole("menuitemradio", { name: "Überschrift 1" }).click();
  await expect(page.getByTestId("format-announcer")).toHaveText("Überschrift 1 an");
  await expect(formatButton(page, "format.size")).toHaveAccessibleName("Textgröße: Überschrift 1");
  await expect(input).toBeFocused();
  await page.keyboard.type("Quartal");
  await page.keyboard.press("Shift+Enter");

  await formatButton(page, "format.table").click();
  await expect(page.getByTestId("format-announcer")).toHaveText(
    "Tabelle mit 3 Spalten und 2 Zeilen unter der Kopfzeile",
  );
  await expect(input).toBeFocused();
  await typeCells(page, ["Region", "Umsatz", "Anteil", "Nord", "1200", "60 %", "Süd", "800", "40 %"]);
  // In the table, its button opens the menu for it.
  const table = formatButton(page, "format.table");
  await expect(table).toHaveAccessibleName("Tabelle ändern");
  await table.click();
  await page.getByTestId("format-table-align-right").click();
  await expect(input).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.type("Es gilt ");

  await formatButton(page, "format.formula").click();
  const dialog = page.getByTestId("format-formula-dialog");
  const source = dialog.getByTestId("format-formula-input");
  await expect(source).toBeFocused();
  await source.pressSequentially("E = mc^2");
  await expect(dialog.getByTestId("format-formula-preview").locator("math")).toHaveCount(1);
  await source.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(input).toBeFocused();
  await expect(input.getByTestId("formula")).toHaveAttribute("data-formula", "drawn");
  await page.keyboard.type(" immer");
  await page.keyboard.press("Enter");

  await expect(messageAt(page, 1)).toHaveAttribute("data-own", "true");
  await expect(input).toHaveText("");
  const cells = "| Region | Umsatz | Anteil |\n| --- | --- | --: |\n| Nord | 1200 | 60 % |\n| Süd | 800 | 40 % |";
  expect(await storedBodies(page, main)).toEqual([`# Quartal\n\n${cells}\n\nEs gilt $$E = mc^2$$ immer`]);
  const body = bodyAt(page, 1);
  await expect(body.getByRole("heading", { name: "Quartal", level: 3 })).toBeVisible();
  await expect(body.getByRole("columnheader")).toHaveText(["Region", "Umsatz", "Anteil"]);
  await expect(body.getByRole("cell", { name: "60 %" })).toHaveCSS("text-align", "right");
  await expect(body.getByTestId("formula")).toHaveAttribute("data-formula", "drawn");
  await expect(body.locator("math")).toHaveCount(1);

  // The edit field shows the same; a click on the formula opens its dialog, and the table keeps what it was.
  await openMessageMenu(page, messageAt(page, 1));
  await page.getByTestId("message-edit").click();
  const editor = page.getByTestId("message-editor-input");
  await expect(editor).toHaveAttribute("data-field", "rich");
  await expect(editor.locator("h1")).toHaveText("Quartal");
  await expect(editor.locator("tr")).toHaveCount(3);
  // The field moves while the composer below gets smaller, and a click may miss the formula.
  await expect(async () => {
    await editor.getByTestId("composer-formula").click({ timeout: 1000 });
    await expect(source).toHaveValue("E = mc^2", { timeout: 1000 });
  }).toPass();
  await source.fill(INTEGRAL);
  await dialog.getByTestId("format-formula-place").selectOption({ label: "In einer eigenen Zeile" });
  await dialog.getByTestId("format-formula-apply").click();
  await expect(dialog).toBeHidden();
  await expect(editor.getByTestId("formula")).toHaveAttribute("data-display", "block");
  // WebKit's note that the row, which changes while the edit is saved, has to wait for the next frame (phone.spec.ts).
  guard.allowConsole(/^ResizeObserver loop completed with undelivered notifications\.$/);
  await editor.press("Enter");
  await expect(messageAt(page, 1)).toHaveAttribute("data-edited", "true");
  expect(await storedBodies(page, main)).toEqual([`# Quartal\n\n${cells}\n\nEs gilt\n$$\n${INTEGRAL}\n$$\nimmer`]);
  await expect(body.getByTestId("formula")).toHaveAttribute("data-display", "block");
  await expect(body.locator("mfrac")).toHaveCount(1);
});

test("all three are made, changed and sent with the keyboard alone", async ({ page }) => {
  const main = await ownChannel(page);
  const input = field(page);
  await input.focus();
  await page.keyboard.press("ControlOrMeta+Alt+Shift+Digit2");
  await expect(input.locator("h2")).toHaveCount(1);
  await page.keyboard.type("Plan");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.press("ControlOrMeta+Alt+Shift+KeyG");
  await expect(input.locator("table")).toHaveCount(1);
  await typeCells(page, ["a", "b"]);

  // The same shortcut opens the table's menu there: the column goes, and the caret goes on in the one after it.
  await page.keyboard.press("ControlOrMeta+Alt+Shift+KeyG");
  const menu = page.getByTestId("format-table-menu");
  await expect(menu.getByTestId("format-table-row-above")).toBeFocused();
  await page.keyboard.press("End");
  await expect(menu.getByTestId("format-table-remove")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(menu.getByTestId("format-table-remove-column")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toBeHidden();
  await expect(input).toBeFocused();
  await expect(input.locator("th")).toHaveCount(2);
  await expect(page.getByTestId("format-announcer")).toHaveText(
    "Tabelle mit 2 Spalten und 2 Zeilen unter der Kopfzeile",
  );
  await page.keyboard.type("c");
  await page.keyboard.press("Tab");

  // A formula in a cell stands within the text: its dialog offers nothing else.
  await page.keyboard.press("ControlOrMeta+Alt+Shift+KeyM");
  const dialog = page.getByTestId("format-formula-dialog");
  await expect(dialog.getByTestId("format-formula-input")).toBeFocused();
  await page.keyboard.type("|x|");
  await expect(dialog.getByTestId("format-formula-place")).toBeDisabled();
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(input.locator("td").first().locator("math")).toHaveCount(1);
  // The arrow key selects it, a screen reader hears what it is, and Enter opens it instead of sending.
  await page.keyboard.press("ArrowLeft");
  await expect(formatButton(page, "format.formula")).toHaveAttribute("data-on", "true");
  await expect(page.getByText("Formel |x|. Enter ändert sie.")).toBeAttached();
  await page.keyboard.press("Enter");
  await expect(dialog.getByTestId("format-formula-input")).toHaveValue("|x|");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("|x| + 1");
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(input).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(messageAt(page, 1)).toHaveAttribute("data-own", "true");
  expect(await storedBodies(page, main)).toEqual([
    "## Plan\n\n| a | c |\n| --- | --- |\n| $$\\|x\\| + 1$$ |  |\n|  |  |",
  ]);
  await expect(bodyAt(page, 1).locator("td math")).toHaveCount(1);
});

test("Tab leads into a table, from cell to cell and out again, and Enter in a cell sends", async ({ page }) => {
  const main = await ownChannel(page);
  const input = field(page);
  await input.click();
  await page.keyboard.type("davor");
  await formatButton(page, "format.table").click();
  await expect(input).toBeFocused();
  const row = page.getByTestId("composer-toolbar").locator('[data-format="format.table"][data-on="true"]');
  // Nine cells, and out of the last one into the line below.
  for (let step = 0; step < 9; step += 1) {
    await expect(row).toHaveCount(1);
    await page.keyboard.press("Tab");
  }
  await expect(row).toHaveCount(0);
  await expect(input).toBeFocused();
  await page.keyboard.type("danach");
  // Outside the table, Tab goes on in the page.
  await page.keyboard.press("Tab");
  await expect(input).not.toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(input).toBeFocused();

  // With the arrow keys into its last cell, and with Shift+Tab out at the beginning.
  await expect.poll(() => page.evaluate(() => getSelection()?.anchorNode?.textContent)).toBe("danach");
  await page.keyboard.press("ArrowUp");
  await expect(row).toHaveCount(1);
  for (let step = 0; step < 9; step += 1) {
    await page.keyboard.press("Shift+Tab");
    if ((await row.count()) === 0) {
      break;
    }
  }
  await expect(row).toHaveCount(0);
  await page.keyboard.type("!");
  await page.keyboard.press("Tab");
  await expect(input).not.toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("ArrowDown");
  await expect(row).toHaveCount(1);
  await page.keyboard.type("x");
  await page.keyboard.press("Enter");
  await expect(messageAt(page, 1)).toHaveAttribute("data-own", "true");
  const [body] = await storedBodies(page, main);
  expect(body).toMatch(/^davor!\n\n\|[^\n]* x \|/u);
  expect(body).toMatch(/\n\ndanach$/u);
});

test("typed Markdown becomes a heading, a table and a formula", async ({ page }) => {
  const main = await ownChannel(page);
  const input = field(page);
  await input.click();
  await page.keyboard.type("### Werte");
  await expect(input.locator("h3")).toHaveText("Werte");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("| a | b |");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("| --- | :-: |");
  await expect(input.locator("tr")).toHaveCount(2);
  await typeCells(page, ["1", "2"]);
  await page.keyboard.press("Tab");
  await page.keyboard.type("für 5 $ gilt $$x_1 * x_2$$");
  await expect(input.getByTestId("composer-formula")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(messageAt(page, 1)).toHaveAttribute("data-own", "true");
  expect(await storedBodies(page, main)).toEqual([
    "### Werte\n\n| a | b |\n| --- | :-: |\n| 1 | 2 |\n\nfür 5 $ gilt $$x_1 * x_2$$",
  ]);
});

test("a table and a heading pasted from a page stay what they are; one too large arrives as text, with a notice", async ({
  page,
}) => {
  const main = await ownChannel(page);
  const input = field(page);
  await input.click();
  await paste(input, {
    "text/html": [
      "<style>td { color: red }</style><h2>Umsatz</h2>",
      '<table style="width: 900px"><tbody>',
      '<tr><td><b>Region</b></td><td style="background: red">Betrag | netto</td></tr>',
      '<tr><td>Nord<br>Süd</td><td><a href="https://example.com/x">1.200 $</a></td></tr>',
      "</tbody></table>",
      '<p onclick="alert(1)">Stand heute</p>',
    ].join(""),
    "text/plain": "Region\tBetrag\nNord\t1.200 $",
  });
  await expect(input.locator("h2")).toHaveText("Umsatz");
  await expect(input.locator("tr")).toHaveCount(2);
  await expect(input.locator("table [style*=background]")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(messageAt(page, 1)).toHaveAttribute("data-own", "true");
  expect(await storedBodies(page, main)).toEqual([
    [
      "## Umsatz",
      "",
      "| **Region** | Betrag \\| netto |",
      "| --- | --- |",
      "| Nord Süd | [1.200 $](https://example.com/x) |",
      "",
      "Stand heute",
    ].join("\n"),
  ]);

  // What a message shows can be copied into the field again, with the size its heading has there.
  const copied = await bodyAt(page, 1).evaluate((element) => element.innerHTML);
  await input.click();
  await paste(input, { "text/html": copied, "text/plain": "Umsatz" });
  await expect(input.locator("h2")).toHaveText("Umsatz");
  await expect(input.locator("tr")).toHaveCount(2);
  await input.press("ControlOrMeta+a");
  await input.press("Backspace");

  // 101 rows below the header are one too many.
  const rows = (count: number) =>
    `<table>${Array.from({ length: count }, (_, row) => `<tr><td>Zeile ${row}</td><td>x</td></tr>`).join("")}</table>`;
  await paste(input, { "text/html": rows(101), "text/plain": "Zeile" });
  await expect(input.locator("tr")).toHaveCount(101);
  await expect(page.getByTestId("toast-table-as-text")).toHaveCount(0);
  await input.press("ControlOrMeta+a");
  await input.press("Backspace");
  await paste(input, { "text/html": rows(102), "text/plain": "Zeile" });
  await expect(page.getByTestId("toast-table-as-text")).toContainText("20 Spalten und 100 Zeilen");
  await expect(input.locator("table")).toHaveCount(0);
  await expect(input.locator("p").first()).toHaveText("Zeile 0 | x");
  await input.press("ControlOrMeta+a");
  await input.press("Backspace");

  // So are the columns of cells that reach down from the rows above, and what stood on lines of its own stays apart.
  const tall = `<tr>${"<td rowspan=3><p>a</p><p>b<br>c</p></td>".repeat(10)}</tr>`;
  await paste(input, { "text/html": `<table>${tall.repeat(3)}</table>`, "text/plain": "a" });
  await expect(input.locator("table")).toHaveCount(0);
  await expect(input.locator("p").first()).toHaveText(Array.from({ length: 10 }, () => "a b c").join(" | "));
  await input.press("ControlOrMeta+a");
  await input.press("Backspace");
  // One in the header reaches no further than that.
  const wide = (cell: string) => `<tr>${cell.repeat(20)}</tr>`;
  const header = `<thead>${wide("<th rowspan=0>a</th>")}</thead><tbody>${wide("<td>b</td>")}</tbody>`;
  await paste(input, { "text/html": `<table>${header}</table>`, "text/plain": "a" });
  await expect(input.locator("tr")).toHaveCount(2);
  await expect(input.locator("td")).toHaveText(Array.from({ length: 20 }, () => "b"));
});

test("text pasted from a program that writes its formats as styles keeps them", async ({ page }) => {
  await ownChannel(page);
  const input = field(page);
  await input.click();
  // Google Docs: a <b> around everything that is not bold.
  await paste(input, {
    "text/html": [
      '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr" style="line-height:1.38">',
      '<span style="font-weight:400;color:#000000">Das ist </span><span style="font-weight:700">wichtig</span>',
      '<span style="font-weight:400"> und </span><span style="font-style:italic;font-weight:400">neu</span></p></b>',
    ].join(""),
    "text/plain": "Das ist wichtig und neu",
  });
  await expect(input.locator("strong")).toHaveText("wichtig");
  await expect(input.locator("em")).toHaveText("neu");
  await expect(input).toHaveText("Das ist wichtig und neu");
  await input.press("ControlOrMeta+a");
  await input.press("Backspace");
  // An editor for code.
  await paste(input, {
    "text/html":
      '<div style="color:#ccc;font-family:Menlo, monospace;white-space:pre"><div><span>a = 1</span></div><div>b = 2</div></div>',
    "text/plain": "a = 1\nb = 2",
  });
  await expect(input.locator("code")).toHaveText("a = 1b = 2");
});

test("a formula that cannot be read, or would do anything but show, is its source; a price is none", async ({
  page,
}) => {
  const main = await ownChannel(page);
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await postMessages(page, main, [
    "kaputt: $$\\frac{a}{$$ und gut: $$a^2$$",
    "$$\\href{javascript:alert(1)}{x}$$ $$\\includegraphics{https://example.com/x.png}$$",
    `$$\\def\\a{\\a\\a}\\a$$ und $$\\rule{9999em}{9999em}$$ und $$${"x".repeat(1001)}$$`,
    "Es kostet $5 oder $6, `$$x$$` bleibt Code",
  ]);
  await expect(bodyAt(page, 1).getByTestId("formula")).toHaveCount(2);
  await expect(bodyAt(page, 1).locator('[data-formula="source"]')).toHaveText("$$\\frac{a}{$$");
  await expect(bodyAt(page, 1).locator('[data-formula="drawn"] math')).toHaveCount(1);
  await expect(bodyAt(page, 2).locator('[data-formula="source"]')).toHaveCount(2);
  await expect(bodyAt(page, 2).locator("a, img")).toHaveCount(0);
  await expect(bodyAt(page, 3).getByTestId("formula")).toHaveCount(3);
  await expect(bodyAt(page, 3).locator('[data-formula="pending"]')).toHaveCount(0);
  const size = await bodyAt(page, 3).evaluate((element) => [
    element.scrollWidth - element.clientWidth,
    element.clientHeight,
  ]);
  expect(size[0]).toBeLessThanOrEqual(1);
  expect(size[1]).toBeLessThan(2000);
  await expect(bodyAt(page, 4).getByTestId("formula")).toHaveCount(0);
  await expect(bodyAt(page, 4)).toHaveText("Es kostet $5 oder $6, $$x$$ bleibt Code");
  expect(requests.filter((url) => url.includes("example.com"))).toEqual([]);
});

test("a formula stands on the line of its text, in a box as wide as it is", async ({ page }) => {
  const main = await ownChannel(page);
  const short = [
    "x",
    "E=mc^2",
    "\\frac12",
    "\\hat{H}",
    "\\hat{A}=\\hat{B}",
    "\\hat{\\jmath}",
    "\\widehat{ab}",
    "\\left(x\\right)",
  ];
  await postMessages(page, main, [
    short.map((source) => `Text $$${source}$$`).join(" "),
    `Text $$${Array(12).fill(INTEGRAL).join(" + ")}$$`,
    "$$\n\\hat{H}\\psi=\\overrightarrow{AB}\n$$",
  ]);
  // How far each formula of a message stands from the line of its text, and how much of it its box hides.
  const drawn = (index: number) =>
    bodyAt(page, index).evaluate((body) =>
      Array.from(body.querySelectorAll<HTMLElement>('[data-formula="drawn"]'), (frame) => {
        const inFormula = document.createElementNS("http://www.w3.org/1998/Math/MathML", "mspace");
        const inText = document.createElement("span");
        inText.style.display = "inline-block";
        // Beside each other, also where the formula has a line of its own.
        const text = frame.parentElement as HTMLElement;
        text.style.whiteSpace = "nowrap";
        frame.querySelector("math > *")?.prepend(inFormula);
        frame.before(inText);
        const away = inText.getBoundingClientRect().bottom - inFormula.getBoundingClientRect().bottom;
        inFormula.remove();
        inText.remove();
        text.style.whiteSpace = "";
        return { away: Math.abs(away), hidden: frame.scrollWidth - frame.clientWidth };
      }),
    );
  await expect(bodyAt(page, 1).locator('[data-formula="drawn"]')).toHaveCount(short.length);
  for (const [index, { away, hidden }] of (await drawn(1)).entries()) {
    expect(away, short[index]).toBeLessThan(1);
    expect(hidden, short[index]).toBeLessThanOrEqual(1);
  }
  // Also one that scrolls. Only that one is a stop for the keyboard.
  await expect(bodyAt(page, 2).getByRole("group", { name: "Formel" })).toHaveCount(1);
  const [long] = await drawn(2);
  expect(long?.away).toBeLessThan(1);
  expect(long?.hidden).toBeGreaterThan(100);
  await expect(bodyAt(page, 3).locator('[data-formula="drawn"]')).toHaveCount(1);
  expect((await drawn(3))[0]?.hidden).toBeLessThanOrEqual(1);
  // One that is drawn while it is hidden gets its width once it shows.
  const away = await bodyAt(page, 1).evaluate(async (body) => {
    const boxes = Array.from(body.querySelectorAll<HTMLElement>('[data-formula="drawn"] > span'));
    const twoFrames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    body.style.display = "none";
    for (const box of boxes) {
      box.style.width = "";
    }
    await twoFrames();
    body.style.display = "";
    await twoFrames();
    await twoFrames();
    return boxes.map((box) => {
      const drawnWidth = box.querySelector("math")?.getBoundingClientRect().width ?? 0;
      return Math.abs(box.getBoundingClientRect().width - drawnWidth);
    });
  });
  expect(away).toHaveLength(short.length);
  expect(Math.max(...away)).toBeLessThanOrEqual(1);
  for (const index of [1, 3]) {
    await expect(bodyAt(page, index).locator("[data-formula][tabindex]")).toHaveCount(0);
  }
});

test("the columns of a formula stand below each other, and its signs around what they belong to", async ({ page }) => {
  const main = await ownChannel(page);
  const right = "\\begin{aligned}a+b&=c\\\\d&=e+f\\end{aligned}";
  const centered = [
    "\\begin{pmatrix}a+b+c\\\\d\\end{pmatrix}",
    "\\begin{array}{c}a+b+c\\\\d\\end{array}",
    "\\begin{gathered}a+b+c\\\\d\\end{gathered}",
    "a+b+c \\\\ d",
  ];
  const brackets = "\\bigl[x\\bigr]+\\Biggl(x\\Biggr)^2";
  const brace = "\\underbrace{a+b+c+d+e+f}_{6}";
  const all = [right, ...centered, brackets, brace];
  await postMessages(page, main, [all.map((source) => `$$\n${source}\n$$`).join("\n")]);
  const formulas = bodyAt(page, 1).locator('[data-formula="drawn"]');
  await expect(formulas).toHaveCount(all.length);
  // The letters and signs in each cell of the first column.
  const cells = (index: number) =>
    formulas.nth(index).evaluate((frame) =>
      Array.from(frame.querySelectorAll("mtr > mtd:first-child"), (cell) =>
        Array.from(cell.querySelectorAll("mi, mo"), (part) => part.getBoundingClientRect())
          .filter(({ width }) => width > 0)
          .map(({ left, right: end }) => ({ left, right: end })),
      ),
    );
  for (const [index, source] of [right, ...centered].entries()) {
    const [long = [], short = []] = await cells(index);
    expect([long.length, short.length], source).toEqual([source === right ? 3 : 5, 1]);
    for (const [at, part] of long.slice(1).entries()) {
      expect(part.left, source).toBeGreaterThan((long[at]?.right ?? 0) - 1);
    }
    const [first, last, only] = [long[0]?.left ?? 0, long.at(-1)?.right ?? 0, short[0] ?? { left: 0, right: 0 }];
    const apart = source === right ? last - only.right : (first + last - only.left - only.right) / 2;
    expect(Math.abs(apart), source).toBeLessThan(1);
  }
  // The middle of a bracket is that of the line, a quarter of an em above the bottom of the letters.
  const away = await formulas.nth(centered.length + 1).evaluate((frame) => {
    const math = frame.querySelector("math") as Element;
    const inLine = document.createElementNS("http://www.w3.org/1998/Math/MathML", "mspace");
    math.firstElementChild?.prepend(inLine);
    const middle = inLine.getBoundingClientRect().bottom - Number.parseFloat(getComputedStyle(math).fontSize) / 4;
    const signs = Array.from(math.querySelectorAll("mo[minsize]"), (sign) => sign.getBoundingClientRect());
    return signs.map(({ top, bottom }) => Math.abs((top + bottom) / 2 - middle));
  });
  expect(away).toHaveLength(4);
  expect(Math.max(...away)).toBeLessThan(2);
  // Chromium paints a brace whole only in a box as wide as the brace.
  const [part, below] = await formulas
    .last()
    .evaluate((frame) =>
      Array.from(frame.querySelectorAll("munder munder > *"), (one) => one.getBoundingClientRect().width),
    );
  expect(Math.abs((part ?? 0) - (below ?? 0))).toBeLessThan(3);
});

test("the brackets around a sum reach around its limits as well", async ({ page }) => {
  const main = await ownChannel(page);
  const sums = ["\\sum_{k=1}^n a_k", "\\prod_{k=1}^n a_k", "\\sum_k a_k", "\\int_0^1 f", "\\int\\limits_0^1 f"];
  await postMessages(page, main, [sums.map((sum) => `$$\n\\left(${sum}\\right)\n$$`).join("\n")]);
  const formulas = bodyAt(page, 1).locator('[data-formula="drawn"]');
  await expect(formulas).toHaveCount(sums.length);
  for (const [index, sum] of sums.entries()) {
    const [bracket = 0, limits = 0] = await formulas
      .nth(index)
      .evaluate((frame) =>
        ["mo[fence]", "munderover, munder, msubsup"].map(
          (part) => frame.querySelector(part)?.getBoundingClientRect().height ?? 0,
        ),
      );
    expect(limits, sum).toBeGreaterThan(0);
    // Firefox counts the space of a line around the limits: a bracket as high as they are has 0.87 of that height.
    expect(bracket / limits, sum).toBeGreaterThan(0.83);
  }
});

test("the dialog of a formula says when its preview cannot be drawn", async ({ page, guard }) => {
  await page.route(/\/assets\/formula-worker[^/]*\.js$/, (route) => route.abort());
  guard.allowConsole(/formula-worker|ERR_FAILED|worker/i);
  await ownChannel(page);
  await field(page).focus();
  await formatButton(page, "format.formula").click();
  const preview = page.getByTestId("format-formula-preview");
  await expect(preview).toHaveText("Hier erscheint die Formel.");
  await page.getByTestId("format-formula-input").fill("x^2");
  await expect(preview).toHaveText("Die Vorschau lässt sich gerade nicht zeichnen.");
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`in a window of 320 px a wide table scrolls in the message, also with the keyboard (${colorScheme})`, async ({
    page,
    guard,
  }) => {
    // WebKit's note that a resized row has to wait for the next frame.
    guard.allowConsole(/^ResizeObserver loop completed with undelivered notifications\.$/);
    await page.emulateMedia({ colorScheme });
    const main = await ownChannel(page);
    const columns = Array.from({ length: 12 }, (_, index) => `Spalte${index}`);
    const table = [columns, columns.map(() => "---"), columns].map((cells) => `| ${cells.join(" | ")} |`).join("\n");
    await postMessages(page, main, [
      `# Eine Überschrift, die in einem schmalen Fenster umbricht\n\n${table}\n\n$$x_1$$ und\n$$\n${Array(12).fill(INTEGRAL).join(" + ")}\n$$`,
    ]);
    await page.setViewportSize({ width: 320, height: 640 });
    const body = bodyAt(page, 1);
    await expect(body.locator('[data-formula="drawn"]')).toHaveCount(2);
    const overflow = () =>
      page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(await overflow()).toBe(0);
    // The table and the long formula are stops for the keyboard and scroll with the arrow keys.
    for (const region of [body.getByRole("region", { name: "Tabelle" }), body.getByRole("group", { name: "Formel" })]) {
      await region.focus();
      await expect(region).toBeFocused();
      // Held for a moment, as a person does: WebKit starts to scroll only then.
      await page.keyboard.press("ArrowRight", { delay: 300 });
      await expect.poll(() => region.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
    }
    await expectAccessible(page, '[data-testid="message-body"]');

    // The toolbar's menus and its dialog stay in the window too.
    const input = field(page);
    await input.click();
    await page.getByTestId("composer-formatting").click();
    await formatButton(page, "format.table").click();
    await formatButton(page, "format.table").click();
    await expectAccessible(page, '[data-testid="format-table-menu"]');
    expect(await overflow()).toBe(0);
    await page.keyboard.press("Escape");
    await formatButton(page, "format.formula").click();
    await page.getByTestId("format-formula-input").fill(Array(8).fill(INTEGRAL).join(" + "));
    await expect(page.getByTestId("format-formula-preview")).toHaveAttribute("data-formula", "drawn");
    await expectAccessible(page, '[data-testid="format-formula-dialog"]');
    expect(await overflow()).toBe(0);
    await page.getByTestId("format-formula-apply").click();
    await expect(input.locator("th").first().getByTestId("formula")).toHaveAttribute("data-formula", "drawn");
    // The table in the field scrolls with the caret, which axe does not know.
    const problems = await accessibilityProblems(page, '[data-testid="composer-box"]');
    expect(problems.filter((problem) => !problem.startsWith("scrollable-region-focusable"))).toEqual([]);
    expect(await overflow()).toBe(0);
  });
}
