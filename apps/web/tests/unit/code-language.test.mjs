import assert from "node:assert/strict";
import test from "node:test";
import { CODE_LANGUAGES, codeLanguage } from "../../src/lib/code-language.ts";

test("die Sprache eines Codeblocks steht hinter den Backticks, auch unter ihrem Kurznamen", () => {
  assert.equal(codeLanguage("language-typescript"), "typescript");
  assert.equal(codeLanguage("language-ts"), "typescript");
  assert.equal(codeLanguage("TS"), "typescript");
  assert.equal(codeLanguage("language-sh"), "bash");
  assert.equal(codeLanguage("language-c++"), "cpp");
  assert.equal(codeLanguage("language-yml"), "yaml");
});

test("ohne Angabe oder mit einer unbekannten Sprache bleibt der Block einfarbig", () => {
  assert.equal(codeLanguage(undefined), null);
  assert.equal(codeLanguage(null), null);
  assert.equal(codeLanguage(""), null);
  assert.equal(codeLanguage("language-"), null);
  assert.equal(codeLanguage("language-brainfuck"), null);
  // Namen, die jedes Objekt kennt, sind keine Sprache.
  assert.equal(codeLanguage("language-constructor"), null);
  assert.equal(codeLanguage("language-__proto__"), null);
});

test("jede Sprache der Liste ist unter ihrem eigenen Namen zu erreichen", () => {
  for (const language of CODE_LANGUAGES) {
    assert.equal(codeLanguage(`language-${language}`), language);
  }
});
