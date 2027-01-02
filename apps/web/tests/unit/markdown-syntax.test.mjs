import assert from "node:assert/strict";
import test from "node:test";
import {
  MARKDOWN_DEPTH_MAX,
  MARKDOWN_LENGTH_MAX,
  MARKDOWN_READINGS_MAX,
  MARKDOWN_SYNC_LENGTH,
} from "../../src/constants/chat.ts";
import {
  codeRanges as codeRangesOf,
  codeReader,
  knownCodeRanges as knownCodeRangesOf,
  knownCodeReader,
  knownReading as knownReadingOf,
  PLAIN,
  parseReading as parseReadingOf,
  readMarkdown as readMarkdownOf,
  rememberReading as rememberReadingOf,
  restrictSyntax,
  syntaxPlugins,
} from "../../src/lib/markdown-syntax.ts";

// The Space has formulas here; what is different without them has its own tests.
const codeRanges = (text) => codeRangesOf(text, true);
const knownCodeRanges = (text) => knownCodeRangesOf(text, true);
const knownReading = (text) => knownReadingOf(text, true);
const parseReading = (text) => parseReadingOf(text, true);
const readMarkdown = (text) => readMarkdownOf(text, true);
const rememberReading = (text, reading) => rememberReadingOf(text, true, reading);

// The code in a text, as `codeRanges` finds it.
function code(text) {
  return codeRanges(text).map(([start, end]) => text.slice(start, end));
}

test("the parser gets the disabled syntax added to its extensions", () => {
  const gfm = { gfm: true };
  const settings = { micromarkExtensions: [gfm] };
  restrictSyntax.call({ data: () => settings });
  assert.equal(settings.micromarkExtensions.length, 2);
  assert.equal(settings.micromarkExtensions[0], gfm);
  const disabled = settings.micromarkExtensions[1].disable.null;
  for (const construct of ["htmlFlow", "htmlText", "headingAtx", "setextUnderline", "labelStartImage", "table"]) {
    assert.equal(disabled.includes(construct), true, construct);
  }

  const empty = {};
  restrictSyntax.call({ data: () => empty });
  assert.equal(empty.micromarkExtensions.length, 1);

  // Whatever reads a message reads it with this syntax: the rendering and `readMarkdown`.
  assert.equal(syntaxPlugins(true).includes(restrictSyntax), true);
  assert.equal(syntaxPlugins(false).includes(restrictSyntax), true);
  // The same list each time: the rendering reads a text anew for another one.
  assert.equal(syntaxPlugins(false), syntaxPlugins(false));
});

test("code is between fences and between backticks, each with its characters", () => {
  assert.deepEqual(codeRanges("a `b` c\n```\nd\n```"), [
    [2, 5],
    [8, 17],
  ]);
  assert.deepEqual(code("``a ` b`` und `c`"), ["``a ` b``", "`c`"]);
  assert.deepEqual(code("~~~js\nx\n~~~\ndanach"), ["~~~js\nx\n~~~"]);
  // A fence that nobody closes reaches to the end of the text.
  assert.deepEqual(code("davor\n```\nx\ny"), ["```\nx\ny"]);
  // No code: a backtick without a counterpart, an escaped one, three in the middle of the line.
  assert.deepEqual(code("`offen"), []);
  assert.deepEqual(code("\\`a\\`"), []);
  assert.deepEqual(code("text ``` x"), []);
  assert.deepEqual(codeRanges(""), []);
  assert.deepEqual(codeRanges("Hallo @Ada, kein Code"), []);
});

test("in quotes and list items, what the rendering shows there as code applies", () => {
  // The fence is on the line of the quote; the quote markers in the lines below are inside the range.
  assert.deepEqual(code("> ```\n> x\n> ```\ndanach"), ["```\n> x\n> ```"]);
  // An open fence ends with its quote or list item.
  assert.deepEqual(code("> ```\n> x\ndanach `y`"), ["```\n> x", "`y`"]);
  assert.deepEqual(code("- ```\n  x\n\n  y\ndanach"), ["```\n  x\n\n  y"]);
  // Even if it is on its own line below the list item: the next item is text again.
  assert.deepEqual(code("- erstens\n  ```\n  x\n- zweitens"), ["```\n  x\n"]);
  // In a list item, a fence indented by four columns is a fence if the item's content is indented that far.
  assert.deepEqual(code("1. Bauen:\n\n    ```sh\n    make @Ada\n\n    fertig\n    ```\ndanach"), [
    "```sh\n    make @Ada\n\n    fertig\n    ```",
  ]);
  // A quote in a list item: the blank line ends the quote and the fence with it.
  assert.deepEqual(code("- > ```\n  > x\n\n  > danach"), ["```\n  > x"]);
  // Indented with a tab.
  assert.deepEqual(code("-\t```\n\tx\n\t```\ndanach"), ["```\n\tx\n\t```"]);
});

test("what only its indentation makes code is code, and under a list item only when indented further", () => {
  assert.deepEqual(code("    x = 1\n\ndanach"), ["    x = 1"]);
  assert.deepEqual(code("\tx = 1\n\ndanach"), ["\tx = 1"]);
  // After a paragraph, an indented line continues it.
  assert.deepEqual(code("Absatz\n    weiter"), []);
  // Under a list item, the same indentation is its content; code starts four columns further.
  assert.deepEqual(code("- a\n\n    b"), []);
  assert.deepEqual(code("- a\n\n      b"), ["    b"]);
});

// Nested emphasis: every two asterisks are one level.
function stars(count) {
  return `${"*".repeat(count)}x${"*".repeat(count)}`;
}

test("a text whose tree is deeper than allowed cannot be rendered as Markdown", () => {
  const max = MARKDOWN_DEPTH_MAX;
  // What someone types is far below that.
  assert.equal(readMarkdown("- a\n  - b\n    - **c** _d_ `e`\n\n> zitat\n> > tiefer").markdown, true);
  assert.equal(readMarkdown(`${"- ".repeat(40)}eine Trennlinie aus Strichen`).markdown, true);
  // Quotes: one level per marker, below that paragraph and text.
  assert.equal(readMarkdown(`${"> ".repeat(max - 2)}x`).markdown, true);
  assert.equal(readMarkdown(`${"> ".repeat(max - 1)}x`).markdown, false);
  // Lists: two levels per marker, the list and its item.
  assert.equal(readMarkdown(`${"- ".repeat(max / 2 - 1)}x`).markdown, true);
  assert.equal(readMarkdown(`${"- ".repeat(max / 2)}x`).markdown, false);
  // Emphasis counts the same: it nests within the line, without a single quote.
  assert.equal(readMarkdown(stars(2 * (max - 2))).markdown, true);
  assert.equal(readMarkdown(stars(2 * (max - 1))).markdown, false);
  assert.equal(readMarkdown(`${"*a ".repeat(max)}x${" a*".repeat(max)}`).markdown, false);
  assert.equal(readMarkdown(`${"~~a ".repeat(max)}x${" a~~".repeat(max)}`).markdown, false);
});

test("in a text that cannot be rendered, nothing is code", () => {
  const deep = "- ".repeat(MARKDOWN_DEPTH_MAX);
  assert.deepEqual(readMarkdown(`${deep}\`a\``), { markdown: false, code: [] });
  assert.deepEqual(codeRanges(`${deep}\`a\`\n\n\`\`\`\nb\n\`\`\``), []);
});

test("what made the rendering fail can be read without failing", () => {
  // Each of these texts is as long as a message may be, and without the limit would break the history for everyone
  // who opens the conversation: the parser or the rendering behind it runs into the call stack limit.
  let stairs = "";
  for (let step = 0; stairs.length < 9_500; step += 1) {
    stairs += `${"\t".repeat(8 * step)}${"- ".repeat(16)}x\n`;
  }
  for (const text of [
    `${"- ".repeat(4_990)}x`,
    `${"> ".repeat(4_990)}x`,
    `${"> - ".repeat(2_495)}x`,
    stars(4_999),
    `${"*a ".repeat(1_600)}x${" a*".repeat(1_600)}`,
    stairs,
  ]) {
    assert.equal(readMarkdown(text).markdown, false, text.slice(0, 12));
  }
});

test("a text far longer than a message may be is not read", () => {
  const code = "`a` ";
  const fits = code + "x".repeat(MARKDOWN_LENGTH_MAX - code.length);
  assert.deepEqual(readMarkdown(fits), { markdown: true, code: [[0, 3]] });
  assert.deepEqual(readMarkdown(`${fits}x`), { markdown: false, code: [] });
  assert.deepEqual(codeRanges(`${fits}x`), []);
});

test("a character at the start that the parser skips does not shift the ranges", () => {
  const text = "﻿`a` b";
  assert.deepEqual(code(text), ["`a`"]);
  assert.deepEqual(codeRanges(text), [[1, 4]]);
});

test("what was read stays cached, but no more than a fixed number of texts", () => {
  const first = readMarkdown("`gemerkt`");
  assert.equal(readMarkdown("`gemerkt`"), first);
  for (let index = 0; index < MARKDOWN_READINGS_MAX; index += 1) {
    readMarkdown(`\`anderes ${index}\``);
  }
  const again = readMarkdown("`gemerkt`");
  assert.notEqual(again, first);
  assert.deepEqual(again, first);
});

test("parseReading reads without memory, like the worker; the page remembers what it reads only with rememberReading", () => {
  const text = "`nur im Worker` gelesen";
  const reading = parseReading(text);
  assert.deepEqual(reading, { markdown: true, code: [[0, 15]] });
  assert.equal(knownReading(text), undefined);
  rememberReading(text, reading);
  assert.equal(knownReading(text), reading);
  assert.equal(readMarkdown(text), reading);
  // What is too long is settled without reading.
  assert.equal(knownReading("a".repeat(MARKDOWN_LENGTH_MAX + 1)), PLAIN);
});

test("known without waiting: code in short texts and in long ones already read; of an unread long one, that at the beginning", () => {
  assert.deepEqual(knownCodeRanges("kurz `code`"), [[5, 11]]);
  const long = `${"x".repeat(MARKDOWN_SYNC_LENGTH)} \`code\` <@id>`;
  assert.deepEqual(knownCodeRanges(long), []);
  rememberReading(long, parseReading(long));
  assert.equal(knownCodeRanges(long).length, 1);
  assert.deepEqual(knownCodeRanges(`${"x".repeat(MARKDOWN_SYNC_LENGTH)} ohne`), []);
  assert.deepEqual(knownCodeRanges(`\`code\` ${"y ".repeat(MARKDOWN_SYNC_LENGTH)} \`code\``), [[0, 6]]);
});

test("where the Space has no formulas, two dollar signs are text, and each way of reading is remembered for itself", () => {
  const text = "$$`a`$$ and `b`\n$$\n`c`\n$$";
  const without = [
    [2, 5],
    [12, 15],
    [19, 22],
  ];
  const withThem = [
    [0, 7],
    [12, 15],
    [16, 25],
  ];
  for (const _ of ["read", "remembered"]) {
    assert.deepEqual(codeRangesOf(text, false), without);
    assert.deepEqual(codeRangesOf(text, true), withThem);
  }
  assert.deepEqual(codeReader(false)(text), without);
  assert.deepEqual(knownCodeReader(false)(text), without);
  assert.deepEqual(codeReader(true)(text), withThem);
  assert.deepEqual(knownCodeReader(true)(text), withThem);
  assert.equal(codeReader(false), codeReader(false));
  const long = `${"x ".repeat(MARKDOWN_SYNC_LENGTH)} $$\`a\`$$`;
  rememberReadingOf(long, true, parseReadingOf(long, true));
  assert.equal(knownReadingOf(long, false), undefined);
  assert.deepEqual(knownCodeRangesOf(long, false), []);
});
