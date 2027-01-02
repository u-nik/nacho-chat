import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import { LIMITS } from "../../src/constants/limits.ts";
import { keywordPlaces, keywordSet, keywordsAsText, readKeywords, wordRows } from "../../src/lib/keywords.ts";
import { breakLines, keywordMarker, linkTarget, MARKDOWN_ELEMENTS, markMentions } from "../../src/lib/markdown.ts";
import { syntaxPlugins } from "../../src/lib/markdown-syntax.ts";

// What a message says, as the server's tests have it (TestWhichKeywordsAMessageSays in keywords_test.go): both read the same.
const cases = JSON.parse(
  readFileSync(new URL("../../../server/internal/chat/testdata/keywords.json", import.meta.url), "utf8"),
);

// The message as the client shows it, with the keywords in it marked.
function shown(text, keywords, formulas = true) {
  return renderToStaticMarkup(
    createElement(
      Markdown,
      {
        remarkPlugins: [...syntaxPlugins(formulas), markMentions, keywordMarker(keywordSet(keywords)), breakLines],
        allowedElements: [...MARKDOWN_ELEMENTS],
        unwrapDisallowed: true,
        urlTransform: linkTarget,
      },
      text,
    ),
  );
}

function marked(text, keywords, formulas) {
  return [...shown(text, keywords, formulas).matchAll(/<mark data-keyword="true">(.*?)<\/mark>/gs)].map(
    (found) => found[1],
  );
}

// A case that does not say whether the Space has formulas is the same with and without them.
for (const { name, text, keywords, says, formulas: only } of cases) {
  for (const formulas of only === undefined ? [true, false] : [only]) {
    test(`marks what the server notifies about, ${formulas ? "with" : "without"} formulas: ${name}`, () => {
      for (const keyword of keywords) {
        assert.equal(marked(text, [keyword], formulas).length > 0, says.includes(keyword), keyword);
      }
    });
  }
}

test("a keyword is marked wherever it is, as it was written", () => {
  assert.deepEqual(marked("Invoice, INVOICE and invoices", ["invoice"]), ["Invoice", "INVOICE"]);
  assert.deepEqual(marked("Die U\u0308bergabe", ["übergabe"]), ["U\u0308bergabe"]);
});

test("a keyword of several words is marked as one, with what is between them", () => {
  assert.deepEqual(marked("The release - notes are out", ["release notes"]), ["release - notes"]);
  assert.deepEqual(marked("The release\nnotes are out", ["release notes"]), ["release<br/>\nnotes"]);
});

test("where markup parts a keyword, each part is marked", () => {
  assert.equal(
    shown("a **release** notes", ["release notes"]),
    '<p>a <strong><mark data-keyword="true">release</mark></strong> <mark data-keyword="true">notes</mark></p>',
  );
});

test("keywords that share a word are marked as one, and neighbors each for themselves", () => {
  assert.deepEqual(marked("the release notes draft", ["release notes", "notes draft"]), ["release notes draft"]);
  assert.deepEqual(marked("release notes", ["release", "release notes"]), ["release notes"]);
  assert.deepEqual(marked("release notes", ["release", "notes"]), ["release", "notes"]);
});

test("without keywords the text stays as it is", () => {
  assert.equal(shown("the **release**", []), "<p>the <strong>release</strong></p>");
  assert.equal(keywordSet(["?!"]).size, 0);
});

test("a long text without a space is read in no time", () => {
  for (const letter of ["a", ".", "a.", "a@", "www.", "http://"]) {
    const text = letter.repeat(LIMITS.messageLength / letter.length);
    const start = performance.now();
    for (const row of wordRows(text)) {
      keywordPlaces(row, keywordSet(["invoice"]));
    }
    assert.ok(performance.now() - start < 500, letter);
  }
});

test("the field holds one keyword per line; a comma parts them as well", () => {
  assert.deepEqual(readKeywords(" invoice \n\n release   notes\r\nÜbergabe, budget ,"), {
    keywords: ["invoice", "release notes", "Übergabe", "budget"],
    problems: [],
    tooMany: false,
  });
  assert.deepEqual(readKeywords(keywordsAsText(["invoice", "Q&A"])).keywords, ["invoice", "Q&A"]);
  assert.deepEqual(readKeywords("").keywords, []);
});

test("of keywords that match the same, the first stays", () => {
  assert.deepEqual(readKeywords("Go-live\ngo live\nGO LIVE!").keywords, ["Go-live"]);
});

test("an entry that breaks a rule says which one", () => {
  const long = "a".repeat(LIMITS.keywordLength + 1);
  assert.deepEqual(readKeywords(`C\nC++\n?!\nthe end of it\n${long}\ninvoice`), {
    keywords: ["invoice"],
    problems: [
      { entry: "C", problem: "too_short" },
      { entry: "C++", problem: "too_short" },
      { entry: "?!", problem: "no_word" },
      { entry: "the end of it", problem: "too_many_words" },
      { entry: long, problem: "too_long" },
    ],
    tooMany: false,
  });
  // Characters count, not the units of a string.
  assert.deepEqual(readKeywords("𝒂".repeat(LIMITS.keywordLength)).problems, []);
  // A letter that is two of them once composed counts as two.
  const composed = "\u0958".repeat(LIMITS.keywordLength / 2);
  assert.deepEqual(readKeywords(composed).problems, []);
  assert.equal(readKeywords(`${composed}\u0958`).problems[0]?.problem, "too_long");
});

test("more keywords than a member may have are too many; the same one twice is none more", () => {
  const list = Array.from({ length: LIMITS.keywordsPerMember }, (_, index) => `word${index}`);
  assert.equal(readKeywords([...list, "WORD0"].join("\n")).tooMany, false);
  assert.equal(readKeywords([...list, "one more"].join("\n")).tooMany, true);
});
