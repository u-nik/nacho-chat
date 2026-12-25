import assert from "node:assert/strict";
import test from "node:test";
import { isStringOneByteRepresentation } from "node:v8";
import { HIGHLIGHT_LENGTH_MAX } from "../../src/constants/chat.ts";
import { isWide, narrowed } from "../../src/lib/wide-text.ts";

test("text is wide with a character outside Latin-1", () => {
  for (const text of ["", "const a = 1;", "ä \u00ff"]) {
    assert.equal(isWide(text), false, text);
  }
  for (const text of ["a \u2014 b", "\u0100", "\u{1f64f}", "\ud83d"]) {
    assert.equal(isWide(text), true, text);
  }
});

test("a piece of a message with an emoji is stored like the same text on its own", () => {
  const code = `const greeting = "hallo"; // ü\n${"x".repeat(HIGHLIGHT_LENGTH_MAX)}`.slice(0, HIGHLIGHT_LENGTH_MAX);
  // As the parser cuts a block out of its message.
  const piece = `\u{1f64f} ${code}`.slice(3);
  assert.equal(isStringOneByteRepresentation(piece), false);
  assert.equal(isStringOneByteRepresentation(narrowed(piece)), true);
  assert.equal(narrowed(piece), code);
  for (const text of ["", "a \u2014 b", "\u{1f64f}", "\ud83d", "\u0080\u009f"]) {
    assert.equal(narrowed(text), text);
  }
});
