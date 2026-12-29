import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { matchLanguage } from "../src/language.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const messages = Object.fromEntries(
  readdirSync(new URL("../src/messages/", import.meta.url)).map((file) => [
    file.replace(/\.json$/, ""),
    JSON.parse(read(`../src/messages/${file}`)),
  ]),
);
const script = read("../src/start.js");
const page = read("../src/index.html");

// The menu, the web client and the server are held to the same ones.
for (const { name, offered, wanted, gets } of JSON.parse(
  read("../../server/internal/locale/testdata/languages.json"),
)) {
  test(`a language is matched like in the menu: ${name}`, () => {
    assert.equal(matchLanguage(offered, wanted) ?? "en", gets);
  });
}

// On macOS and Windows its web view names only the first language of the system, and the menu goes by all of them.
test("the first-run screen takes its texts and the languages of the system from the app", () => {
  const [, given] = read("../src-tauri/src/texts.rs").match(/format!\("(window\.nacho[^"]+)"/);
  const globals = (code) => [...code.matchAll(/window\.(nacho\w+)/g)].map(([, name]) => name).sort();
  assert.deepEqual(globals(given), ["nachoLanguages", "nachoTexts"]);
  // The one of its own is for the app to call.
  assert.deepEqual(
    globals(script).filter((name) => name !== "nachoStart"),
    globals(given),
  );
  assert.doesNotMatch(script, /navigator\.language/);
});

test("the first-run screen shows every text of its own and no other", () => {
  const { errors, ...texts } = messages.en.start;
  const shown = [...page.matchAll(/data-text="(\w+)"/g), ...script.matchAll(/\bt\.(?!errors\b)(\w+)/g)];
  assert.deepEqual([...new Set(shown.map(([, key]) => key))].sort(), Object.keys(texts).sort());
  const told = [...script.matchAll(/\bt\.errors\.(\w+)/g)].map(([, key]) => key);
  assert.deepEqual(told.sort(), Object.keys(errors).sort());
});

test("it names an installation in the texts that have a place for it, and only there", () => {
  const named = new Set([...script.matchAll(/\babout\(([^;]+?)\)/g)].flatMap(([, call]) => call.match(/\bt\.\w+/g)));
  const { errors, ...texts } = messages.en.start;
  const places = Object.keys(texts).filter((key) => texts[key].includes("{host}"));
  assert.deepEqual([...named].sort(), places.map((key) => `t.${key}`).sort());
  assert.ok(Object.values(errors).every((text) => !text.includes("{")));
});

// It says an error by the code it gets from the app; one it does not know would read as "no answer".
test("it knows every code of the app for an address", () => {
  const rust = ["commands.rs", "check.rs"].map((file) => read(`../src-tauri/src/${file}`));
  const codes = [
    ...rust[0].matchAll(/AddressError::\w+ => "([\w-]+)"/g),
    ...rust[0].matchAll(/SAME_HOST: &str = "([\w-]+)"/g),
    ...rust[1].matchAll(/Self::\w+ => "([\w-]+)"/g),
  ].map(([, code]) => code);
  assert.equal(codes.length, 6);
  const known = script.match(/const ERRORS = \{([^}]+)\}/)[1];
  assert.deepEqual(
    [...known.matchAll(/^ {2}"?([\w-]+)"?:/gm)].map(([, code]) => code).sort(),
    [...codes, "empty"].sort(),
  );
});

// The page is never shown with them: the script puts the texts of the language in their place first.
test("the texts in the page are the English ones", () => {
  const written = [...page.matchAll(/data-text="(\w+)">([^<]*)</g)];
  assert.ok(written.length > 0);
  for (const [, key, text] of written) {
    assert.equal(text, messages.en.start[key], key);
  }
});
