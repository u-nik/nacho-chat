import assert from "node:assert/strict";
import test from "node:test";
import { pickLocale } from "../../src/lib/locale.ts";

test("nimmt die erste Sprache des Browsers, für die es einen Katalog gibt", () => {
  assert.equal(pickLocale(["fr-FR", "de-AT", "en"]), "de");
  assert.equal(pickLocale(["en-US", "de"]), "en");
});

test("Region und Schreibweise spielen keine Rolle", () => {
  assert.equal(pickLocale(["DE-ch"]), "de");
});

test("ohne passende Sprache gilt Englisch", () => {
  assert.equal(pickLocale(["fr", "it"]), "en");
  assert.equal(pickLocale([]), "en");
});
