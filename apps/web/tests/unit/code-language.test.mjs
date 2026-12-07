import assert from "node:assert/strict";
import test from "node:test";
import { CODE_LANGUAGES, codeLanguage } from "../../src/lib/code-language.ts";

test("the language of a code block follows the backticks, also under its short name", () => {
  assert.equal(codeLanguage("language-typescript"), "typescript");
  assert.equal(codeLanguage("language-ts"), "typescript");
  assert.equal(codeLanguage("TS"), "typescript");
  assert.equal(codeLanguage("language-sh"), "bash");
  assert.equal(codeLanguage("language-c++"), "cpp");
  assert.equal(codeLanguage("language-yml"), "yaml");
});

test("without a language or with an unknown one the block stays monochrome", () => {
  assert.equal(codeLanguage(undefined), null);
  assert.equal(codeLanguage(null), null);
  assert.equal(codeLanguage(""), null);
  assert.equal(codeLanguage("language-"), null);
  assert.equal(codeLanguage("language-brainfuck"), null);
  // Names that every object knows are not a language.
  assert.equal(codeLanguage("language-constructor"), null);
  assert.equal(codeLanguage("language-__proto__"), null);
});

test("every language in the list can be reached under its own name", () => {
  for (const language of CODE_LANGUAGES) {
    assert.equal(codeLanguage(`language-${language}`), language);
  }
});
