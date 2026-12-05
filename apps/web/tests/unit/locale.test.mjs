import assert from "node:assert/strict";
import test from "node:test";
import { pickLocale, resolveLocale } from "../../src/lib/locale.ts";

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

test("die Sprache aus dem Profil geht vor der des Browsers", () => {
  assert.equal(resolveLocale("en", ["de-DE"]), "en");
  assert.equal(resolveLocale("de", ["en-US"]), "de");
});

test("auto, ein fehlender Account und ein unbekannter Wert folgen dem Browser", () => {
  assert.equal(resolveLocale("auto", ["de-DE", "en"]), "de");
  assert.equal(resolveLocale(undefined, ["de-DE"]), "de");
  assert.equal(resolveLocale("fr", ["en-GB"]), "en");
  assert.equal(resolveLocale("auto", []), "en");
});
