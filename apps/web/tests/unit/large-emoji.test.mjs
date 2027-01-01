import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { pickableEmoji } from "../../src/lib/emoji.ts";
import { isFewEmoji } from "../../src/lib/large-emoji.ts";
import { readField as readFieldOf } from "../../src/lib/rich-text/read.ts";
import { writeField as writeFieldOf } from "../../src/lib/rich-text/write.ts";

const readField = (text, ranges, emoji = []) => readFieldOf(text, ranges, emoji, true);
const writeField = (blocks, source) => writeFieldOf(blocks, source, true);

const RECORDS = createRequire(import.meta.url)("emojibase-data/en/data.json");

const PARROT = { id: "0198c1de-0000-7000-8000-000000000001", name: "party_parrot" };
const TOKEN = `<:${PARROT.id}>`;

test("one to three emoji alone are shown large, four are not", () => {
  assert.equal(isFewEmoji("😀", []), true);
  assert.equal(isFewEmoji("😀🎉", []), true);
  assert.equal(isFewEmoji("😀🎉🫶", []), true);
  assert.equal(isFewEmoji("😀🎉🫶😀", []), false);
});

test("whitespace around and between the emoji does not count, line breaks included", () => {
  assert.equal(isFewEmoji(" 😀 🎉\n🫶 ", []), true);
  assert.equal(isFewEmoji("😀 🎉 🫶 😀", []), false);
});

test("text, punctuation, digits and an empty text are no emoji", () => {
  for (const text of ["", "  ", "Hallo 🫶", "🫶 Hallo", "😀!", "😀, 😀", "1", "123", "#", "*", "- 😀", "`😀`", ":-)"]) {
    assert.equal(isFewEmoji(text, []), false, JSON.stringify(text));
  }
});

test("every emoji of the picker counts as one, in every skin tone", () => {
  const entries = pickableEmoji(RECORDS);
  assert.ok(entries.length > 1500);
  for (const { emoji, skins } of entries) {
    for (const one of [emoji, ...skins.map((skin) => skin.emoji)]) {
      assert.equal(isFewEmoji(one.repeat(3), []), true, one);
      assert.equal(isFewEmoji(one.repeat(4), []), false, one);
    }
  }
});

test("a keycap counts as the rich-text field stores it, a digit behind a backslash is text", () => {
  for (const keycap of ["*️⃣", "#️⃣", "1️⃣"]) {
    const { text } = writeField(readField(keycap, []).blocks, null);
    assert.equal(isFewEmoji(text, []), true, text);
  }
  assert.equal(isFewEmoji("\\1️⃣", []), false);
});

test("a sign that Unicode does not list as an emoji is text; one it has not assigned yet is a newer emoji", () => {
  for (const sign of ["★", "♡", "♪", "☐", "♔", "→", "★★★", "♪ ♫"]) {
    assert.equal(isFewEmoji(sign, []), false, sign);
  }
  assert.equal(isFewEmoji("\u{1FC00}", []), true);
});

test("a spelling without the variation selector counts, one that asks for text does not", () => {
  assert.equal(isFewEmoji("\u2764", []), true);
  assert.equal(isFewEmoji("\u2764\uFE0F", []), true);
  assert.equal(isFewEmoji("\u2764\uFE0E", []), false);
});

test("©, ® and ™ are emoji only with the variation selector", () => {
  for (const sign of ["©", "®", "™"]) {
    assert.equal(isFewEmoji(sign, []), false, sign);
    assert.equal(isFewEmoji(`${sign}\uFE0F`, []), true, sign);
  }
});

test("a chain of more joined pictographs than any emoji has is not one emoji", () => {
  assert.equal(isFewEmoji("👩‍👩‍👧‍👦", []), true);
  assert.equal(isFewEmoji(Array(5).fill("😀").join("\u200D"), []), false);
});

test("an emoji of the Space counts as one where the message names it, and stays text where not", () => {
  assert.equal(isFewEmoji(TOKEN, [PARROT]), true);
  assert.equal(isFewEmoji(`${TOKEN}😀 ${TOKEN}`, [PARROT]), true);
  assert.equal(isFewEmoji(TOKEN.repeat(4), [PARROT]), false);
  assert.equal(isFewEmoji(`Mittag? ${TOKEN}`, [PARROT]), false);
  assert.equal(isFewEmoji(TOKEN, []), false);
  assert.equal(isFewEmoji(`😀 ${TOKEN}`, []), false);
});

test("a long text is decided at once, also one made for the pattern", () => {
  const started = performance.now();
  for (const text of [" ".repeat(10_000), `😀${" ".repeat(10_000)}x`, "😀\u200D".repeat(5000), "🇩".repeat(9999)]) {
    assert.equal(isFewEmoji(text, []), false);
  }
  assert.ok(performance.now() - started < 200);
});
