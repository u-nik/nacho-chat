import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS } from "../../src/constants/limits.ts";
import { bodyLength, bodyProblem, isSubmitKey, normalizeBody, remainingNearLimit } from "../../src/lib/composer.ts";

test("der Text geht hinaus, wie der Server ihn speichert", () => {
  assert.equal(normalizeBody("eins\r\nzwei\rdrei"), "eins\nzwei\ndrei");
  assert.equal(normalizeBody("Hallo  \n\n \t "), "Hallo");
  // Leerzeilen davor fallen weg, die Einrückung der ersten Zeile bleibt (ein Codeblock beginnt mit ihr).
  assert.equal(normalizeBody("\n  \n    code\n  mehr"), "    code\n  mehr");
  assert.equal(normalizeBody("  mitten  drin  "), "  mitten  drin");
  assert.equal(normalizeBody(" \n\t\r\n "), "");
});

test("gezählt wird in Zeichen am gespeicherten Text", () => {
  assert.equal(bodyLength("abc  "), 3);
  assert.equal(bodyLength("👍🏽"), 2);
  assert.equal(bodyLength("a\r\nb"), 3);
});

test("leerer Text und Text nur aus Leerraum senden nicht", () => {
  assert.equal(bodyProblem(""), "required");
  assert.equal(bodyProblem(" \n\t "), "required");
  assert.equal(bodyProblem("ok"), null);
});

test("die Grenze gilt für den gekürzten Text: Der Client ist nie strenger als der Server", () => {
  const full = "ä".repeat(LIMITS.messageLength);
  assert.equal(bodyProblem(full), null);
  assert.equal(bodyProblem(`\n\n${full}   \n`), null);
  assert.equal(bodyProblem(`${full}x`), "too_long");
  // Ein Emoji ist ein Zeichen, auch wenn es zwei Code-Einheiten belegt.
  assert.equal(bodyProblem("👍".repeat(LIMITS.messageLength)), null);
});

test("der Zähler erscheint erst nahe der Grenze und wird darüber negativ", () => {
  assert.equal(remainingNearLimit("kurz"), null);
  assert.equal(remainingNearLimit("a".repeat(LIMITS.messageLength * 0.9 - 1)), null);
  assert.equal(remainingNearLimit("a".repeat(LIMITS.messageLength * 0.9)), LIMITS.messageLength * 0.1);
  assert.equal(remainingNearLimit("a".repeat(LIMITS.messageLength)), 0);
  assert.equal(remainingNearLimit("a".repeat(LIMITS.messageLength + 7)), -7);
});

test("Enter sendet, Umschalt+Enter nicht, und während einer Komposition auch Enter nicht", () => {
  const enter = { key: "Enter", shiftKey: false, isComposing: false, keyCode: 13 };
  assert.equal(isSubmitKey(enter), true);
  assert.equal(isSubmitKey({ ...enter, shiftKey: true }), false);
  assert.equal(isSubmitKey({ ...enter, isComposing: true }), false);
  // Manche Browser melden die Komposition nur über den Tastencode.
  assert.equal(isSubmitKey({ ...enter, keyCode: 229 }), false);
  assert.equal(isSubmitKey({ ...enter, key: "a", keyCode: 65 }), false);
});
