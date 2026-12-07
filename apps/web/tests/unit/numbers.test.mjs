import assert from "node:assert/strict";
import test from "node:test";
import { parseIntegerInRange } from "../../src/lib/numbers.ts";

test("an integer in range is read, also with whitespace and at the bounds", () => {
  assert.equal(parseIntegerInRange("7", 1, 30), 7);
  assert.equal(parseIntegerInRange(" 30 ", 1, 30), 30);
  assert.equal(parseIntegerInRange("1", 1, 30), 1);
  assert.equal(parseIntegerInRange("007", 1, 30), 7);
});

test("nothing outside the range is accepted", () => {
  assert.equal(parseIntegerInRange("0", 1, 30), null);
  assert.equal(parseIntegerInRange("31", 1, 30), null);
});

test("what Number() reads leniently does not count as a number here", () => {
  for (const text of ["", " ", "1e1", "0x10", "7,5", "7.5", "-3", "+3", "zehn", "3 4", "99999999999999999999"]) {
    assert.equal(parseIntegerInRange(text, 1, Number.MAX_SAFE_INTEGER), null, JSON.stringify(text));
  }
});
