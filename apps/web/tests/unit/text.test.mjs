import assert from "node:assert/strict";
import test from "node:test";
import { initials, lengthOf, storedText, trimSpace } from "../../src/lib/text.ts";

test("initials: first and last name, uppercase", () => {
  assert.equal(initials("ada lovelace"), "AL");
  assert.equal(initials("Ada Maria Lovelace"), "AL");
  assert.equal(initials("Ada"), "A");
  assert.equal(initials("  Team   Rocket  "), "TR");
});

test("initials: only the first, where there is room for one letter", () => {
  assert.equal(initials("ada lovelace", 1), "A");
  assert.equal(initials("🎉 Party Planung", 1), "P");
  assert.equal(initials("", 1), "");
});

test("initials skip characters that are neither a letter nor a digit", () => {
  assert.equal(initials("🎉 Party Planung"), "PP");
  assert.equal(initials("(Alpha) #2"), "A2");
  assert.equal(initials("Ärzte"), "Ä");
});

test("without letters there are no initials", () => {
  assert.equal(initials(""), "");
  assert.equal(initials("🎉 !!"), "");
});

test("whitespace at the edges is dropped as on the server, inside the text it stays", () => {
  assert.equal(trimSpace("  Ada  Lovelace \t\r\n"), "Ada  Lovelace");
  assert.equal(trimSpace("  Ada　 "), "Ada");
  assert.equal(trimSpace("   "), "");
  assert.equal(trimSpace(""), "");
});

test("at the edges, whitespace is what the server takes for it: U+0085 yes, U+FEFF and U+200B no", () => {
  assert.equal(trimSpace("\u0085Ada\u0085"), "Ada");
  assert.equal(trimSpace("﻿Ada"), "﻿Ada");
  assert.equal(trimSpace("Ada​"), "Ada​");
});

// The same cases as the server's `TestText` (apps/server/internal/validate/validate_test.go), as far as they concern
// the stored form.
test("multi-line text has one stored form: the server's, for messages and descriptions alike", () => {
  const cases = [
    ["hello", "hello"],
    ["one\ntwo\n\nfour", "one\ntwo\n\nfour"],
    ["one\r\ntwo\rthree", "one\ntwo\nthree"],
    ["hello \t\n\n ", "hello"],
    ["\n  \n\t\nhello", "hello"],
    ["\n    code\nmore", "    code\nmore"],
    ["a  b\tc", "a  b\tc"],
    ["one  \ntwo", "one  \ntwo"],
    // Leading blank lines are dropped, the indentation of the first line stays (a code block starts with it).
    ["\n  \n    code\n  mehr", "    code\n  mehr"],
    ["  mitten  drin  ", "  mitten  drin"],
    ["", ""],
    [" \r\n\t\n ", ""],
    ["👩‍💻", "👩‍💻"],
  ];
  for (const [value, stored] of cases) {
    assert.equal(storedText(value), stored, JSON.stringify(value));
  }
});

test("lengths count characters, not code units", () => {
  assert.equal(lengthOf(""), 0);
  assert.equal(lengthOf("abc"), 3);
  assert.equal(lengthOf("👍"), 1);
  assert.equal(lengthOf("👍🏽"), 2);
  assert.equal(lengthOf(storedText("a\r\nb  ")), 3);
});
