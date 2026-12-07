import assert from "node:assert/strict";
import test from "node:test";
import { parseIntegerInRange } from "../../src/lib/numbers.ts";

test("eine ganze Zahl im Bereich wird gelesen, auch mit Leerraum und an den Grenzen", () => {
  assert.equal(parseIntegerInRange("7", 1, 30), 7);
  assert.equal(parseIntegerInRange(" 30 ", 1, 30), 30);
  assert.equal(parseIntegerInRange("1", 1, 30), 1);
  assert.equal(parseIntegerInRange("007", 1, 30), 7);
});

test("außerhalb des Bereichs gilt nichts", () => {
  assert.equal(parseIntegerInRange("0", 1, 30), null);
  assert.equal(parseIntegerInRange("31", 1, 30), null);
});

test("was Number() großzügig liest, gilt hier nicht als Zahl", () => {
  for (const text of ["", " ", "1e1", "0x10", "7,5", "7.5", "-3", "+3", "zehn", "3 4", "99999999999999999999"]) {
    assert.equal(parseIntegerInRange(text, 1, Number.MAX_SAFE_INTEGER), null, JSON.stringify(text));
  }
});
