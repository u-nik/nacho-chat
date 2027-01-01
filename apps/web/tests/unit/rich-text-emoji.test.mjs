import assert from "node:assert/strict";
import test from "node:test";
import { $insertDataTransferForRichText } from "@lexical/clipboard";
import { $getRoot, $getSelection, $isElementNode, CONTROLLED_TEXT_INSERTION_COMMAND } from "lexical";
import { encodeCustomEmoji as encodeCustomEmojiOf, needsSpaceBefore } from "../../src/lib/custom-emoji.ts";
import { codeReader } from "../../src/lib/markdown-syntax.ts";
import {
  emojiPlaces as emojiPlacesOf,
  encodeMentions as encodeMentionsOf,
  goesOutAsTyped,
} from "../../src/lib/mentions.ts";
import { createRichController as createRichControllerOf } from "../../src/lib/rich-text/controller.ts";
import { BOLD } from "../../src/lib/rich-text/document.ts";
import {
  $insertAtCaret,
  $insertText,
  $isEmojiNode,
  $writeBlocks,
  createComposerEditor as createComposerEditorOf,
  fieldOf,
  loadField,
  setSending,
  toggleBlock,
  toggleFormat,
} from "../../src/lib/rich-text/editor.ts";
import { readField as readFieldOf } from "../../src/lib/rich-text/read.ts";
import { NO_FORMATS } from "../../src/lib/rich-text/view.ts";
import { writeField as writeFieldOf } from "../../src/lib/rich-text/write.ts";

const readField = (text, ranges, emoji = []) => readFieldOf(text, ranges, emoji, true);
const writeField = (blocks, source) => writeFieldOf(blocks, source, true);
const createComposerEditor = (onError) => createComposerEditorOf(onError, true);
const createRichController = (callbacks) => createRichControllerOf(callbacks, true);
const codeIn = codeReader(true);
const encodeMentions = (text, ranges, broadcast) => encodeMentionsOf(text, ranges, broadcast, codeIn);
const emojiPlaces = (text, ranges, broadcast, emoji) => emojiPlacesOf(text, ranges, broadcast, emoji, codeIn);
const encodeCustomEmoji = (text, emoji) => encodeCustomEmojiOf(text, emoji, codeIn);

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

test("a name that is text by how it is spelled stays text, whenever the emoji come, until its paragraph changes", () => {
  const text = "write :taco\\: or :\\_x\\_: __now__\n\nthen send";
  const shown = "write :taco: or :_x_: now\n\nthen send";
  for (const field of [newField(text), newField(text, { emoji: [] })]) {
    field.learn(EMOJI);
    field.learn([...EMOJI]);
    assert.equal(field.shown(), shown);
    assert.equal(field.text(), text);
    // Typed in another paragraph.
    field.edit(() => $getRoot().selectEnd());
    field.type(" :taco:");
    assert.equal(field.shown(), `${shown} [taco]`);
    assert.equal(field.text(), `${text} :taco:`);
    assert.deepEqual(sent(field.body(EMOJI)), ["taco"]);
    // In its own, it reads as any name typed there.
    field.edit(() => $getRoot().selectStart());
    field.type("I ");
    assert.equal(field.shown(), "I write [taco] or [_x_] now\n\nthen send [taco]");
    assert.deepEqual(sent(field.body(EMOJI)), ["taco", "_x_", "taco"]);
  }
});

test("two names spelled as text that share a colon both stay text", () => {
  const field = newField(":\\_x\\_:\\_x\\_:\n\nz");
  field.edit(() => $getRoot().selectEnd());
  field.type("b");
  assert.equal(field.shown(), ":_x_:_x_:\n\nzb");
  assert.equal(field.text(), ":\\_x\\_:\\_x\\_:\n\nzb");
});

test("of the names in a paragraph, the late emoji show only the ones that go out", () => {
  for (const [text, shown] of [
    [":taco: :\\_x\\_: b", "[taco] :_x_: b"],
    [":_x_: :taco\\: b", "[_x_] :taco: b"],
    [":_x_: or :\\_x\\_:", "[_x_] or :_x_:"],
  ]) {
    const late = newField(text, { emoji: [] });
    late.learn(EMOJI);
    assert.equal(late.shown(), shown);
    assert.equal(late.text(), text);
    assert.deepEqual(sent(late.body(EMOJI)), pictures(shown));
  }
  // One emoji goes as the other comes.
  const field = newField(":_x_: :taco:", { emoji: [EDGED] });
  assert.equal(field.shown(), "[_x_] :taco:");
  field.learn([TACO]);
  assert.equal(field.shown(), ":_x_: [taco]");
  assert.deepEqual(sent(field.body([TACO])), ["taco"]);
  assert.equal(newField(field.text(), { emoji: [TACO] }).shown(), ":_x_: [taco]");
});

test("late emoji are nothing typed: what stands next to them does not become a format", () => {
  const field = newField("a \\**:taco:** ", { emoji: [] });
  field.edit(() => $getRoot().selectEnd());
  field.type(" ");
  const text = field.text();
  field.learn(EMOJI);
  assert.equal(field.shown().trimEnd(), "a **[taco]**");
  assert.equal(field.text(), text);
});

test("behind an address and a space the parser does not end it at, a name stays what it is when the text is read again", () => {
  // The parser finds these addresses only after reading, and goes on with them behind a no-break space.
  for (const before of ['"www.x.example"\u00a0', "[https://x.example\u00a0"]) {
    const field = newField(`${before}:taco:]`);
    assert.equal(field.shown(), `${before}[taco]]`);
    assert.deepEqual(sent(field.body()), ["taco"]);
    field.edit(() => $getRoot().selectEnd());
    field.type(" x");
    assert.equal(field.shown(), `${before}[taco]] x`);
    assert.deepEqual(sent(field.body()), ["taco"]);
    const named = `${before}@Anna Smith]`;
    const other = newField(named, { ranges: [{ ...ANNA, at: before.length }] });
    assert.equal(other.shown(), named);
    assert.equal(other.body(), `${before}<@${ANNA.id}>]`);
  }
  // These end at any space.
  for (const before of ["Siehe www.x.example\u00a0", "www.x.example\u3000参照\u3000", "https://x.example\u00a0"]) {
    assert.equal(newField(`${before}:taco:`).shown(), `${before}[taco]`);
  }
});

test("a paragraph that becomes the same as another one leaves that one as it was spelled", () => {
  const field = newField(":taco\\:\n\nx");
  field.edit(() => $getRoot().getLastDescendant().select(0, 1).removeText());
  field.type(":taco:");
  assert.equal(field.shown(), ":taco:\n\n[taco]");
  assert.equal(field.text(), ":taco\\:\n\n:taco:");
});

test("the selection stays in its place when the text is read again for a late emoji", () => {
  const text = "- a :_x_: hello\n- **you**\n\n:_x_:";
  const late = () => newField(text, { emoji: [] });
  const typedAt = (place) => {
    const field = late();
    field.edit(place);
    field.learn(EMOJI);
    field.type("Z");
    return field.text();
  };
  assert.equal(
    typedAt(() => $getRoot().getAllTextNodes()[2].selectEnd()),
    "- a :_x_: helloZ\n- **you**\n\n:_x_:",
  );
  assert.equal(
    typedAt(() => $getRoot().getAllTextNodes()[0].select(1, 1)),
    "- aZ :_x_: hello\n- **you**\n\n:_x_:",
  );
  assert.equal(
    typedAt(() => {
      $getRoot().getAllTextNodes()[3].select(1, 1).format = BOLD;
    }),
    "- a :_x_: hello\n- **yZou**\n\n:_x_:",
  );
  assert.equal(
    typedAt(() => $getRoot().selectEnd()),
    "- a :_x_: hello\n- **you**\n\n:_x_:Z",
  );
  // In a list the editor makes of two.
  const two = newField("* first\n- hello\n- :_x_:", { emoji: [] });
  two.edit(() => $getRoot().getAllTextNodes()[1].select(0, 0));
  two.learn(EMOJI);
  two.type("Z");
  assert.equal(two.shown(), "firstZhello[_x_]");
  // Spaces at the end of a line are not in the text, but the person goes on behind them.
  for (const [text, typed] of [
    [":_x_:\n\nMorgen\n\na b", " um "],
    [":_x_: Morgen\n\na b", " "],
  ]) {
    const typing = newField(text, { emoji: [] });
    typing.edit(() =>
      $getRoot()
        .getAllTextNodes()
        .find((node) => node.getTextContent().endsWith("Morgen"))
        .selectEnd(),
    );
    typing.type(typed);
    typing.learn(EMOJI);
    typing.type("neun");
    assert.equal(typing.text(), text.replace("Morgen", `Morgen${typed}neun`));
  }
  // What is selected is replaced.
  assert.equal(
    typedAt(() => {
      const [, , hello, you] = $getRoot().getAllTextNodes();
      const selection = hello.select(2, 2);
      selection.focus.set(you.getKey(), 1, "text");
    }),
    "- a :_x_: Z**ou**\n\n:_x_:",
  );
});

test("what is typed or pasted behind a link that ends with an emoji stands behind the link", () => {
  const link = "see [docs :taco:](https://x.example)";
  const typed = newField(link);
  typed.edit(() => $getRoot().selectEnd());
  typed.edit(() => typed.editor.dispatchCommand(CONTROLLED_TEXT_INSERTION_COMMAND, " please"));
  assert.equal(typed.text(), `${link} please`);
  assert.equal(typed.shown(), "see docs [taco] please");
  // Between two pictures it stays in the link.
  const inside = newField("[:taco: :taco:](https://x.example)");
  inside.edit(() => $getRoot().getFirstDescendant().selectNext(0, 0));
  inside.edit(() => inside.editor.dispatchCommand(CONTROLLED_TEXT_INSERTION_COMMAND, " and"));
  assert.equal(inside.text(), "[:taco: and :taco:](https://x.example)");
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
