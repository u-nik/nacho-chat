import assert from "node:assert/strict";
import test from "node:test";
import { $insertDataTransferForRichText } from "@lexical/clipboard";
import { $createRangeSelection, $getRoot, $getSelection, $setSelection, INSERT_PARAGRAPH_COMMAND } from "lexical";
import { MARKDOWN_LENGTH_MAX } from "../../src/constants/chat.ts";
import { COMPOSER_SETTING, composerModeOf } from "../../src/lib/composer.ts";
import { codeReader } from "../../src/lib/markdown-syntax.ts";
import {
  decodeMentions as decodeMentionsOf,
  encodeMentions as encodeMentionsOf,
  NO_MENTIONS,
  replacedMentions,
} from "../../src/lib/mentions.ts";
import { typedEdit } from "../../src/lib/message-edit.ts";
import { createRichController as createRichControllerOf } from "../../src/lib/rich-text/controller.ts";
import { BOLD, CODE, EMPTY_LINE, fingerprint, ITALIC, STRIKETHROUGH } from "../../src/lib/rich-text/document.ts";
import {
  $createMentionNode,
  $formatState,
  $insertAtCaret,
  $insertMention,
  $insertWithNames,
  $readBlocks,
  $setLink,
  $writeBlocks,
  createComposerEditor as createComposerEditorOf,
  fieldOf,
  loadField,
  setKnownNames,
  toggleBlock,
  toggleFormat,
} from "../../src/lib/rich-text/editor.ts";
import { readField as readFieldOf } from "../../src/lib/rich-text/read.ts";
import { writeField as writeFieldOf } from "../../src/lib/rich-text/write.ts";

// The Space has formulas here; what is different without them has its own tests.
const readField = (text, ranges, emoji = []) => readFieldOf(text, ranges, emoji, true);
const writeField = (blocks, source) => writeFieldOf(blocks, source, true);
const createComposerEditor = (onError) => createComposerEditorOf(onError, true);
const createRichController = (callbacks) => createRichControllerOf(callbacks, true);
const codeIn = codeReader(true);
const encodeMentions = (text, ranges, broadcast) => encodeMentionsOf(text, ranges, broadcast, codeIn);
const decodeMentions = (body, members, channelName, codeOf = codeIn, ...known) =>
  decodeMentionsOf(body, members, channelName, codeOf, ...known);

const ANNA_ID = "0190a3f2-7c1e-7d4a-9b2f-3e5d6c7b8a91";
const BO_ID = "0190a3f2-7c1e-7d4a-9b2f-3e5d6c7b8a92";
const DESIGN_ID = "0190a3f2-7c1e-7d4a-9b2f-3e5d6c7b8a93";
const GENERAL_ID = "0190a3f2-7c1e-7d4a-9b2f-3e5d6c7b8a94";
const EVE_ID = "0190a3f2-7c1e-7d4a-9b2f-3e5d6c7b8a95";
const ANNA = { kind: "member", id: ANNA_ID, name: "Anna Smith" };
const MEMBERS = [
  { id: ANNA_ID, name: "Anna Smith" },
  { id: BO_ID, name: "Bo" },
  // A character the rich-text field stands for names with (U+FDD0), which the server does not refuse in a name.
  { id: EVE_ID, name: "Eve\uFDD0" },
];
const GROUPS = [{ id: DESIGN_ID, handle: "design" }];
const channelName = (id) => (id === GENERAL_ID ? "general" : null);

const M = `<@${ANNA_ID}>`;
const M2 = `<@${BO_ID}>`;
const M3 = `<@${EVE_ID}>`;
const G = `<@&${DESIGN_ID}>`;
const C = `<#${GENERAL_ID}>`;

// Every construct of the allowed subset (specification 3.7) as people write it, in each of its spellings, and what must
// stay text.
const CORPUS = [
  ["plain", "Lunch at noon?"],
  ["soft line break", "first line\nsecond line"],
  ["blank lines between paragraphs", "one\n\ntwo"],
  ["bold **", "this is **bold** text"],
  ["bold __", "this is __bold__ text"],
  ["italic *", "this is *italic* text"],
  ["italic _", "this is _italic_ text"],
  ["bold italic", "***both*** and **bold _nested_**"],
  ["strikethrough ~~", "~~gone~~ now"],
  ["strikethrough ~", "~gone~ now"],
  ["inline code", "run `task check` first"],
  ["inline code with backtick", "use ``a ` b`` here"],
  ["code block with language", "```ts\nconst a = 1;\n```"],
  ["code block tildes", "~~~\nplain\n~~~"],
  ["code block in text", "before\n\n```\nx = 1\n```\n\nafter"],
  ["indented code", "text\n\n    indented code"],
  ["quote", "> a quote"],
  ["quote two lines", "> line one\n> line two"],
  ["quote lazy", "> line one\nline two"],
  ["bullets -", "- one\n- two"],
  ["bullets *", "* one\n* two"],
  ["bullets +", "+ one\n+ two"],
  ["ordered .", "1. one\n2. two"],
  ["ordered )", "1) one\n2) two"],
  ["ordered start", "3. three\n4. four"],
  ["ordered all ones", "1. one\n1. two"],
  ["nested list", "- a\n  - b\n    - c"],
  ["loose list", "- a\n\n- b"],
  ["list with quote", "- item\n\n  > quoted"],
  ["link", "see [the docs](https://example.com/docs)"],
  ["link with title", '[docs](https://example.com "Title")'],
  ["autolink", "<https://example.com>"],
  ["bare url", "go to https://example.com/x?y=1 now"],
  ["mention", `hi ${M}, look`],
  ["two mentions", `${M} and ${M2}`],
  ["a name with a noncharacter", `hi ${M3}, look`],
  ["a name with a noncharacter in the text of a link", `[see ${M3}](https://x.example)`],
  ["group and broadcast", `${G} <@channel> <@here>`],
  ["channel", `moved to ${C}`],
  ["emoji", "nice 👍🏽 ❤️ 🇩🇪"],
  ["custom emoji as text", "great :party_parrot: work"],
  ["escaped asterisks", "\\*not bold\\*"],
  ["lone asterisks", "2 * 3 * 4"],
  ["snake_case", "call snake_case_name now"],
  ["hard break spaces", "line one  \nline two"],
  ["hard break backslash", "line one\\\nline two"],
  ["html stays text", "<b>not html</b>"],
  ["headings", "# one\n## two\n### three\n#### four\n###### six"],
  ["heading closed with signs", "# one #\ntext"],
  ["heading with formats and a name", `## **bold** \`code\` ${M} [x](https://x.example)`],
  ["heading beside text", "text\n# heading\ntext"],
  ["empty heading", "#\ntext"],
  ["heading in a quote", "> # heading\n> text"],
  ["heading in a list", "- # heading\n- item"],
  ["a channel is no heading", "#general"],
  ["escaped heading stays text", "\\# not a heading"],
  ["underlined heading stays text", "text\n===\n\nmore\n---"],
  ["rule stays text", "---"],
  ["table", "| a | b |\n|---|---|\n| 1 | 2 |"],
  ["table spelled out", "| a | b |\n| --- | --- |\n| 1 | 2 |"],
  ["table without outer pipes", "a | b\n- | -\n1 | 2"],
  ["table with aligned columns", "| a | b | c | d |\n| :-- | :-: | --: | --- |\n| 1 | 2 | 3 | 4 |"],
  ["table of a header alone", "| a |\n| --- |"],
  ["table with short and long rows", "| a | b |\n| --- | --- |\n| 1 |\n| 1 | 2 | 3 |"],
  ["table with a pipe in a cell", "| a \\| b | c |\n| --- | --- |\n| `x \\| y` | \\| |"],
  [
    "table with everything a line holds",
    `| **bold** ${M} | :tada: 👍🏽 | [x](https://x.example/a%7Cb) |\n| --- | --- | --- |\n| ${C} | ~~x~~ $$a_1$$ | \`code\` |`,
  ],
  ["table between text", "before\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\nafter"],
  ["table right below text", "before\n| a | b |\n| --- | --- |\n| 1 | 2 |"],
  ["table in a quote", "> | a | b |\n> | --- | --- |\n> | 1 | 2 |"],
  ["table in a list", "- | a | b |\n  | --- | --- |\n  | 1 | 2 |\n- item"],
  ["escaped table stays text", "a \\| b\n\\--- | ---"],
  ["formula", "It is $$E = mc^2$$, as known"],
  ["formula on its own lines", "before\n$$\nE = mc^2\n$$\nafter"],
  ["formula of several lines", "$$\n\\begin{aligned}\na &= b \\\\\n&= c\n\\end{aligned}\n$$"],
  ["formula with signs of Markdown", "$$a_1 * b_1 * c^* \\_ <@channel> :tada: `x`$$"],
  ["formula in bold", "**so $$x$$ it is**"],
  ["formula in a heading", "# $$x^2$$ explained"],
  ["formula in a quote", "> $$\n> x\n> $$\n> and $$y$$"],
  ["formula in a list", "- $$x$$ first\n- second\n\n  $$\n  y\n  $$"],
  ["formula left open", "$$\nx = 1"],
  ["prices", "costs $5, or $10 to $20, or US$$5"],
  ["escaped formula stays text", "\\$\\$x\\$\\$"],
  ["source of a formula", "```latex\nE = mc^2\n```"],
  ["entity", "Fish &amp; chips &copy;"],
  ["year line", "2026\\. What a year"],
  ["mixed list", `- **bold** item for ${M}\n- _second_ with [link](https://x.example)`],
  ["code with mention", "`<@channel>` is literal"],
  ["unicode", "Grüße, Ελληνικά, עברית, 日本語"],
  ["trailing emphasis space", "** not bold**"],
];

function newEditor() {
  return createComposerEditor((error) => {
    throw error;
  });
}

function edit(editor, fn) {
  editor.update(fn, { discrete: true });
}

function type(editor, text) {
  edit(editor, () => $getSelection().insertText(text));
}

for (const [name, stored] of CORPUS) {
  test(`stored text comes back unchanged through the editor: ${name}`, () => {
    const field = decodeMentions(stored, MEMBERS, channelName, undefined, GROUPS);
    const editor = newEditor();
    const source = loadField(editor, field.text, field.ranges);
    // Saved unchanged, it is the same text.
    const back = fieldOf(editor, source);
    assert.equal(back.text, field.text);
    assert.deepEqual(back.ranges, field.ranges);
    assert.equal(encodeMentions(back.text, back.ranges, true), stored);
    // The editor holds what the text says, and written anew it says the same: it looks the same whichever composer
    // wrote it.
    const blocks = editor.read($readBlocks);
    assert.equal(fingerprint(blocks), fingerprint(readField(field.text, field.ranges).blocks));
    const fresh = writeField(blocks, null);
    assert.equal(fingerprint(readField(fresh.text, fresh.ranges).blocks), fingerprint(blocks));
  });
}

test("a changed block is written anew, the others as they were spelled", () => {
  const editor = newEditor();
  const source = loadField(editor, "* one\n* two\n\nthis is __bold__", []);
  edit(editor, () => {
    $getRoot().selectEnd();
    $getSelection().insertText("!");
  });
  assert.equal(fieldOf(editor, source).text, "* one\n* two\n\nthis is **bold**!");
});

// Runs of text and a line of them, as the editor holds them.
const run = (text, format = 0) => ({ type: "text", text, format });
const lineOf = (...children) => ({ type: "line", children });

test("text glued to an address reads back as written, with the address intact", () => {
  const cases = [
    [lineOf(run("https://x.example"), run("!", BOLD)), "<https://x.example>**\\!**"],
    [lineOf(run("https://example.com/"), run("neu", BOLD)), "<https://example.com/>**neu**"],
    [lineOf(run("ok?", BOLD | ITALIC), run("a@b.de")), "***ok?***&#97;@b.de"],
    [lineOf(run("~/dir", CODE), run("www.example.org")), "`~/dir`www.example.org"],
    [lineOf(run("www.x.org"), run("!", BOLD)), "www\\.x.or&#103;**\\!**"],
    // Everyday shapes stay as typed.
    [lineOf(run("https://example.com", BOLD), run(".")), "**https://example.com**."],
    [lineOf(run("Link:", BOLD), run(" https://example.com/a_b")), "**Link:** https://example.com/a_b"],
  ];
  for (const [line, expected] of cases) {
    const { text } = writeField([line], null);
    assert.equal(text, expected);
    assert.equal(fingerprint(readField(text, []).blocks), fingerprint([line]), text);
  }
});

test("a part that reads back only with every sign escaped leaves the others as they were written", () => {
  const stored = "* one\n* two\n\nsee https://example.com/release_notes :party_parrot:\n\nthis is __bold__";
  const { blocks, source } = readField(stored, []);
  const changed = [...blocks, EMPTY_LINE, lineOf(run("https://x.example"), run("!", BOLD))];
  const { text } = writeField(changed, source);
  assert.equal(text, `${stored}\n\n<https://x.example>**\\!**`);
  assert.equal(fingerprint(readField(text, []).blocks), fingerprint(changed));
  // Within a paragraph, the other lines keep their address and the name of an emoji.
  const paragraph = [lineOf(run("see https://example.com/release_notes :party_parrot:")), changed.at(-1)];
  assert.equal(
    writeField(paragraph, null).text,
    "see https://example.com/release_notes :party_parrot:\n<https://x.example>**\\!**",
  );
});

test("a list written anew stays apart from the lists around it, which keep their spelling where they can", () => {
  const list = (ordered, ...texts) => ({
    type: "list",
    ordered,
    start: 1,
    spread: false,
    items: texts.map((text) => ({ children: [run(text)], list: null })),
  });
  const cases = [
    // A new list above one that stays.
    ["- c", (blocks) => [list(false, "x"), ...blocks], "* x\n- c"],
    ["1. c", (blocks) => [list(true, "x"), ...blocks], "1) x\n1. c"],
    ["- c", (blocks) => [list(false, "Hallo #1!"), ...blocks], "* Hallo #1!\n- c"],
    // What stood between two lists of the same sign is gone: the second one takes another sign.
    ["- a\n\ntext\n\n- c", (blocks) => [blocks[0], blocks.at(-1)], "- a\n* c"],
    // Between `1.` and `1)`, a new numbered list takes one of them, and the list after it the other.
    ["1. a\n\ntext\n\n1) c", (blocks) => [blocks[0], list(true, "b"), blocks.at(-1)], "1. a\n1) b\n1. c"],
  ];
  for (const [stored, change, expected] of cases) {
    const { blocks, source } = readField(stored, []);
    const changed = change(blocks);
    const { text } = writeField(changed, source);
    assert.equal(text, expected, stored);
    assert.equal(fingerprint(readField(text, []).blocks), fingerprint(changed), stored);
  }
});

test("an unchanged part that reads otherwise next to a new neighbour is written anew with it, the rest as it was", () => {
  const item = (text) => ({
    type: "list",
    ordered: false,
    start: 1,
    spread: false,
    items: [{ children: [run(text)], list: null }],
  });
  const cases = [
    // A code fence the text left open, and a line after it.
    [
      "see __this__:\n\n```\nnpm install",
      (blocks) => [...blocks, lineOf(run("then run it"))],
      "see __this__:\n\n```\nnpm install\n```\nthen run it",
    ],
    // Code indented after what became a list.
    [
      "__Note__\n\nsee:\n\nRun this:\n\n    npm install",
      (blocks) =>
        blocks.map((block) =>
          block.type === "line" && block.children[0]?.text === "Run this:" ? item("Run this:") : block,
        ),
      "__Note__\n\nsee:\n\n- Run this:\n\n```\nnpm install\n```",
    ],
    // What stood before the first part is gone: `3) x` after code was a paragraph, alone it is a list.
    ["    code\n3) x\n\n__kept__", (blocks) => blocks.slice(1), "3\\) x\n\n__kept__"],
    // An empty line after a code fence the text left open.
    ["Run:\n\n```sh\nnpm install", (blocks) => [...blocks, EMPTY_LINE], "Run:\n\n```sh\nnpm install\n```\n"],
    // Inside a quote written anew, parts kept as the read text spelled them meet anew too.
    [
      "Run this:\n\n    npm install\n\nand later again:\n\n    npm install",
      (blocks) => [
        { type: "quote", children: [item("Run this:"), blocks.find((block) => block.type === "code")] },
        lineOf(run("and later again:")),
      ],
      "> - Run this:\n>\n> ```\n> npm install\n> ```\n\nand later again:",
    ],
  ];
  for (const [stored, change, expected] of cases) {
    const { blocks, source } = readField(stored, []);
    const changed = change(blocks);
    const { text } = writeField(changed, source);
    assert.equal(text, expected, stored);
    assert.equal(fingerprint(readField(text, []).blocks), fingerprint(changed), stored);
  }
});

test("a line that reads otherwise however it is written leaves every other part as it was spelled", () => {
  // An address right before a name takes the name in when read back (the rendering's autolinks).
  const stored = "__Note__: see #1!\n\n* item _two_\n\n1) first";
  const { blocks, source } = readField(stored, []);
  const design = { kind: "group", id: DESIGN_ID, name: "design" };
  const line = lineOf(
    { type: "mention", pick: ANNA, format: BOLD | STRIKETHROUGH },
    run("www.x.org", STRIKETHROUGH),
    { type: "mention", pick: design, format: STRIKETHROUGH },
    run("a", BOLD | STRIKETHROUGH),
  );
  const { text } = writeField([...blocks, EMPTY_LINE, line], source);
  assert.ok(text.startsWith(`${stored}\n\n`), text);
  // In the same paragraph, the other lines are escaped only as far as each needs.
  const [first, ...rest] = blocks;
  const glued = lineOf(run("https://x.example"), run("!", BOLD));
  const paragraph = writeField([first, glued, line, ...rest], source).text;
  assert.ok(paragraph.startsWith("**Note**: see #1!\n<https://x.example>**\\!**\n~~"), paragraph);
  // A code fence left open before it is closed, so that the line does not become code.
  const open = readField("see __this__:\n\n```\nnpm install", []);
  const closed = writeField([...open.blocks, EMPTY_LINE, line], open.source).text;
  assert.ok(closed.startsWith("see __this__:\n\n```\nnpm install\n```\n\n"), closed);
  // A new part beside it that reads back only escaped further is escaped further, though it differs no less otherwise.
  const listed = readField("__Note__\n\n- one", []);
  const at = listed.blocks.findIndex((block) => block.type === "list");
  const list = listed.blocks[at];
  const items = [...list.items, { children: line.children, list: null }, { children: glued.children, list: null }];
  const added = listed.blocks.map((block, index) => (index === at ? { ...list, items } : block));
  const items3 = writeField(added, listed.source).text;
  assert.ok(items3.startsWith("__Note__\n\n- one\n- "), items3);
  assert.ok(items3.endsWith("\n- <https://x.example>**\\!**"), items3);
});

test("a character the field stands for names with is held as reading gives it, in a name, an address and a language", () => {
  const eve = { kind: "member", id: "id-eve", name: "Eve\uFDD0" };
  const blocks = [lineOf({ type: "mention", pick: eve, format: 0 }, run(" hi"))];
  const { text, ranges } = writeField(blocks, null);
  assert.equal(text, "@Eve\uFDD0 hi");
  assert.equal(fingerprint(readField(text, ranges).blocks), fingerprint(blocks));
  // In code it is text, as the editor holds it: the code is unchanged when something else changes.
  const editor = newEditor();
  const source = loadField(editor, "~~~\n@Eve\uFDD0\n~~~\n\n__kept__", [{ ...eve, at: 4 }]);
  edit(editor, () => {
    $getRoot().selectEnd();
    $getSelection().insertText("!");
  });
  assert.deepEqual(fieldOf(editor, source), {
    text: "~~~\n@Eve\uFDD0\n~~~\n\n**kept**!",
    ranges: [{ ...eve, at: 4 }],
  });
  // Formatted as code it is text too, written as the field holds it, and nothing else is escaped.
  const code = lineOf(run("Wow! "), { type: "mention", pick: eve, format: CODE }, run(" see #3 [x] & stuff"));
  assert.equal(writeField([code], null).text, "Wow! `@Eve\uFFFD` see #3 [x] & stuff");
  // So is an address given such a character in the link dialog.
  const linked = newEditor();
  const plain = loadField(linked, "Wow! see #3 & [x] stuff", []);
  edit(linked, () => {
    const node = $getRoot().getFirstChild().getFirstChild();
    const selection = $createRangeSelection();
    selection.anchor.set(node.getKey(), 9, "text");
    selection.focus.set(node.getKey(), 11, "text");
    $setSelection(selection);
    $setLink("https://x.example/a\uFDD0");
  });
  assert.equal(fieldOf(linked, plain).text, "Wow! see [#3](https://x.example/a\uFFFD) & [x] stuff");
  // And the language of a code block.
  const fenced = newEditor();
  const before = loadField(fenced, "```js\nx\n```\n\nsee #3", []);
  edit(fenced, () => $getRoot().getFirstChild().setLanguage("js\uFDD0"));
  assert.equal(fieldOf(fenced, before).text, "```js\uFFFD\nx\n```\n\nsee #3");
});

test("a name in a code fence's info string is text there, and the block stays as written when another changes", () => {
  // The text field's name suggestions and a paste with known names can place one there.
  const editor = newEditor();
  const source = loadField(editor, "```js @Anna Smith\nx\n```\n\n__kept__", [{ ...ANNA, at: 6 }]);
  edit(editor, () => {
    $getRoot().selectEnd();
    $getSelection().insertText("!");
  });
  assert.deepEqual(fieldOf(editor, source), {
    text: "```js @Anna Smith\nx\n```\n\n**kept**!",
    ranges: [{ ...ANNA, at: 6 }],
  });
});

test("a name in the text of a link keeps its own format when the link is written anew", () => {
  const editor = newEditor();
  const source = loadField(editor, "[see **@Anna Smith** now](https://x.example) kept", [{ ...ANNA, at: 7 }]);
  edit(editor, () => {
    $getRoot().selectEnd();
    $getSelection().insertText("!");
  });
  // In the text of a link a name is text: written anew, it goes out as text (section 9).
  assert.deepEqual(fieldOf(editor, source), { text: "[see **@Anna Smith** now](https://x.example) kept!", ranges: [] });
});

test("a list in a text too long for the parser is written at once: no text written reads back", () => {
  // Every line differs from what it reads back as, the list too. Comparing the blocks read back with the editor's once
  // took a table of the blocks squared: over a minute here.
  const count = Math.ceil((2 * MARKDOWN_LENGTH_MAX) / 4);
  const lines = Array.from({ length: count }, () => lineOf(run("x", ITALIC)));
  const list = { type: "list", ordered: false, start: 1, spread: false, items: [{ children: [run("y")], list: null }] };
  const started = performance.now();
  const { text } = writeField([...lines, EMPTY_LINE, list], null);
  const took = performance.now() - started;
  assert.equal(text, `${Array.from({ length: count }, () => "*x*").join("\n")}\n\n- y`);
  assert.ok(took < 10_000, `${Math.round(took)} ms`);
});

test("two lines that read otherwise however they are written, far apart, are compared at the cost of the text", () => {
  // Between them the blocks agree: a comparison of every block with every other once took seconds here. Four times the
  // blocks take about four times as long, not sixteen, whatever the speed of the machine.
  const design = { kind: "group", id: DESIGN_ID, name: "design" };
  const line = () =>
    lineOf(
      { type: "mention", pick: ANNA, format: BOLD | STRIKETHROUGH },
      run("www.x.org", STRIKETHROUGH),
      { type: "mention", pick: design, format: STRIKETHROUGH },
      run("a", BOLD | STRIKETHROUGH),
    );
  const apart = (count) => [line(), ...Array.from({ length: count }, () => EMPTY_LINE), line()];
  const fastest = (blocks) => {
    let least = Number.POSITIVE_INFINITY;
    for (let round = 0; round < 5; round += 1) {
      const started = performance.now();
      writeField(blocks, null);
      least = Math.min(least, performance.now() - started);
    }
    return least;
  };
  const count = MARKDOWN_LENGTH_MAX - 1000;
  assert.equal(writeField(apart(count), null).text.split("\n").length, count + 2);
  // A busy machine can slow one measurement down; the square slows down every one.
  const measured = [];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const all = fastest(apart(count));
    const quarter = fastest(apart(count / 4));
    measured.push(`${Math.round(all)} ms, a quarter of it ${Math.round(quarter)} ms`);
    if (all < 8 * quarter && all < 10_000) {
      return;
    }
  }
  assert.fail(measured.join("; "));
});

test("a text that fits the parser's limit as it is loaded is read back, whatever the names were numbered when written", () => {
  // Checking each line numbers the names anew, so a pass's own numbering can make the text longer than it is loaded.
  const lines = Array.from({ length: 40 }, (_, index) =>
    lineOf(
      { type: "mention", pick: { kind: "member", id: `id-${index}`, name: `m${index}` }, format: 0 },
      run(" https://x.example"),
      run("!", BOLD),
    ),
  );
  const blocks = [...lines, EMPTY_LINE, lineOf(run("a".repeat(MARKDOWN_LENGTH_MAX - 1230)))];
  const { text, ranges } = writeField(blocks, null);
  assert.ok(text.startsWith("@m0 <https://x.example>**\\!**\n"), text.slice(0, 40));
  assert.equal(fingerprint(readField(text, ranges).blocks), fingerprint(blocks));
});

test("an address in the text of a link is escaped like any other text: it links nothing there", () => {
  const link = { type: "link", url: "https://example.com/x", auto: false, children: [run("https://a.example/~x~_y_")] };
  const { text } = writeField([lineOf(link)], null);
  assert.equal(text, "[https://a.example/\\~x\\~\\_y\\_](https://example.com/x)");
  assert.equal(fingerprint(readField(text, []).blocks), fingerprint([lineOf(link)]));
});

test("a link keeps where it leads and the lines of its text", () => {
  const url = "https://example.com/?x=&copy;&a=1";
  const link = { type: "link", url, auto: false, children: [run("doku")] };
  const { text } = writeField([lineOf(link)], null);
  assert.equal(text, "[doku](https://example.com/?x=\\&copy;&a=1)");
  assert.equal(readField(text, []).blocks[0].children[0].url, url);
  // A line break in a link's text: the link goes on in the next line.
  const { blocks } = readField("[eins\n zwei](https://example.com)", []);
  assert.deepEqual(
    blocks.map((line) => line.children.map((inline) => [inline.url, inline.children[0].text])),
    [[["https://example.com", "eins"]], [["https://example.com", "zwei"]]],
  );
});

test("an address written as itself keeps its formats in the editor", () => {
  const editor = newEditor();
  const source = loadField(editor, "**<https://example.com>** und mehr", []);
  const format = editor.read(() =>
    $getRoot()
      .getAllTextNodes()
      .find((node) => node.getTextContent() === "https://example.com")
      ?.getFormat(),
  );
  assert.equal(format, BOLD);
  edit(editor, () => {
    $getRoot().selectEnd();
    $getSelection().insertText("!");
  });
  assert.equal(fieldOf(editor, source).text, "**https://example.com** und mehr!");
});

test("a name typed across formats is replaced as a whole by what is picked", () => {
  const controller = createRichController({ change() {}, view() {}, key() {}, paste: () => false });
  controller.load("**@An**na", []);
  controller.focus(true);
  assert.equal(controller.insert({ start: 0, end: 5 }, "@Anna Smith", ANNA), true);
  assert.equal(controller.typedText(), "@Anna Smith ");
  controller.dispose();
  // Before a space, no second one.
  const editor = createComposerEditor((error) => {
    throw error;
  });
  const source = loadField(editor, "**@An**na und mehr", []);
  editor.update(
    () => {
      $getRoot()
        .getAllTextNodes()
        .find((node) => node.getTextContent() === "na und mehr")
        ?.select(2, 2);
      assert.equal($insertAtCaret({ start: 0, end: 5 }, "@Anna Smith", ANNA), true);
    },
    { discrete: true },
  );
  assert.equal(fieldOf(editor, source).text, "**@Anna Smith** und mehr");
});

test("a pick with nothing typed for it yet goes in at the caret and takes nothing away", () => {
  const editor = createComposerEditor((error) => {
    throw error;
  });
  // Behind the name of a command, before its end, and at the start of a run.
  for (const [text, caret, expected] of [
    ["/pause ", 7, "/pause 1h "],
    ["/pause  weiter", 7, "/pause 1h weiter"],
    ["weiter", 0, "1h weiter"],
  ]) {
    // Read from Markdown and back, the space at the end would be gone.
    loadField(editor, "x", []);
    editor.update(
      () => {
        $getRoot().getAllTextNodes()[0]?.setTextContent(text).select(caret, caret);
        assert.equal($insertAtCaret({ start: caret, end: caret }, "1h", null), true);
      },
      { discrete: true },
    );
    assert.equal(
      editor.read(() => $getRoot().getTextContent()),
      expected,
    );
  }
});

// A deterministic generator of documents of the subset, as the editor may hold them.
function documents(seed, count) {
  let state = seed;
  const random = () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
  const pick = (items) => items[Math.floor(random() * items.length)];
  const chars = [..."aaaabbbb   **__~~``[]()<>&\\#-+1.!:/@é😀"];
  const word = () => Array.from({ length: 1 + Math.floor(random() * 6) }, () => pick(chars)).join("");
  const picks = [
    ANNA,
    { kind: "group", id: DESIGN_ID, name: "design" },
    { kind: "channel", id: GENERAL_ID, name: "general" },
  ];
  const format = () =>
    random() < 0.5 ? 0 : pick([BOLD, ITALIC, STRIKETHROUGH, CODE, BOLD | ITALIC, BOLD | STRIKETHROUGH]);
  const inline = () => {
    const roll = random();
    if (roll < 0.1) {
      return { type: "mention", pick: pick(picks), format: format() & ~CODE };
    }
    if (roll < 0.15) {
      const url = pick(["https://x.example/a", "https://x.example/a b", "https://x.example/(1)"]);
      return { type: "link", url, auto: false, children: [{ type: "text", text: word(), format: format() & ~CODE }] };
    }
    return { type: "text", text: word(), format: format() };
  };
  const inlines = () => Array.from({ length: 1 + Math.floor(random() * 4) }, inline);
  const list = (depth) => ({
    type: "list",
    ordered: random() < 0.4,
    start: pick([1, 1, 3, 0]),
    spread: random() < 0.2,
    items: Array.from({ length: 1 + Math.floor(random() * 3) }, () => ({
      children: random() < 0.1 ? [] : inlines(),
      list: depth < 2 && random() < 0.3 ? list(depth + 1) : null,
    })),
  });
  const block = (depth = 0) => {
    const roll = random();
    if (roll < 0.15) {
      return { type: "line", children: [] };
    }
    if (roll < 0.3) {
      return list(0);
    }
    if (roll < 0.38 && depth < 2) {
      return { type: "quote", children: Array.from({ length: 1 + Math.floor(random() * 3) }, () => block(depth + 1)) };
    }
    if (roll < 0.44) {
      return { type: "code", language: pick(["", "ts", "a`b"]), text: pick(["x", "```\ny", "", "a\n\nb", "~~~"]) };
    }
    return { type: "line", children: inlines() };
  };
  return Array.from({ length: count }, () => Array.from({ length: 1 + Math.floor(random() * 4) }, () => block()));
}

test("whatever the editor holds is written as Markdown that reads back as the same", () => {
  const editor = newEditor();
  for (const blocks of documents(7, 400)) {
    edit(editor, () => $writeBlocks(blocks));
    const held = editor.read($readBlocks);
    const written = writeField(held, null);
    assert.equal(
      fingerprint(readField(written.text, written.ranges).blocks),
      fingerprint(held),
      JSON.stringify(written.text),
    );
  }
});

test("a list with a bold word and a mention, made without a Markdown character, is stored as Markdown", () => {
  const editor = newEditor();
  const source = loadField(editor, "", []);
  edit(editor, () => $getRoot().selectEnd());
  toggleBlock(editor, "bullet", editor.read($formatState));
  toggleFormat(editor, "bold");
  type(editor, "Wichtig");
  toggleFormat(editor, "bold");
  type(editor, " für ");
  edit(editor, () => $getSelection().insertNodes([$createMentionNode(ANNA)]));
  editor.dispatchCommand(INSERT_PARAGRAPH_COMMAND, undefined);
  type(editor, "Zweiter Punkt");
  const field = fieldOf(editor, source);
  assert.deepEqual(field, {
    text: "- **Wichtig** für @Anna Smith\n- Zweiter Punkt",
    ranges: [{ ...ANNA, at: 18 }],
  });
  assert.equal(encodeMentions(field.text, field.ranges, false), `- **Wichtig** für ${M}\n- Zweiter Punkt`);
});

test("a known name that comes back in one piece is the person again, outside code and as one character not", () => {
  const editor = newEditor();
  const source = loadField(editor, "", []);
  const insert = (text) => {
    let done = false;
    edit(editor, () => {
      done = $insertWithNames(text, $getSelection());
    });
    return done;
  };
  edit(editor, () => $getRoot().selectEnd());
  // Nobody known yet: the editor inserts it as it would.
  assert.equal(insert("Frag @Anna Smith"), false);

  setKnownNames(editor, [ANNA]);
  assert.equal(insert("@"), false);
  assert.equal(insert("Frag @Anna Smith\nund Bo"), true);
  assert.deepEqual(fieldOf(editor, source), {
    text: "Frag @Anna Smith\nund Bo",
    ranges: [{ ...ANNA, at: 5 }],
  });

  // In code a name is text.
  toggleFormat(editor, "code");
  assert.equal(insert(" @Anna Smith"), false);
});

test("a text too long for the parser is written back as typed, without escapes", () => {
  const long = "**a** ".repeat(Math.ceil(MARKDOWN_LENGTH_MAX / 6) + 10).trimEnd();
  const editor = newEditor();
  const source = loadField(editor, long, []);
  assert.equal(fieldOf(editor, source).text, long);
  edit(editor, () => {
    $getRoot().selectEnd();
    $getSelection().insertText("!");
  });
  assert.equal(fieldOf(editor, source).text, `${long}!`);
});

test("the rich-text field reports whom its names mean; they come first among the known", () => {
  const bo = { kind: "member", id: BO_ID, name: "Bo" };
  const before = { ranges: [{ ...bo, at: 0 }], known: [bo] };
  assert.deepEqual(replacedMentions(before, [{ ...ANNA, at: 4 }]), {
    ranges: [{ ...ANNA, at: 4 }],
    known: [ANNA, bo],
  });
  assert.equal(replacedMentions(NO_MENTIONS, []), NO_MENTIONS);
  // Of two namesakes, the one whose name was removed comes first, not the one whose name stays.
  const other = { kind: "member", id: BO_ID, name: "Anna Smith" };
  const both = {
    ranges: [
      { ...ANNA, at: 0 },
      { ...other, at: 12 },
    ],
    known: [other, ANNA],
  };
  assert.deepEqual(replacedMentions(both, [{ ...other, at: 1 }]).known, [ANNA, other]);

  const started = { messageId: "m", text: "Bo", mentions: before, emoji: [] };
  const typed = typedEdit(started, "m", "Hi @Anna Smith", null, [{ ...ANNA, at: 3 }]);
  assert.deepEqual(typed?.mentions.ranges, [{ ...ANNA, at: 3 }]);
  assert.deepEqual(typedEdit(started, "m", "", null, [])?.mentions, NO_MENTIONS);
});

test("rich text is the composer of every account that has not chosen the text field", () => {
  assert.equal(COMPOSER_SETTING, "composer");
  assert.equal(composerModeOf(undefined), "rich");
  assert.equal(composerModeOf(null), "rich");
  assert.equal(composerModeOf("rich"), "rich");
  assert.equal(composerModeOf("markdown"), "markdown");
  assert.equal(composerModeOf({ mode: "markdown" }), "rich");
});

// Pastes plain text at the end of what the field holds, as the clipboard hands it over; `typed` is typed there before.
function pastePlain(start, text, known = [], typed = "") {
  const editor = newEditor();
  const source = loadField(editor, start, []);
  setKnownNames(editor, known);
  edit(editor, () => {
    $getRoot().selectEnd();
    if (typed !== "") {
      $getSelection().insertText(typed);
    }
    const data = { types: ["text/plain"], getData: (type) => (type === "text/plain" ? text : "") };
    $insertDataTransferForRichText(data, $getSelection(), editor);
  });
  return fieldOf(editor, source);
}

test("pasted plain text is Markdown, as the text field would send it, with the names the field knows", () => {
  assert.equal(pastePlain("Hallo", " **Welt** und _mehr_").text, "Hallo **Welt** und *mehr*");
  assert.equal(pastePlain("", "- eins\n- zwei").text, "- eins\n- zwei");
  assert.equal(pastePlain("Text:", " 2 * 3 * 4 snake_case").text, "Text: 2 * 3 * 4 snake_case");
  assert.deepEqual(pastePlain("", "Frag @Anna Smith bitte", [ANNA]), {
    text: "Frag @Anna Smith bitte",
    ranges: [{ ...ANNA, at: 5 }],
  });
  // In code it is text as it is.
  assert.equal(pastePlain("```\nx\n```", " **y**").text, "```\nx **y**\n```");
});

test("plain text pasted in the middle of a line goes on with that line, as in the text field", () => {
  // What is typed before the caret, then pasted.
  const mid = (typed, text) => pastePlain("", text, [], typed).text;
  // Its first line starts no block there.
  assert.equal(mid("Wir treffen uns am ", "2. Mai"), "Wir treffen uns am 2. Mai");
  assert.equal(mid("Preis: ", "+ 5"), "Preis: + 5");
  assert.equal(mid("Siehe ", "> Zitat"), "Siehe > Zitat");
  assert.equal(mid("Die Zahl ", "1)"), "Die Zahl 1)");
  assert.equal(mid("Strich ", "-"), "Strich -");
  assert.equal(mid("am", " 2. Mai"), "am 2. Mai");
  // Emphasis reads as next to what stands before the caret.
  assert.equal(mid("ganz ", "_neu_"), "ganz *neu*");
  assert.equal(mid("snake", "_case_"), "snake_case\\_");
  // The lines after the first start blocks as typed.
  assert.equal(mid("Liste: ", "eins\n\n- zwei"), "Liste: eins\n\n- zwei");
  // At the start of a line, the first line may start a block.
  assert.equal(mid("", "2. Mai"), "2. Mai");
});

test("plain text pasted into bold text or a link stays in it, as typed there", () => {
  // Pastes after `before` in the first text that holds it.
  const pasteInto = (start, before, text) => {
    const editor = newEditor();
    const source = loadField(editor, start, []);
    edit(editor, () => {
      const node = $getRoot()
        .getAllTextNodes()
        .find((candidate) => candidate.getTextContent().includes(before));
      const at = node.getTextContent().indexOf(before) + before.length;
      // As the browser's selection gives it: with the format of the text at the caret.
      node.select(at, at).format = node.getFormat();
      const data = { types: ["text/plain"], getData: (type) => (type === "text/plain" ? text : "") };
      $insertDataTransferForRichText(data, $getSelection(), editor);
    });
    return fieldOf(editor, source).text;
  };
  assert.equal(pasteInto("**fett text**", "fett", "neue"), "**fettneue text**");
  assert.equal(pasteInto("**fett text**", "fett", " _neue_"), "**fett *neue* text**");
  assert.equal(pasteInto("**fett text**", "fett ", "`x`"), "**fett** `x`**text**");
  assert.equal(pasteInto("**fett text**", "fett", "a\nb"), "**fetta**\n**b text**");
  assert.equal(
    pasteInto("see [the docs](https://example.com) x", "the", " neue"),
    "see [the neue docs](https://example.com) x",
  );
});

// What the field holds after a name from a profile card went in where `place` puts the caret.
function withMention(text, place) {
  const editor = newEditor();
  const source = loadField(editor, text, []);
  edit(editor, () => {
    place();
    $insertMention(ANNA);
  });
  const field = fieldOf(editor, source);
  // The caret stands behind the name and its space: whoever goes on typing does so there.
  type(editor, "|");
  return { ...field, typed: fieldOf(editor, source).text };
}

test("a name from a profile card goes in at the caret, apart from the word before it", () => {
  const end = () => $getRoot().selectEnd();
  const nodeOf = (text) =>
    $getRoot()
      .getAllTextNodes()
      .find((node) => node.getTextContent() === text);
  const range = (at) => [{ ...ANNA, at }];
  const empty = withMention("", end);
  assert.equal(empty.typed, "@Anna Smith |");
  assert.deepEqual(empty.ranges, range(0));
  // A message just went out: the caret is between the blocks of the emptied field.
  assert.equal(withMention("", () => $getRoot().select(0, 0)).typed, "@Anna Smith |");
  const behind = withMention("Hallo", end);
  assert.equal(behind.typed, "Hallo @Anna Smith |");
  assert.deepEqual(behind.ranges, range(6));
  // In the middle of a text, with the space that is there already.
  const between = withMention("Hallo du", () => nodeOf("Hallo du").select(5, 5));
  assert.equal(between.typed, "Hallo @Anna Smith |du");
  assert.deepEqual(between.ranges, range(6));
  // In place of what is selected.
  const instead = withMention("Hallo du da", () => nodeOf("Hallo du da").select(6, 8));
  assert.equal(instead.typed, "Hallo @Anna Smith |da");
});

test("in code a name from a profile card is text, and behind a link it is no part of it", () => {
  const code = withMention("```\ncode\n```", () => $getRoot().selectEnd());
  assert.deepEqual(code.ranges, []);
  assert.match(code.typed, /code@Anna Smith/);
  const link = withMention("[docs](https://example.com)", () => $getRoot().getAllTextNodes()[0].selectEnd());
  assert.equal(link.typed, "[docs](https://example.com) @Anna Smith |");
  assert.equal(link.ranges.length, 1);
});

test("the controller puts a name at the end of a field that nobody has been in", () => {
  let last = null;
  const controller = createRichController({
    change(field) {
      last = field;
    },
    view() {},
    key() {},
    paste: () => false,
  });
  controller.load("Hallo", []);
  controller.insertMention(ANNA);
  assert.equal(last.text, "Hallo @Anna Smith");
  assert.deepEqual(last.ranges, [{ ...ANNA, at: 6 }]);
  controller.dispose();
});

test("a command's arguments go out as the field shows them, without the escapes of Markdown", () => {
  const controller = createRichController({ change() {}, view() {}, key() {}, paste: () => false });
  controller.load("/topic \\_draft it\\`s 2\\*3", []);
  assert.equal(controller.typedText(), "/topic _draft it`s 2*3");
  controller.dispose();
});

test("the name of an emoji of the Space stays as written, so that sending turns it into the emoji", () => {
  for (const name of [":_cat:", ":blob_:", ":a__b:", ":party_parrot:"]) {
    const line = { type: "line", children: [{ type: "text", text: `${name} nice`, format: 0 }] };
    assert.equal(writeField([line], null).text, `${name} nice`);
    const editor = newEditor();
    const source = loadField(editor, `${name} nice`, []);
    edit(editor, () => {
      $getRoot().selectEnd();
      $getSelection().insertText("!");
    });
    assert.equal(fieldOf(editor, source).text, `${name} nice!`);
  }
});

test("a mark of the byte order at the start does not shift what stays as it was spelled", () => {
  const editor = newEditor();
  const source = loadField(editor, "\uFEFF__bold__ and *it*\n\nsecond", []);
  edit(editor, () => {
    $getRoot().selectEnd();
    $getSelection().insertText(" more");
  });
  assert.equal(fieldOf(editor, source).text, "__bold__ and *it*\n\nsecond more");
});
