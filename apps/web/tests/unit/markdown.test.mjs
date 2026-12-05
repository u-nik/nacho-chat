import assert from "node:assert/strict";
import test from "node:test";
import { breakLines, linkTarget, MARKDOWN_ELEMENTS, restrictSyntax, safeLinkTarget } from "../../src/lib/markdown.ts";

test("Links führen nur ins Web oder ins Mailprogramm", () => {
  assert.equal(safeLinkTarget("https://nacho.example/pfad?x=1#y"), "https://nacho.example/pfad?x=1#y");
  assert.equal(safeLinkTarget("HTTP://nacho.example"), "HTTP://nacho.example");
  assert.equal(safeLinkTarget("  mailto:ada@nacho.example "), "mailto:ada@nacho.example");
  for (const url of [
    "javascript:alert(1)",
    " JaVaScRiPt:alert(1)",
    "data:text/html,<b>x</b>",
    "vbscript:x",
    "file:///etc/passwd",
    "//nacho.example",
    "/s/space",
    "nacho.example",
    "https:nacho.example",
    "",
  ]) {
    assert.equal(safeLinkTarget(url), null, url);
  }
});

test("eine Adresse, die kein Link sein darf, kommt leer in der Darstellung an", () => {
  assert.equal(linkTarget("https://nacho.example"), "https://nacho.example");
  assert.equal(linkTarget("javascript:alert(1)"), "");
});

test("aus einer Nachricht entstehen nur die Elemente der Teilmenge", () => {
  for (const element of ["h1", "img", "table", "input", "script", "iframe", "hr"]) {
    assert.equal(MARKDOWN_ELEMENTS.includes(element), false, element);
  }
  for (const element of ["strong", "em", "del", "code", "pre", "blockquote", "ul", "ol", "li", "a", "br"]) {
    assert.equal(MARKDOWN_ELEMENTS.includes(element), true, element);
  }
});

test("der Parser bekommt die abgeschaltete Syntax zu den Erweiterungen dazu", () => {
  const gfm = { gfm: true };
  const settings = { micromarkExtensions: [gfm] };
  restrictSyntax.call({ data: () => settings });
  assert.equal(settings.micromarkExtensions.length, 2);
  assert.equal(settings.micromarkExtensions[0], gfm);
  const disabled = settings.micromarkExtensions[1].disable.null;
  for (const construct of ["htmlFlow", "htmlText", "headingAtx", "setextUnderline", "labelStartImage", "table"]) {
    assert.equal(disabled.includes(construct), true, construct);
  }

  const empty = {};
  restrictSyntax.call({ data: () => empty });
  assert.equal(empty.micromarkExtensions.length, 1);
});

test("ein Zeilenumbruch im Text wird einer in der Darstellung, auch tief im Baum", () => {
  const tree = {
    type: "root",
    children: [
      {
        type: "paragraph",
        children: [
          { type: "text", value: "eins\nzwei" },
          { type: "strong", children: [{ type: "text", value: "drei\n\nvier" }] },
          { type: "inlineCode", value: "bleibt\nso" },
        ],
      },
      { type: "code", value: "auch\ndas" },
    ],
  };
  breakLines()(tree);
  assert.deepEqual(tree.children[0].children, [
    { type: "text", value: "eins" },
    { type: "break" },
    { type: "text", value: "zwei" },
    {
      type: "strong",
      children: [
        { type: "text", value: "drei" },
        { type: "break" },
        { type: "break" },
        { type: "text", value: "vier" },
      ],
    },
    { type: "inlineCode", value: "bleibt\nso" },
  ]);
  assert.deepEqual(tree.children[1], { type: "code", value: "auch\ndas" });
});
