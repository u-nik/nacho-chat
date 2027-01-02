import assert from "node:assert/strict";
import test from "node:test";
import { FORMULA_LENGTH_MAX, FORMULAS_LENGTH_MAX, FORMULAS_MAX } from "../../src/constants/chat.ts";
import {
  breakLines,
  codeBlock,
  drawFormulas,
  formulasThatFit,
  linkTarget,
  MARKDOWN_ELEMENTS,
  markMentions,
  matchMarker,
  safeLinkTarget,
} from "../../src/lib/markdown.ts";

test("links lead only to the web or to the mail program", () => {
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

test("a URL that must not be a link arrives empty in the rendering", () => {
  assert.equal(linkTarget("https://nacho.example"), "https://nacho.example");
  assert.equal(linkTarget("javascript:alert(1)"), "");
});

test("a message produces only the elements of the subset", () => {
  for (const element of ["img", "input", "script", "style", "iframe", "math", "hr", "div"]) {
    assert.equal(MARKDOWN_ELEMENTS.includes(element), false, element);
  }
  for (const element of ["strong", "em", "del", "code", "pre", "blockquote", "ul", "ol", "li", "a", "br", "mark"]) {
    assert.equal(MARKDOWN_ELEMENTS.includes(element), true, element);
  }
  for (const element of ["h1", "h2", "h3", "table", "thead", "tbody", "tr", "th", "td", "var"]) {
    assert.equal(MARKDOWN_ELEMENTS.includes(element), true, element);
  }
});

test("a message draws only as many formulas as fit, and shows the others as their source", () => {
  const drawn = (sources) => {
    const fits = formulasThatFit();
    return sources.map((source) => fits(source));
  };
  assert.deepEqual(drawn(["x".repeat(FORMULA_LENGTH_MAX), "x".repeat(FORMULA_LENGTH_MAX + 1), "x"]), [
    true,
    false,
    true,
  ]);
  assert.equal(drawn(Array(FORMULAS_MAX + 5).fill("x")).filter(Boolean).length, FORMULAS_MAX);
  // Together they have a length as well; a shorter one behind them can still fit.
  const long = Array(FORMULAS_LENGTH_MAX / FORMULA_LENGTH_MAX).fill("x".repeat(FORMULA_LENGTH_MAX));
  assert.deepEqual(drawn([...long.slice(1), "y", ...long.slice(0, 1), "z"]), [
    ...long.slice(1).map(() => true),
    true,
    false,
    true,
  ]);
});

test("a formula becomes an element with its source, in the text or on its own lines", () => {
  const tree = {
    type: "root",
    children: [
      { type: "paragraph", children: [{ type: "inlineMath", value: "x^2" }] },
      { type: "math", value: "y".repeat(FORMULA_LENGTH_MAX + 1) },
    ],
  };
  drawFormulas()(tree);
  assert.deepEqual(tree.children[0].children[0].data, {
    hName: "var",
    hProperties: { dataDisplay: "inline", dataDrawn: "true" },
    hChildren: [{ type: "text", value: "x^2" }],
  });
  assert.deepEqual(tree.children[1].data.hProperties, { dataDisplay: "block", dataDrawn: "false" });
});

test("a line break in the text becomes one in the rendering, even deep in the tree", () => {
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

test("IDs in the text become their own elements, with the ID as content", () => {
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

test("a group's ID becomes an element of its own, so that the rendering shows its handle", () => {
  const group = "44444444-4444-4444-8444-444444444444";
  const tree = {
    type: "root",
    children: [{ type: "paragraph", children: [{ type: "text", value: `An <@&${group}>` }] }],
  };
  markMentions()(tree);
  assert.deepEqual(tree.children[0].children, [
    { type: "text", value: "An " },
    mention({ dataMention: "group", dataId: group }, `<@&${group}>`),
  ]);
});

test("in code an ID stays what was typed", () => {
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

test("what is not an ID stays a text node", () => {
  const text = { type: "text", value: "a < b, <@niemand> und <b>fett</b>" };
  const tree = { type: "root", children: [{ type: "paragraph", children: [text] }] };
  markMentions()(tree);
  assert.deepEqual(tree.children[0].children, [text]);
});

function match(word) {
  return { type: "match", data: { hName: "mark", hProperties: {} }, children: [{ type: "text", value: word }] };
}

test("words that matched the search become their own elements, even deep in the tree", () => {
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

test("nothing is highlighted in code or in an ID", () => {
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
  // A member's ID consists of words that could be searched for.
  matchMarker(["Bericht", ...ADA.split("-")])()(tree);
  assert.deepEqual(tree, before);
});

test("without matches and on the second run the tree stays as it is", () => {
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

test("a code block yields its text and the language after the backticks", () => {
  const pre = element("pre", {}, [
    element("code", { className: ["language-ts"] }, [{ type: "text", value: "const a = 1;\nconst b = 2;\n" }]),
  ]);
  assert.deepEqual(codeBlock(pre), { text: "const a = 1;\nconst b = 2;", language: "typescript" });
});

test("a code block without a language or with an unknown one stays text", () => {
  const plain = element("pre", {}, [element("code", {}, [{ type: "text", value: "nur Text\n" }])]);
  assert.deepEqual(codeBlock(plain), { text: "nur Text", language: null });
  const unknown = element("pre", {}, [
    element("code", { className: ["language-klingonisch"] }, [{ type: "text", value: "nuqneH\n" }]),
  ]);
  assert.deepEqual(codeBlock(unknown), { text: "nuqneH", language: null });
  assert.deepEqual(codeBlock(undefined), { text: "", language: null });
});
