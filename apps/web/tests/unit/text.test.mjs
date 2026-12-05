import assert from "node:assert/strict";
import test from "node:test";
import { initials, isSingleEmoji } from "../../src/lib/text.ts";

test("Initialen: erster und letzter Name, groß geschrieben", () => {
  assert.equal(initials("ada lovelace"), "AL");
  assert.equal(initials("Ada Maria Lovelace"), "AL");
  assert.equal(initials("Ada"), "A");
  assert.equal(initials("  Team   Rocket  "), "TR");
});

test("Initialen überspringen Zeichen, die kein Buchstabe und keine Ziffer sind", () => {
  assert.equal(initials("🎉 Party Planung"), "PP");
  assert.equal(initials("(Alpha) #2"), "A2");
  assert.equal(initials("Ärzte"), "Ä");
});

test("ohne Buchstaben gibt es keine Initialen", () => {
  assert.equal(initials(""), "");
  assert.equal(initials("🎉 !!"), "");
});

test("ein einzelnes Emoji wird erkannt, auch ein zusammengesetztes", () => {
  for (const value of ["🎉", "👩‍💻", "🇩🇪", "👍🏽", "1️⃣", "❤️"]) {
    assert.equal(isSingleEmoji(value), true, value);
  }
});

test("Text, mehrere Zeichen und Leeres sind kein einzelnes Emoji", () => {
  for (const value of ["", "a", "ab", "🎉🎉", "🎉 ", "7", "a🎉"]) {
    assert.equal(isSingleEmoji(value), false, JSON.stringify(value));
  }
});
