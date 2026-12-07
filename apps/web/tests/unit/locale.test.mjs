import assert from "node:assert/strict";
import test from "node:test";
import { pickLocale, resolveLocale } from "../../src/lib/locale.ts";

test("takes the first browser language that has a catalog", () => {
  assert.equal(pickLocale(["fr-FR", "de-AT", "en"]), "de");
  assert.equal(pickLocale(["en-US", "de"]), "en");
});

test("region and case do not matter", () => {
  assert.equal(pickLocale(["DE-ch"]), "de");
});

test("without a matching language English applies", () => {
  assert.equal(pickLocale(["fr", "it"]), "en");
  assert.equal(pickLocale([]), "en");
});

test("the language from the profile takes precedence over the browser's", () => {
  assert.equal(resolveLocale("en", ["de-DE"]), "en");
  assert.equal(resolveLocale("de", ["en-US"]), "de");
});

test("auto, a missing account and an unknown value follow the browser", () => {
  assert.equal(resolveLocale("auto", ["de-DE", "en"]), "de");
  assert.equal(resolveLocale(undefined, ["de-DE"]), "de");
  assert.equal(resolveLocale("fr", ["en-GB"]), "en");
  assert.equal(resolveLocale("auto", []), "en");
});
