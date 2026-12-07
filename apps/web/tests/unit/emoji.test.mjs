import assert from "node:assert/strict";
import test from "node:test";
import { EMOJI_MAX_VERSION, emojiByGroup, pickableEmoji, searchEmoji } from "../../src/lib/emoji.ts";

const RECORDS = [
  { emoji: "🎉", label: "Konfettibombe", tags: ["feiern", "Party"], group: 6, order: 30, version: 0.6 },
  { emoji: "😀", label: "grinsendes Gesicht", tags: ["Gesicht", "lachen"], group: 0, order: 1, version: 1 },
  { emoji: "😆", label: "Grinsegesicht", tags: ["lachen", "haha"], group: 0, order: 5, version: 0.6 },
  { emoji: "🏻", label: "helle Hautfarbe", group: 2, order: 9, version: 1 },
  { emoji: "🇦", label: "regionaler Indikator A", version: 2 },
  { emoji: "🫩", label: "Gesicht mit Tränensäcken", tags: ["müde"], group: 0, order: 6, version: EMOJI_MAX_VERSION },
  { emoji: "🫫", label: "zu neu", group: 0, order: 7, version: EMOJI_MAX_VERSION + 1 },
];

test("what is an emoji on its own and known to the server can be picked, in Unicode order", () => {
  assert.deepEqual(
    pickableEmoji(RECORDS).map((entry) => entry.emoji),
    ["😀", "😆", "🫩", "🎉"],
  );
});

test("the picker sorts by group and leaves out empty ones", () => {
  assert.deepEqual(
    emojiByGroup(pickableEmoji(RECORDS)).map((section) => [section.group, section.entries.length]),
    [
      [0, 3],
      [6, 1],
    ],
  );
});

test("the search covers name and keywords, ignoring case", () => {
  const entries = pickableEmoji(RECORDS);
  const found = (query, limit = 10) => searchEmoji(entries, query, limit).map((entry) => entry.emoji);
  assert.deepEqual(found("PARTY"), ["🎉"]);
  assert.deepEqual(found("lachen"), ["😀", "😆"]);
  assert.deepEqual(found("lachen", 1), ["😀"]);
  assert.deepEqual(found("gibtsnicht"), []);
  assert.deepEqual(found("  "), []);
});

test("an entry whose name starts with the input comes before one where it only occurs; every word must match", () => {
  const entries = pickableEmoji(RECORDS);
  const found = (query) => searchEmoji(entries, query, 10).map((entry) => entry.emoji);
  // "grins" starts both names; for 😀 "gesicht" only starts a keyword, for 😆 it only occurs.
  assert.deepEqual(found("gesicht"), ["🫩", "😀", "😆"]);
  assert.deepEqual(found("gesicht lachen"), ["😀", "😆"]);
  assert.deepEqual(found("gesicht müde"), ["🫩"]);
});
