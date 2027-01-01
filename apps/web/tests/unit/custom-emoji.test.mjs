import assert from "node:assert/strict";
import test from "node:test";
import {
  ANIMATED_EMOJI_SETTING,
  customEmojiIdOf,
  customEmojiIn,
  customEmojiToken,
  emojiNameFromFile,
  emojiNameProblem,
  emojiSummary as emojiSummaryOf,
  encodeCustomEmoji as encodeCustomEmojiOf,
  matchingCustomEmoji,
  needsSpaceBefore,
  playsAnimatedEmoji,
  reactionLabel,
  splitEmojiTokens as splitEmojiTokensOf,
  usedCustomEmoji,
  withCustomEmoji,
  withEmojiNames,
  withoutCustomEmoji,
} from "../../src/lib/custom-emoji.ts";
import { codeReader } from "../../src/lib/markdown-syntax.ts";

const codeIn = codeReader(true);
const encodeCustomEmoji = (text, emoji) => encodeCustomEmojiOf(text, emoji, codeIn);
const splitEmojiTokens = (text, emoji) => splitEmojiTokensOf(text, emoji, codeIn);
const emojiSummary = (text, emoji, limit) => emojiSummaryOf(text, emoji, limit, codeIn);

const PARROT = "11111111-1111-4111-8111-111111111111";
const TACO = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";
const EMOJI = [
  { id: PARROT, name: "party_parrot", imageUrl: "/p" },
  { id: TACO, name: "taco", imageUrl: "/t" },
];

test("a reaction is the token of an emoji of the space only as a whole and with an id in lower case", () => {
  assert.equal(customEmojiToken(PARROT), `<:${PARROT}>`);
  assert.equal(customEmojiIdOf(`<:${PARROT}>`), PARROT);
  assert.equal(customEmojiIdOf("👍"), null);
  assert.equal(customEmojiIdOf(`<:${PARROT}> `), null);
  assert.equal(customEmojiIdOf("<:aaaaaaaa-1111-4111-8111-111111111111>"), "aaaaaaaa-1111-4111-8111-111111111111");
  assert.equal(customEmojiIdOf("<:AAAAAAAA-1111-4111-8111-111111111111>"), null);
});

test(":name: becomes the token of the space's emoji of that name, where it stands on its own and outside code", () => {
  assert.equal(encodeCustomEmoji("yay :party_parrot:!", EMOJI), `yay <:${PARROT}>!`);
  assert.equal(encodeCustomEmoji(":taco::party_parrot:", EMOJI), `<:${TACO}><:${PARROT}>`);
  // A word that is no emoji does not use up the colon that opens the next one.
  assert.equal(encodeCustomEmoji(":nope::taco:", EMOJI), `:nope:<:${TACO}>`);
  assert.equal(encodeCustomEmoji("10:taco: and a:taco:", EMOJI), "10:taco: and a:taco:");
  assert.equal(encodeCustomEmoji("`:taco:` and :taco:", EMOJI), `\`:taco:\` and <:${TACO}>`);
  assert.equal(encodeCustomEmoji("```\n:taco:\n```", EMOJI), "```\n:taco:\n```");
  assert.equal(encodeCustomEmoji(":unknown: :Taco:", EMOJI), ":unknown: :Taco:");
  assert.equal(encodeCustomEmoji(":taco:", []), ":taco:");
  // An address keeps its name: the link would break.
  for (const text of [
    "https://example.com/:taco:",
    "[Karte](https://example.com/x?a=:taco:)",
    "www.example.com/a,:taco:",
    "<https://example.com/:taco:>",
    "pfad/:taco:",
  ]) {
    assert.equal(encodeCustomEmoji(text, EMOJI), text, text);
  }
  assert.equal(encodeCustomEmoji("(:taco:) und *:taco:*", EMOJI), `(<:${TACO}>) und *<:${TACO}>*`);
});

test("a stored text names its emoji once each, and those of a list it uses", () => {
  const text = `<:${TACO}> <:${PARROT}> <:${TACO}> <:33333333-3333-4333-8333-333333333333>`;
  assert.deepEqual(customEmojiIn(text), [TACO, PARROT, "33333333-3333-4333-8333-333333333333"]);
  assert.deepEqual(
    usedCustomEmoji(text, EMOJI).map((entry) => entry.name),
    ["taco", "party_parrot"],
  );
});

test("a reaction is named :name: where the message names its emoji, and as it is otherwise", () => {
  assert.equal(reactionLabel(`<:${TACO}>`, EMOJI), ":taco:");
  assert.equal(reactionLabel(`<:${TACO}>`, []), `<:${TACO}>`);
  assert.equal(reactionLabel("🎉", EMOJI), "🎉");
});

test("the name of a new emoji follows the rules of the server", () => {
  assert.equal(emojiNameProblem("", 32), "required");
  assert.equal(emojiNameProblem("a", 32), "too_short");
  assert.equal(emojiNameProblem("x".repeat(33), 32), "too_long");
  for (const name of ["Taco", "ta co", "ta:co", "täco", "😀"]) {
    assert.equal(emojiNameProblem(name, 32), "invalid", name);
  }
  for (const name of ["ok", "x".repeat(32), "a-b_c9"]) {
    assert.equal(emojiNameProblem(name, 32), null, name);
  }
});

test("the name of the file suggests one in the letters a name takes", () => {
  assert.equal(emojiNameFromFile("Party Parrot.GIF", 32), "party_parrot");
  assert.equal(emojiNameFromFile("--ok--.png", 32), "--ok--");
  assert.equal(emojiNameFromFile("Ünïcode!.webp", 32), "n_code");
  assert.equal(emojiNameFromFile(`${"a".repeat(40)}.png`, 32), "a".repeat(32));
});

test("the list after `:` and the picker find a name that starts with what was typed first", () => {
  const emoji = [
    { id: "1", name: "parrot_party" },
    { id: "2", name: "party" },
    { id: "3", name: "a_party" },
    { id: "4", name: "taco" },
  ];
  assert.deepEqual(
    matchingCustomEmoji(emoji, "party", 10).map((entry) => entry.name),
    ["party", "a_party", "parrot_party"],
  );
  assert.deepEqual(
    matchingCustomEmoji(emoji, "", 2).map((entry) => entry.name),
    ["a_party", "parrot_party"],
  );
});

test("a summary shows the token of an emoji the message names as the emoji, and any other token as text", () => {
  assert.deepEqual(splitEmojiTokens(`look <:${TACO}> here <:${OTHER}> :taco:`, EMOJI), [
    { kind: "text", text: "look " },
    { kind: "emoji", emoji: EMOJI[1] },
    { kind: "text", text: ` here <:${OTHER}> :taco:` },
  ]);
  assert.deepEqual(splitEmojiTokens(`<:${TACO}><:${PARROT}>`, EMOJI), [
    { kind: "emoji", emoji: EMOJI[1] },
    { kind: "emoji", emoji: EMOJI[0] },
  ]);
  assert.deepEqual(splitEmojiTokens(`no <:${TACO}>`, []), [{ kind: "text", text: `no <:${TACO}>` }]);
  assert.deepEqual(splitEmojiTokens("", EMOJI), []);
});

test("an announcement reads an emoji the message names as :name:", () => {
  assert.equal(withEmojiNames(`Hurra <:${PARROT}> <:${OTHER}>`, EMOJI), `Hurra :party_parrot: <:${OTHER}>`);
  assert.equal(withEmojiNames(`Hurra <:${PARROT}>`, []), `Hurra <:${PARROT}>`);
});

test("a new emoji joins the list by name, and a removed one leaves it", () => {
  const list = { items: [EMOJI[1]], nextCursor: null };
  const added = withCustomEmoji(list, EMOJI[0]);
  assert.deepEqual(
    added?.items.map((entry) => entry.name),
    ["party_parrot", "taco"],
  );
  assert.deepEqual(withoutCustomEmoji(added, TACO)?.items, [EMOJI[0]]);
  assert.equal(withCustomEmoji(undefined, EMOJI[0]), undefined);
});

test("a summary counts an emoji as one character, never cuts its token, and leaves a token in code as text", () => {
  const body = `Gratulation!\n\n${`<:${PARROT}> `.repeat(6)}weiter`;
  const parts = emojiSummary(body, EMOJI, 16);
  assert.deepEqual(
    parts.map((part) => (part.kind === "text" ? part.text : `[${part.emoji.name}]`)),
    ["Gratulation! ", "[party_parrot]", " ", "[party_parrot]", "…"],
  );
  assert.deepEqual(emojiSummary("  kurz  ", EMOJI, 16), [{ kind: "text", text: "kurz" }]);
  assert.deepEqual(
    emojiSummary(`nimm \`<:${PARROT}>\` dafür`, EMOJI, 100).map((part) => part.kind),
    ["text"],
  );
});

test("the name of an emoji picked right behind a letter or a digit gets a space, as the encoding wants it", () => {
  assert.equal(needsSpaceBefore("Danke", 5), true);
  assert.equal(needsSpaceBefore("Nummer 7", 8), true);
  assert.equal(needsSpaceBefore("Danke ", 6), false);
  assert.equal(needsSpaceBefore("", 0), false);
  assert.equal(needsSpaceBefore("(", 1), false);
  assert.equal(needsSpaceBefore("https://example.com/", 20), true);
  assert.equal(needsSpaceBefore("siehe https://example.com?", 26), true);
  // What the spacing gives is what the encoding takes.
  assert.equal(encodeCustomEmoji("Danke :taco:", EMOJI), `Danke <:${TACO}>`);
});

test("behind a long line without spaces, the check for an address still reads the last word only", () => {
  const long = `${"x".repeat(9000)}\nDanke :taco:`;
  assert.equal(encodeCustomEmoji(long, EMOJI), `${"x".repeat(9000)}\nDanke <:${TACO}>`);
  assert.equal(encodeCustomEmoji(`${"x".repeat(9000)}/:taco:`, EMOJI), `${"x".repeat(9000)}/:taco:`);
});

test("animated emoji move unless the account keeps false", () => {
  assert.equal(ANIMATED_EMOJI_SETTING, "animated-emoji");
  assert.equal(playsAnimatedEmoji(false), false);
  for (const value of [undefined, null, true, "false", 0, { plays: false }]) {
    assert.equal(playsAnimatedEmoji(value), true);
  }
});
