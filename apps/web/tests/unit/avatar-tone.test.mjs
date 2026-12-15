import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { AVATAR_TONE_COUNT, avatarTone } from "../../src/lib/avatar-tone.ts";

const css = readFileSync(new URL("../../src/globals.css", import.meta.url), "utf8");

// The same IDs on every run.
function uuid(next) {
  const hex = () => Math.floor(next() * 16).toString(16);
  const part = (length) => Array.from({ length }, hex).join("");
  return `${part(8)}-${part(4)}-4${part(3)}-a${part(3)}-${part(12)}`;
}

// Mulberry32: 32-bit arithmetic throughout, so no state is lost to rounding.
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

test("there is a token and a rule in globals.css for each tone", () => {
  for (let tone = 1; tone <= AVATAR_TONE_COUNT; tone++) {
    assert.match(css, new RegExp(`^\\s*--avatar-${tone}: light-dark\\(`, "m"), `--avatar-${tone}`);
    assert.match(
      css,
      new RegExp(`&\\[data-tone="${tone}"\\] \\{\\s*--tone: var\\(--avatar-${tone}\\);`),
      `tone ${tone}`,
    );
  }
  assert.doesNotMatch(css, new RegExp(`--avatar-${AVATAR_TONE_COUNT + 1}:`));
});

test("a tone is a whole number from 1 to 6, for every ID, the empty one included", () => {
  const next = random(87);
  for (const id of ["", "a", "ä", "🙂", ...Array.from({ length: 500 }, () => uuid(next))]) {
    const tone = avatarTone(id);
    assert.ok(Number.isInteger(tone) && tone >= 1 && tone <= AVATAR_TONE_COUNT, `${id}: ${tone}`);
  }
});

test("the same ID always has the same tone: the person looks the same in every view and on every device", () => {
  // Fixed values: a change of the hash would give everybody a different color.
  assert.equal(avatarTone("6f1c2a52-3b0e-4f6e-9d8a-0c4b2e1f7a90"), 3);
  assert.equal(avatarTone("0b6d6f0e-8d2e-4c1a-b0a7-1e2f3a4b5c6d"), 1);
  assert.equal(avatarTone("a3f0c1d2-4e5f-4a6b-8c7d-9e0f1a2b3c4d"), 5);
});

test("the tones are spread evenly over many IDs", () => {
  const next = random(7);
  const counts = new Array(AVATAR_TONE_COUNT).fill(0);
  const total = 6000;
  for (let round = 0; round < total; round++) {
    counts[avatarTone(uuid(next)) - 1] += 1;
  }
  for (const [index, count] of counts.entries()) {
    assert.ok(
      Math.abs(count - total / AVATAR_TONE_COUNT) < total / AVATAR_TONE_COUNT / 5,
      `tone ${index + 1}: ${count}`,
    );
  }
});

test("IDs that differ in one character mostly get different tones", () => {
  const next = random(3);
  let differ = 0;
  for (let round = 0; round < 600; round++) {
    const id = uuid(next);
    const other = `${id.slice(0, -1)}${id.at(-1) === "0" ? "1" : "0"}`;
    if (avatarTone(id) !== avatarTone(other)) {
      differ += 1;
    }
  }
  assert.ok(differ > 400, `${differ}`);
});
