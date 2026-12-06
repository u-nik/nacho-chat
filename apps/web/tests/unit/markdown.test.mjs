import assert from "node:assert/strict";
import test from "node:test";
import {
  breakLines,
  codeBlock,
  linkTarget,
  MARKDOWN_ELEMENTS,
  markMentions,
  matchMarker,
  safeLinkTarget,
} from "../../src/lib/markdown.ts";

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
  for (const element of ["strong", "em", "del", "code", "pre", "blockquote", "ul", "ol", "li", "a", "br", "mark"]) {
    assert.equal(MARKDOWN_ELEMENTS.includes(element), true, element);
  }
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

const ADA = "11111111-1111-4111-8111-111111111111";
const GENERAL = "22222222-2222-4222-8222-222222222222";

function mention(properties, token) {
  return {
    type: "mention",
    data: { hName: "span", hProperties: properties },
    children: [{ type: "text", value: token }],
  };
}

test("Kennungen im Text werden eigene Elemente, mit der Kennung als Inhalt", () => {
  const tree = {
    type: "root",
    children: [
      {
        type: "paragraph",
        children: [
          { type: "text", value: `Hallo <@${ADA}>, schau in <#${GENERAL}> <@channel>` },
          { type: "strong", children: [{ type: "text", value: "<@here>!" }] },
        ],
      },
    ],
  };
  markMentions()(tree);
  assert.deepEqual(tree.children[0].children, [
    { type: "text", value: "Hallo " },
    mention({ dataMention: "member", dataId: ADA }, `<@${ADA}>`),
    { type: "text", value: ", schau in " },
    mention({ dataMention: "conversation", dataId: GENERAL }, `<#${GENERAL}>`),
    { type: "text", value: " " },
    mention({ dataMention: "channel" }, "<@channel>"),
    {
      type: "strong",
      children: [mention({ dataMention: "here" }, "<@here>"), { type: "text", value: "!" }],
    },
  ]);
});

test("in Code bleibt eine Kennung, was getippt wurde", () => {
  const tree = {
    type: "root",
    children: [
      { type: "paragraph", children: [{ type: "inlineCode", value: `<@${ADA}>` }] },
      { type: "code", value: "<@channel>" },
    ],
  };
  const before = structuredClone(tree);
  markMentions()(tree);
  assert.deepEqual(tree, before);
});

test("was keine Kennung ist, bleibt ein Textknoten", () => {
  const text = { type: "text", value: "a < b, <@niemand> und <b>fett</b>" };
  const tree = { type: "root", children: [{ type: "paragraph", children: [text] }] };
  markMentions()(tree);
  assert.deepEqual(tree.children[0].children, [text]);
});

function match(word) {
  return { type: "match", data: { hName: "mark", hProperties: {} }, children: [{ type: "text", value: word }] };
}

test("Wörter, die zur Suche gepasst haben, werden eigene Elemente, auch tief im Baum", () => {
  const tree = {
    type: "root",
    children: [
      {
        type: "paragraph",
        children: [
          { type: "text", value: "Der Bericht ist da, " },
          { type: "strong", children: [{ type: "text", value: "alle Berichte" }] },
        ],
      },
    ],
  };
  matchMarker(["Bericht", "Berichte"])()(tree);
  assert.deepEqual(tree.children[0].children, [
    { type: "text", value: "Der " },
    match("Bericht"),
    { type: "text", value: " ist da, " },
    { type: "strong", children: [{ type: "text", value: "alle " }, match("Berichte")] },
  ]);
});

test("in Code und in einer Kennung wird nichts hervorgehoben", () => {
  const tree = {
    type: "root",
    children: [
      {
        type: "paragraph",
        children: [
          { type: "text", value: `<@${ADA}> ` },
          { type: "inlineCode", value: "Bericht" },
        ],
      },
      { type: "code", value: "Bericht" },
    ],
  };
  markMentions()(tree);
  const before = structuredClone(tree);
  // Die Kennung eines Mitglieds besteht aus Wörtern, nach denen sich suchen ließe.
  matchMarker(["Bericht", ...ADA.split("-")])()(tree);
  assert.deepEqual(tree, before);
});

test("ohne Treffer und beim zweiten Lauf bleibt der Baum, wie er ist", () => {
  const tree = { type: "root", children: [{ type: "paragraph", children: [{ type: "text", value: "Der Bericht" }] }] };
  const before = structuredClone(tree);
  matchMarker([])()(tree);
  assert.deepEqual(tree, before);
  const marker = matchMarker(["Bericht"])();
  marker(tree);
  const once = structuredClone(tree);
  marker(tree);
  assert.deepEqual(tree, once);
});

function element(tagName, properties, children) {
  return { type: "element", tagName, properties, children };
}

test("ein Codeblock gibt seinen Text und die Sprache hinter den Backticks her", () => {
  const pre = element("pre", {}, [
    element("code", { className: ["language-ts"] }, [{ type: "text", value: "const a = 1;\nconst b = 2;\n" }]),
  ]);
  assert.deepEqual(codeBlock(pre), { text: "const a = 1;\nconst b = 2;", language: "typescript" });
});

test("ein Codeblock ohne Sprache oder mit einer unbekannten bleibt Text", () => {
  const plain = element("pre", {}, [element("code", {}, [{ type: "text", value: "nur Text\n" }])]);
  assert.deepEqual(codeBlock(plain), { text: "nur Text", language: null });
  const unknown = element("pre", {}, [
    element("code", { className: ["language-klingonisch"] }, [{ type: "text", value: "nuqneH\n" }]),
  ]);
  assert.deepEqual(codeBlock(unknown), { text: "nuqneH", language: null });
  assert.deepEqual(codeBlock(undefined), { text: "", language: null });
});
