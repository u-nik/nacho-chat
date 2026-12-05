import assert from "node:assert/strict";
import test from "node:test";
import { initials, trimSpace } from "../../src/lib/text.ts";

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

test("Leerraum am Rand fällt weg wie auf dem Server, im Text bleibt er", () => {
  assert.equal(trimSpace("  Ada  Lovelace \t\r\n"), "Ada  Lovelace");
  assert.equal(trimSpace("  Ada　 "), "Ada");
  assert.equal(trimSpace("   "), "");
  assert.equal(trimSpace(""), "");
});

test("am Rand zählt als Leerraum, was der Server dafür hält: U+0085 ja, U+FEFF und U+200B nein", () => {
  assert.equal(trimSpace("\u0085Ada\u0085"), "Ada");
  assert.equal(trimSpace("﻿Ada"), "﻿Ada");
  assert.equal(trimSpace("Ada​"), "Ada​");
});
