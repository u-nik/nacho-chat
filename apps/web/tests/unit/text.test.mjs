import assert from "node:assert/strict";
import test from "node:test";
import { initials, lengthOf, storedText, trimSpace } from "../../src/lib/text.ts";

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

// Dieselben Fälle wie `TestText` des Servers (apps/server/internal/validate/validate_test.go), soweit sie die gespeicherte Form betreffen.
test("mehrzeiliger Text hat eine gespeicherte Form: die des Servers, für Nachrichten wie für Beschreibungen", () => {
  const cases = [
    ["hello", "hello"],
    ["one\ntwo\n\nfour", "one\ntwo\n\nfour"],
    ["one\r\ntwo\rthree", "one\ntwo\nthree"],
    ["hello \t\n\n ", "hello"],
    ["\n  \n\t\nhello", "hello"],
    ["\n    code\nmore", "    code\nmore"],
    ["a  b\tc", "a  b\tc"],
    ["one  \ntwo", "one  \ntwo"],
    // Leerzeilen davor fallen weg, die Einrückung der ersten Zeile bleibt (ein Codeblock beginnt mit ihr).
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

test("Längen zählen Zeichen, nicht Code-Einheiten", () => {
  assert.equal(lengthOf(""), 0);
  assert.equal(lengthOf("abc"), 3);
  assert.equal(lengthOf("👍"), 1);
  assert.equal(lengthOf("👍🏽"), 2);
  assert.equal(lengthOf(storedText("a\r\nb  ")), 3);
});
