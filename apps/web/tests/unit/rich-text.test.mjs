import assert from "node:assert/strict";
import test from "node:test";
import { $insertDataTransferForRichText } from "@lexical/clipboard";
import { $getRoot, $getSelection, INSERT_PARAGRAPH_COMMAND } from "lexical";
import { MARKDOWN_LENGTH_MAX } from "../../src/constants/chat.ts";
import { COMPOSER_SETTING, composerModeOf } from "../../src/lib/composer.ts";
import { decodeMentions, encodeMentions, NO_MENTIONS, replacedMentions } from "../../src/lib/mentions.ts";
import { typedEdit } from "../../src/lib/message-edit.ts";
import { createRichController } from "../../src/lib/rich-text/controller.ts";
import { BOLD, CODE, fingerprint, ITALIC, STRIKETHROUGH } from "../../src/lib/rich-text/document.ts";
import {
  $createMentionNode,
  $formatState,
  $insertWithNames,
  $readBlocks,
  $writeBlocks,
  createComposerEditor,
  fieldOf,
  loadField,
  setKnownNames,
  toggleBlock,
  toggleFormat,
} from "../../src/lib/rich-text/editor.ts";
import { readField } from "../../src/lib/rich-text/read.ts";
import { writeField } from "../../src/lib/rich-text/write.ts";

const ANNA_ID = "0190a3f2-7c1e-7d4a-9b2f-3e5d6c7b8a91";
const BO_ID = "0190a3f2-7c1e-7d4a-9b2f-3e5d6c7b8a92";
const DESIGN_ID = "0190a3f2-7c1e-7d4a-9b2f-3e5d6c7b8a93";
const GENERAL_ID = "0190a3f2-7c1e-7d4a-9b2f-3e5d6c7b8a94";
const ANNA = { kind: "member", id: ANNA_ID, name: "Anna Smith" };
const MEMBERS = [
  { id: ANNA_ID, name: "Anna Smith" },
  { id: BO_ID, name: "Bo" },
];
const GROUPS = [{ id: DESIGN_ID, handle: "design" }];
const channelName = (id) => (id === GENERAL_ID ? "general" : null);

const M = `<@${ANNA_ID}>`;
const M2 = `<@${BO_ID}>`;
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
  ["heading stays text", "# not a heading"],
  ["rule stays text", "---"],
  ["table stays text", "| a | b |\n|---|---|\n| 1 | 2 |"],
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
