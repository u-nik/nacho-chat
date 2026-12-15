import assert from "node:assert/strict";
import test from "node:test";
import {
  arrowTarget,
  EMOJI_MAX_VERSION,
  emojiByGroup,
  emojiOptions,
  inSkinTone,
  pickableEmoji,
  SKIN_TONE_SAMPLES,
  SKIN_TONES,
  searchEmoji,
  skinToneOf,
  skinVariants,
} from "../../src/lib/emoji.ts";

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

// As the emoji data lists skin tones: five per emoji, and for two people every pairing, of which five show both in the
// same tone.
const skins = (emoji, label, version = 1) =>
  ["🏻", "🏼", "🏽", "🏾", "🏿"].map((modifier, index) => ({
    emoji: emoji + modifier,
    label: `${label}: ${index + 1}`,
    tone: index + 1,
    version,
  }));
const TONED = [
  {
    emoji: "👍",
    label: "Daumen hoch",
    tags: ["gut"],
    group: 1,
    order: 1,
    version: 0.6,
    skins: skins("👍", "Daumen hoch"),
  },
  {
    emoji: "🤝",
    label: "Handschlag",
    group: 1,
    order: 2,
    version: 3,
    skins: [
      ...skins("🤝", "Handschlag", 14),
      { emoji: "🫱🏻\u200D🫲🏽", label: "Handschlag: 1, 3", tone: [1, 3], version: 14 },
      { emoji: "🫱🏽\u200D🫲🏽", label: "Handschlag: zu neu", tone: [3, 3], version: EMOJI_MAX_VERSION + 1 },
    ],
  },
  { emoji: "🎉", label: "Konfettibombe", group: 6, order: 3, version: 0.6 },
];

test("an emoji keeps its skin tones as far as the server knows them", () => {
  const [thumb, handshake, party] = pickableEmoji(TONED);
  assert.deepEqual(
    thumb.skins.map((skin) => skin.emoji),
    ["👍🏻", "👍🏼", "👍🏽", "👍🏾", "👍🏿"],
  );
  assert.deepEqual(thumb.skins[2], { emoji: "👍🏽", label: "Daumen hoch: 3", tone: 3 });
  assert.equal(handshake.skins.length, 6);
  assert.deepEqual(party.skins, []);
});

test("the preferred skin tone applies to every emoji that has it, and to none that has not", () => {
  const [thumb, handshake, party] = pickableEmoji(TONED);
  assert.deepEqual(inSkinTone(thumb, "medium"), { emoji: "👍🏽", label: "Daumen hoch: 3", tone: 3 });
  assert.equal(inSkinTone(thumb, "light").emoji, "👍🏻");
  assert.equal(inSkinTone(thumb, "dark").emoji, "👍🏿");
  assert.equal(inSkinTone(thumb, "none"), thumb);
  assert.equal(inSkinTone(party, "medium"), party);
  // Two people: the variant in which both have the tone, never a mixed one.
  assert.equal(inSkinTone(handshake, "medium").emoji, "🤝🏽");
  assert.equal(inSkinTone({ ...handshake, skins: handshake.skins.slice(5) }, "light").emoji, "🤝");
});

test("the picker offers each emoji in the preferred tone and recognizes it by the emoji without one", () => {
  const entries = pickableEmoji(TONED);
  assert.deepEqual(emojiOptions(entries, "medium_dark"), [
    { id: "👍", emoji: "👍🏾", label: "Daumen hoch: 4", toned: true },
    { id: "🤝", emoji: "🤝🏾", label: "Handschlag: 4", toned: true },
    { id: "🎉", emoji: "🎉", label: "Konfettibombe", toned: false },
  ]);
  assert.deepEqual(
    emojiOptions(entries, "none").map((option) => option.emoji),
    ["👍", "🤝", "🎉"],
  );
  // The search finds an emoji by its own name whichever tone it is shown in.
  assert.deepEqual(
    emojiOptions(searchEmoji(entries, "gut", 10), "light").map((option) => option.emoji),
    ["👍🏻"],
  );
});

test("a long press offers the emoji itself and each of its skin tones", () => {
  const [thumb, handshake] = pickableEmoji(TONED);
  assert.deepEqual(
    skinVariants(thumb).map((option) => option.emoji),
    ["👍", "👍🏻", "👍🏼", "👍🏽", "👍🏾", "👍🏿"],
  );
  assert.deepEqual(skinVariants(thumb)[3], { id: "👍🏽", emoji: "👍🏽", label: "Daumen hoch: 3", toned: false });
  assert.equal(skinVariants(handshake).at(-1).emoji, "🫱🏻\u200D🫲🏽");
});

test("the settings are the neutral tone and the five of Unicode, each shown by a hand", () => {
  assert.deepEqual(SKIN_TONES, ["none", "light", "medium_light", "medium", "medium_dark", "dark"]);
  assert.equal(SKIN_TONE_SAMPLES.none, "✋");
  SKIN_TONES.slice(1).forEach((tone, index) => {
    assert.equal(SKIN_TONE_SAMPLES[tone], `✋${String.fromCodePoint(0x1f3fb + index)}`);
  });
});

test("an account without a known skin tone counts as neutral", () => {
  assert.equal(skinToneOf({ emojiSkinTone: "medium_light" }), "medium_light");
  assert.equal(skinToneOf({ emojiSkinTone: "none" }), "none");
  // A pod of an earlier release does not name it; a newer one may know more.
  assert.equal(skinToneOf({}), "none");
  assert.equal(skinToneOf({ emojiSkinTone: "green" }), "none");
});

test("the arrow keys move through a grid and stop at its edges", () => {
  const press = (key, modifiers = {}) => ({ key, altKey: false, ctrlKey: false, metaKey: false, ...modifiers });
  assert.equal(arrowTarget(press("ArrowRight"), 0, 20, 8), 1);
  assert.equal(arrowTarget(press("ArrowLeft"), 1, 20, 8), 0);
  assert.equal(arrowTarget(press("ArrowDown"), 3, 20, 8), 11);
  assert.equal(arrowTarget(press("ArrowUp"), 11, 20, 8), 3);
  assert.equal(arrowTarget(press("ArrowDown"), 3, 20, 6), 9);
  assert.equal(arrowTarget(press("ArrowLeft"), 0, 20, 8), null);
  assert.equal(arrowTarget(press("ArrowUp"), 3, 20, 8), null);
  assert.equal(arrowTarget(press("ArrowDown"), 15, 20, 8), null);
  assert.equal(arrowTarget(press("ArrowRight"), 19, 20, 8), null);
  assert.equal(arrowTarget(press("Enter"), 3, 20, 8), null);
  assert.equal(arrowTarget(press("ArrowRight"), -1, 20, 8), null);
});

test("an arrow key with Alt, Ctrl or the Command key is left to a keyboard shortcut", () => {
  const press = (modifiers) => ({ key: "ArrowRight", altKey: false, ctrlKey: false, metaKey: false, ...modifiers });
  assert.equal(arrowTarget(press({ altKey: true }), 0, 20, 8), null);
  assert.equal(arrowTarget(press({ ctrlKey: true }), 0, 20, 8), null);
  assert.equal(arrowTarget(press({ metaKey: true }), 0, 20, 8), null);
  assert.equal(arrowTarget(press({}), 0, 20, 8), 1);
});
