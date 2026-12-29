import assert from "node:assert/strict";
import test from "node:test";
import { $insertDataTransferForRichText } from "@lexical/clipboard";
import { $getRoot, $getSelection, $isElementNode } from "lexical";
import { encodeCustomEmoji, needsSpaceBefore } from "../../src/lib/custom-emoji.ts";
import { emojiPlaces, encodeMentions, goesOutAsTyped } from "../../src/lib/mentions.ts";
import { createRichController } from "../../src/lib/rich-text/controller.ts";
import { BOLD } from "../../src/lib/rich-text/document.ts";
import {
  $insertAtCaret,
  $insertText,
  $isEmojiNode,
  $writeBlocks,
  createComposerEditor,
  fieldOf,
  loadField,
  setSending,
  toggleBlock,
  toggleFormat,
} from "../../src/lib/rich-text/editor.ts";
import { readField } from "../../src/lib/rich-text/read.ts";
import { NO_FORMATS } from "../../src/lib/rich-text/view.ts";
import { writeField } from "../../src/lib/rich-text/write.ts";

const idOf = (digit) => `${String(digit).repeat(8)}-1111-4111-8111-111111111111`;
const TACO = { id: idOf(1), name: "taco" };
const PARTY = { id: idOf(2), name: "party_parrot" };
const EDGED = { id: idOf(3), name: "_x_" };
const EMOJI = [TACO, PARTY, EDGED];
const ANNA = { kind: "member", id: idOf(9), name: "Anna Smith" };

// An editor that knows these emoji, with a text in it. An empty field has loaded nothing, as the composer's.
function newField(text = "", { emoji = EMOJI, broadcast = false, ranges = [] } = {}) {
  const editor = createComposerEditor((error) => {
    throw error;
  });
  setSending(editor, { emoji, broadcast }, { text: "", ranges: [] });
  let source = text === "" ? null : loadField(editor, text, ranges);
  const field = {
    editor,
    edit: (fn) => editor.update(fn, { discrete: true }),
    text: () => fieldOf(editor, source).text,
    // What goes out.
    body: (known = emoji) => {
      const now = fieldOf(editor, source);
      return encodeCustomEmoji(encodeMentions(now.text, now.ranges, broadcast), known);
    },
    // What shows: a picture as its name in brackets.
    shown: () =>
      editor.read(() => {
        const read = (node) =>
          $isEmojiNode(node)
            ? `[${node.name()}]`
            : $isElementNode(node)
              ? node.getChildren().map(read).join("")
              : node.getTextContent();
        return $getRoot().getChildren().map(read).join("\n");
      }),
    // By hand, one character after the other, at the end unless the caret is somewhere.
    type: (typed) => {
      for (const char of typed) {
        field.edit(() => ($getSelection() ?? $getRoot().selectEnd()).insertText(char));
      }
    },
    paste: (pasted) =>
      field.edit(() => {
        const data = { types: ["text/plain"], getData: (type) => (type === "text/plain" ? pasted : "") };
        $insertDataTransferForRichText(data, $getSelection() ?? $getRoot().selectEnd(), editor);
      }),
    // The Space's emoji are others now.
    learn: (next) => {
      source = setSending(editor, { emoji: next, broadcast }, fieldOf(editor, source));
    },
  };
  return field;
}

// A text, and what the field shows for it.
const TEXTS = [
  ["hi :taco: there", "hi [taco] there"],
  [":taco::party_parrot:", "[taco][party_parrot]"],
  ["(:taco:), :taco:!", "([taco]), [taco]!"],
  ["**:taco:** and *hm :taco:*", "[taco] and hm [taco]"],
  ["~~:_x_:~~", "[_x_]"],
  ["a :_x_: b _c_", "a [_x_] b c"],
  // Behind a letter, a digit or a slash, and in an address.
  ["a:taco: 10:taco:30 /:taco:", "a:taco: 10:taco:30 /:taco:"],
  ["https://x.example/:taco: www.x.example/a,:taco:", "https://x.example/:taco: www.x.example/a,:taco:"],
  // Behind a sign too, as a message links it, and as the field spells an address next to a format.
  ['"www.x.example":taco: a,www.x.example!:taco:', '"www.x.example":taco: a,www.x.example!:taco:'],
  ['*www\\.x.example*:taco: www\\.x.example":taco:', 'www.x.example:taco: www.x.example":taco:'],
  // No emoji has the name.
  [":nope: :taco :taco_:", ":nope: :taco :taco_:"],
  // In code.
  ["`:taco:` :taco:", ":taco: [taco]"],
  ["```\n:taco:\n```\n:taco:", ":taco:\n[taco]"],
  ["- :taco:\n  - `:taco:` :taco:\n\n> :taco:", "[taco]:taco: [taco]\n[taco]"],
  // The text of a link goes out with its emoji.
  ["[:taco: docs](https://x.example) x", "[taco] docs x"],
  // The first name that counts takes the colon between two.
  ["x:taco:taco:", "x:taco:taco:"],
  ["\\*:taco:\\*", "*[taco]*"],
];

// The emoji sending makes of a text, by name.
const sent = (body) => [...body.matchAll(/<:([0-9a-f-]+)>/gu)].map(([, id]) => EMOJI.find((e) => e.id === id)?.name);
const pictures = (shown) => [...shown.matchAll(/\[([a-z_]+)\]/gu)].map(([, name]) => name);

for (const [text, shown] of TEXTS) {
  test(`the field shows a picture exactly where sending writes an emoji: ${JSON.stringify(text)}`, () => {
    const loaded = newField(text);
    assert.equal(loaded.shown(), shown);
    assert.equal(loaded.text(), text);
    assert.deepEqual(pictures(shown), sent(encodeCustomEmoji(text, EMOJI)));
    // The same before the list of the Space's emoji is there, and once it is.
    const late = newField(text, { emoji: [] });
    assert.deepEqual(pictures(late.shown()), []);
    late.learn(EMOJI);
    assert.equal(late.shown(), shown);
    assert.equal(late.text(), text);
    // Pasted into the empty field.
    const pasted = newField();
    pasted.paste(text);
    assert.equal(pasted.shown(), shown);
    assert.deepEqual(sent(pasted.body()), pictures(shown));
  });
}

test("a name typed by hand becomes the picture with its closing colon", () => {
  const field = newField();
  field.type("so :taco");
  assert.equal(field.shown(), "so :taco");
  field.type(":");
  assert.equal(field.shown(), "so [taco]");
  field.type("! a:taco: :_x_: **:taco:** `:taco:` and :party_parrot:");
  assert.equal(field.shown(), "so [taco]! a:taco: [_x_] [taco] :taco: and [party_parrot]");
  assert.equal(field.text(), "so :taco:! a:taco: :_x_: **:taco:** `:taco:` and :party_parrot:");
  assert.deepEqual(sent(field.body()), ["taco", "_x_", "taco", "party_parrot"]);
  // Of a name no emoji has, the signs still become a format.
  const other = newField();
  other.type(":_y_:");
  assert.equal(other.text(), ":*y*:");
});

test("a name typed behind an address stays text, also in a format and when the text is read again", () => {
  for (const typed of [
    '"www.x.example":taco:',
    "_www.x.example_:taco: x",
    "**www.x.example**:taco:",
    "(www.x.example):taco:!",
  ]) {
    const field = newField();
    field.type(typed);
    assert.doesNotMatch(field.shown(), /\[taco\]/u, typed);
    assert.deepEqual(sent(field.body()), [], typed);
    assert.equal(newField(field.text()).shown(), field.shown(), typed);
  }
});

test("a letter typed before a name makes it text, and taken away again its picture", () => {
  const field = newField(":taco: x");
  field.edit(() => $getRoot().selectStart());
  field.type("a");
  assert.equal(field.shown(), "a:taco: x");
  assert.equal(field.text(), "a:taco: x");
  field.edit(() => $getRoot().getAllTextNodes()[0].setTextContent(":taco: x"));
  assert.equal(field.shown(), "[taco] x");
});

test("the caret in front of a name stays there when the name becomes its picture", () => {
  const field = newField(":taco: :party_parrot:");
  const atStart = () => $getRoot().selectStart();
  field.edit(atStart);
  field.type("k");
  assert.equal(field.shown(), "k:taco: [party_parrot]");
  field.edit(() => $getRoot().getAllTextNodes()[0].select(0, 1).removeText());
  assert.equal(field.shown(), "[taco] [party_parrot]");
  field.type("H");
  assert.equal(field.text(), "H:taco: :party_parrot:");
  // The same when the Space's emoji come late.
  const late = newField(":taco: hi", { emoji: [] });
  late.edit(atStart);
  late.learn(EMOJI);
  assert.equal(late.shown(), "[taco] hi");
  late.type("H");
  assert.equal(late.text(), "H:taco: hi");
});

test("a name spelled with escapes goes out as the emoji once the field shows its picture", () => {
  const field = newField(":\\_x\\_: a", { emoji: [] });
  assert.equal(field.shown(), ":_x_: a");
  assert.equal(field.text(), ":\\_x\\_: a");
  field.learn(EMOJI);
  assert.equal(field.shown(), "[_x_] a");
  assert.equal(field.text(), ":_x_: a");
  assert.deepEqual(sent(field.body(EMOJI)), ["_x_"]);
});

test("behind an address and a no-break space the emoji and the mention are there when the text is read again", () => {
  const text = '"www.x.example"\u00a0:taco:';
  const field = newField(text);
  assert.equal(field.shown(), '"www.x.example"\u00a0[taco]');
  assert.deepEqual(sent(field.body()), ["taco"]);
  const before = '"www.x.example"\u00a0';
  const other = newField(`${before}@Anna Smith`, { ranges: [{ ...ANNA, at: before.length }] });
  assert.equal(other.shown(), `${before}@Anna Smith`);
  assert.equal(other.body(), `${before}<@${ANNA.id}>`);
});

test("an emoji whose name reads as emphasis goes out as the emoji from a block written anew", () => {
  const line = { type: "line", children: [{ type: "emoji", name: "_x_", format: BOLD }] };
  const written = writeField([line], null);
  assert.equal(written.text, "**:_x_:**");
  assert.deepEqual(written.emoji, [{ at: 2, name: "_x_" }]);
  assert.deepEqual(readField(written.text, [], written.emoji).blocks, [line]);
  const field = newField();
  field.edit(() => $writeBlocks([line, { type: "quote", children: [line] }]));
  assert.equal(field.shown(), "[_x_]\n[_x_]");
  assert.equal(field.text(), "**:_x_:**\n> **:_x_:**");
  assert.deepEqual(sent(field.body()), ["_x_", "_x_"]);
});

test("an emoji picked from the list or the picker shows as its picture, one unit with its name as its text", () => {
  const field = newField();
  field.type("Mahlzeit :ta");
  field.edit(() => assert.equal($insertAtCaret({ start: 9, end: 12 }, ":taco:", null), true));
  assert.equal(field.shown(), "Mahlzeit [taco] ");
  field.type("x");
  assert.equal(field.shown(), "Mahlzeit [taco] x");
  const spaced = (before) => needsSpaceBefore(before, before.length);
  const picked = (text, place) => {
    const next = newField(text);
    next.edit(() => {
      place($getRoot().getAllTextNodes());
      $insertText(":taco:", spaced);
    });
    assert.deepEqual(sent(next.body()), pictures(next.shown()));
    return next.shown();
  };
  assert.equal(
    picked("hi", () => $getRoot().selectEnd()),
    "hi [taco] ",
  );
  assert.equal(
    picked(":taco:", () => $getRoot().selectEnd()),
    "[taco][taco] ",
  );
  // Right behind a link, its address would keep the name text; in its text, the word before it.
  assert.equal(
    picked("[docs!](https://x.example)", ([text]) => text.selectEnd()),
    "docs! [taco] ",
  );
  assert.equal(
    picked("[docs](https://x.example)", ([text]) => text.select(2, 2)),
    "do [taco] cs",
  );
  // In code the name goes out as typed.
  assert.equal(
    picked("```\nx\n```", ([text]) => text.selectEnd()),
    "x:taco: ",
  );
});

test("behind a mention an emoji stands on its own, behind a word that may be one it depends on the person", () => {
  const ranges = [{ ...ANNA, at: 0 }];
  assert.equal(newField("@Anna Smith:taco:", { ranges }).shown(), "@Anna Smith[taco]");
  assert.equal(newField("@Anna Smith:taco:").shown(), "@Anna Smith:taco:");
  assert.equal(newField("@channel:taco:", { broadcast: true }).shown(), "@channel[taco]");
  assert.equal(newField("@channel:taco:").shown(), "@channel:taco:");
  // The places count in the field's text, whatever the names before them become.
  const text = "@Anna Smith :taco: @channel :party_parrot:";
  assert.deepEqual(
    emojiPlaces(text, ranges, true, EMOJI).map(({ at, name }) => [at, name]),
    [
      [12, "taco"],
      [28, "party_parrot"],
    ],
  );
});

test("inline code and a code block show the name again, and without the code the picture", () => {
  const field = newField("ein :taco: hier");
  field.edit(() => $getRoot().select(0, 1));
  toggleFormat(field.editor, "code");
  assert.equal(field.shown(), "ein :taco: hier");
  assert.equal(field.text(), "`ein :taco: hier`");
  toggleFormat(field.editor, "code");
  assert.equal(field.shown(), "ein [taco] hier");
  toggleFormat(field.editor, "bold");
  assert.equal(field.text(), "**ein :taco: hier**");
  field.edit(() => $getRoot().getFirstChild().select(0, 1));
  toggleBlock(field.editor, "code", NO_FORMATS);
  assert.equal(field.text(), "```\nein :taco: hier\n```");
  assert.equal(field.shown(), "ein :taco: hier");
});

test("an emoji that leaves the Space becomes its name and goes out as text", () => {
  const field = newField("__so__ :taco: :party_parrot: x");
  field.learn([PARTY]);
  assert.equal(field.shown(), "so :taco: [party_parrot] x");
  assert.equal(field.text(), "__so__ :taco: :party_parrot: x");
  field.learn(EMOJI);
  assert.equal(field.shown(), "so [taco] [party_parrot] x");
  // Also where all of the text was typed.
  const typed = newField();
  typed.type("hi **there** :taco:");
  assert.equal(typed.shown(), "hi there [taco]");
  typed.learn([PARTY]);
  assert.equal(typed.shown(), "hi there :taco:");
  typed.learn(EMOJI);
  assert.equal(typed.shown(), "hi there [taco]");
  typed.type("!");
  assert.equal(typed.text(), "hi **there** :taco:!");
  // A name that would read as emphasis is escaped: it goes out as it shows.
  const edged = newField(":_x_: __so__");
  edged.learn([TACO]);
  assert.equal(edged.shown(), ":_x_: so");
  assert.deepEqual(edged.text(), ":\\_x\\_: **so**");
});

test("the controller reports the text where a name needs an escape to stay text, and a command's arguments with names", () => {
  const reported = [];
  const controller = createRichController({
    change: (field) => reported.push(field.text),
    view() {},
    emoji() {},
    key() {},
    paste: () => false,
  });
  controller.setEmoji(EMOJI, false);
  controller.load("/me :taco: :_x_:", []);
  assert.equal(controller.typedText(), "/me :taco: :_x_:");
  assert.equal(controller.setEmoji([EDGED], false), null);
  assert.deepEqual(controller.setEmoji([], false), { text: "/me :taco: :\\_x\\_:", ranges: [] });
  // Whoever asked for it has the text; it is not reported as typed.
  assert.deepEqual(reported, []);
  controller.dispose();
});

test("emoji that change with the text the editor reports are shown right after, and the text is reported again", async () => {
  let reported = [];
  const controller = createRichController({
    change: (field) => {
      reported.push(field.text);
      // As the composer: the arguments of this command name nobody.
      controller.setEmoji(field.text.startsWith("/topic") ? [] : EMOJI, false);
    },
    view() {},
    emoji() {},
    key() {},
    paste: () => false,
  });
  controller.setEmoji(EMOJI, false);
  controller.load(":_x_: x", []);
  controller.insertMention({ kind: "channel", id: idOf(8), name: "a" });
  await Promise.resolve();
  assert.deepEqual(reported, [":_x_: x #a"]);
  controller.load("", []);
  reported = [];
  controller.insertText("/topic :_x_:", () => false);
  assert.deepEqual(reported, ["/topic :_x_:"]);
  await Promise.resolve();
  assert.deepEqual(reported, ["/topic :_x_:", "/topic :\\_x\\_:"]);
  assert.equal(controller.typedText(), "/topic :_x_: ");
  controller.dispose();
});

test("a command whose arguments name nobody goes out as typed", () => {
  const commands = [
    { name: "topic", mentions: false },
    { name: "me", mentions: true },
  ];
  assert.equal(goesOutAsTyped("/Topic :taco:", commands), true);
  assert.equal(goesOutAsTyped("/me :taco:", commands), false);
  assert.equal(goesOutAsTyped("/unknown :taco:", commands), false);
  assert.equal(goesOutAsTyped("//topic :taco:", commands), false);
});
