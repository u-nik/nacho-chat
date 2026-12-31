import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import { LOCALES, matchLanguage, pickLocale, resolveLocale } from "../../src/lib/locale.ts";

const fromServer = (path) => readFileSync(new URL(`../../../server/${path}`, import.meta.url), "utf8");

// The server matches the header of a request against the same examples: whoever reads the interface in a language gets the
// e-mails in it as well.
for (const { name, offered, wanted, gets } of JSON.parse(fromServer("internal/locale/testdata/languages.json"))) {
  test(`a language is matched like on the server: ${name}`, () => {
    assert.equal(matchLanguage(offered, wanted) ?? "en", gets);
  });
}

test("the languages are those of the API description, which the server is held to as well", () => {
  const { enum: named } = parse(fromServer("openapi/openapi.yaml")).components.schemas.Locale;
  assert.deepEqual([...LOCALES, "auto"].sort(), named.toSorted());
});

test("takes the first browser language that has a catalog", () => {
  assert.equal(pickLocale(["tlh", "de-AT", "en"]), "de");
  assert.equal(pickLocale(["en-US", "de"]), "en");
  assert.equal(pickLocale(["fr-CA", "en-CA"]), "fr");
});

test("region and case do not matter", () => {
  assert.equal(pickLocale(["DE-ch"]), "de");
});

test("without a matching language English applies", () => {
  assert.equal(pickLocale(["tlh", "*"]), "en");
  assert.equal(pickLocale([]), "en");
});

test("the language from the profile takes precedence over the browser's", () => {
  assert.equal(resolveLocale("en", ["de-DE"]), "en");
  assert.equal(resolveLocale("de", ["en-US"]), "de");
});

test("auto, a missing account and an unknown value follow the browser", () => {
  assert.equal(resolveLocale("auto", ["de-DE", "en"]), "de");
  assert.equal(resolveLocale(undefined, ["de-DE"]), "de");
  assert.equal(resolveLocale("tlh", ["de-DE", "en"]), "de");
  assert.equal(resolveLocale("auto", []), "en");
});
