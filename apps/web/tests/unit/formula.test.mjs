import assert from "node:assert/strict";
import test from "node:test";
import { FORMULA_DEPTH_MAX, FORMULA_LENGTH_MAX, FORMULA_SIZE_MAX_EM } from "../../src/constants/chat.ts";
import { formulaTree } from "../../src/lib/formula.ts";
import { styledLetters } from "../../src/lib/formula-letters.ts";
import { parseFormulaReply, parseFormulaRequest } from "../../src/lib/formula-protocol.ts";
import { elementsMax, isFormulaElement } from "../../src/lib/formula-tree.ts";

// Every element of a formula, the outermost first.
function elements(formula) {
  return [formula, ...formula.children.filter((child) => typeof child !== "string").flatMap(elements)];
}

const text = (formula) =>
  typeof formula === "string" ? formula.replaceAll("\u00a0", " ") : formula.children.map(text).join("");
const named = (formula, name) => elements(formula).filter((element) => element.name === name);

test("a formula becomes elements of MathML, and nothing else", () => {
  for (const source of [
    "E = mc^2",
    "\\int_0^1 x^2 \\, dx = \\frac{1}{3}",
    "\\sum_{i=1}^{n} \\sqrt[3]{x_i} \\leq \\left( \\frac{a}{b} \\right)",
    "\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}",
    "\\begin{cases} x & \\text{für } x > 0 \\\\ -x & \\text{sonst} \\end{cases}",
    "\\begin{array}{|c|c|} \\hline a & b \\\\ \\hline \\end{array}",
    "\\overline{AB} \\underbrace{x + y}_{n} \\widehat{xyz} \\xrightarrow{f} \\boxed{x} \\cancel{y}",
    "\\color{red} x \\colorbox{blue}{y} \\Large z \\rule{1em}{0.1em} \\phantom{x} \\not= \\pmod{n}",
  ]) {
    for (const display of [true, false]) {
      const formula = formulaTree(source, display);
      assert.ok(formula !== null, source);
      assert.ok(isFormulaElement(formula), source);
      assert.equal(formula.name, "math");
      assert.equal(formula.attributes.display, display ? "block" : undefined);
    }
  }
  // Equations with a number stand on their own line alone.
  const equations = "\\begin{align} a &= b \\tag{1} \\\\ c &= d \\end{align}";
  assert.equal(named(formulaTree(equations, true), "mtr").length, 2);
  assert.equal(formulaTree(equations, false), null);
  assert.equal(text(formulaTree("E = mc^2", false)), "E=mc2");
  assert.equal(named(formulaTree("\\frac{a}{b}", true), "mfrac").length, 1);
});

test("a new line begins one, also where a size or a style goes on over it", () => {
  for (const [source, lines] of [
    ["a \\\\ b", 2],
    ["\\displaystyle a \\\\ b", 2],
    ["x \\large a \\\\ \\small b \\\\ c", 3],
    ["{\\displaystyle a \\\\} b", 2],
    ["\\displaystyle a \\\\", 1],
  ]) {
    const formula = formulaTree(source, true);
    assert.equal(named(formula, "mtr").length, lines, source);
    assert.equal(text(formula), source.replace(/\\[a-z]*|[ {}]/gu, ""), source);
  }
});

test("letters in another style are characters of their own", () => {
  assert.equal(text(formulaTree("\\mathbb{R} \\mathcal{L} \\mathbf{x1} \\mathfrak{g}", false)), "ℝℒ𝐱𝟏𝔤");
  assert.equal(styledLetters("CNz1", "double-struck"), "ℂℕ𝕫𝟙");
  assert.equal(styledLetters("ä+", "bold"), "ä+");
  assert.equal(styledLetters("x", "unknown"), "x");
  assert.equal(text(formulaTree("\\text{Grüße}", false)), "Grüße");
});

test("a formula that cannot be read is none", () => {
  for (const source of ["\\frac{a}{", "\\unknown", "a^b^c", "\\begin{matrix} a", "}", "\\left( a", "", " "]) {
    assert.equal(formulaTree(source, false), null, source);
  }
});

test("a formula asks for nothing: no address, no picture, no class and no style of its own", () => {
  for (const source of [
    "\\href{javascript:alert(1)}{x}",
    "\\href{https://example.com}{x}",
    "\\url{https://example.com}",
    "x \\includegraphics[width=1em]{https://example.com/x.png}",
    "\\htmlClass{fixed}{x}",
    "\\htmlId{root}{x}",
    "\\htmlStyle{position: fixed}{x}",
    "\\htmlData{a=b}{x}",
    "\\frac{\\href{javascript:alert(1)}{x}}{2}",
  ]) {
    assert.equal(formulaTree(source, false), null, source);
  }
  // What looks like HTML is text.
  assert.equal(
    text(formulaTree("\\text{<img src=x onerror=alert(1)> \\& \\&lt;}", false)),
    "<img src=x onerror=alert(1)> & &lt;",
  );
});

test("a formula ends its macros, and stays as large as one may be", () => {
  assert.equal(formulaTree("\\def\\a{\\a\\a}\\a", false), null);
  assert.equal(formulaTree("\\def\\a#1{#1#1}\\a{\\a{\\a{\\a{\\a{\\a{\\a{\\a{\\a{\\a{x}}}}}}}}}}", false), null);
  const rule = formulaTree("\\rule{9999em}{9999em} \\hspace{9999em} \\kern-9999em x", false);
  const lengths = elements(rule).flatMap(({ attributes, style }) =>
    [attributes.width, attributes.height, attributes.voffset, style.paddingLeft].flatMap((value) =>
      value === undefined ? [] : [Number.parseFloat(value)],
    ),
  );
  assert.ok(lengths.length >= 3);
  assert.ok(
    lengths.every((value) => Math.abs(value) <= FORMULA_SIZE_MAX_EM),
    String(lengths),
  );
});

test("a formula has no more elements than its length allows, and no deeper ones", () => {
  // Every pair of a macro is two characters, and what it stands for forty.
  const long = `\\def\\a{${"x".repeat(40)}}${"\\a".repeat(20)}`;
  assert.equal(formulaTree(long, false), null);
  // Sizes within each other, each of them on every line.
  const sizes = (count, lines) => "\\large ".repeat(count) + "a \\\\ ".repeat(lines);
  assert.equal(formulaTree(sizes(60, 100), true), null);
  assert.equal(named(formulaTree(sizes(2, 100), true), "mtr").length, 100);
  const usual = "\\hat{x}".repeat(FORMULA_LENGTH_MAX / 7);
  assert.ok(elements(formulaTree(usual, false)).length <= elementsMax(usual) + 2);
  assert.equal(
    formulaTree(`${"\\sqrt{".repeat(FORMULA_DEPTH_MAX + 1)}x${"}".repeat(FORMULA_DEPTH_MAX + 1)}`, false),
    null,
  );
});

test("the page takes only elements it knows from the worker", () => {
  const x = { name: "mi", attributes: {}, style: {}, children: ["x"] };
  const math = (child) => ({ name: "math", attributes: {}, style: {}, children: [child] });
  assert.ok(isFormulaElement(math(x)));
  for (const other of [
    null,
    1,
    { ...x, name: "script" },
    { ...x, name: "annotation-xml" },
    { ...x, attributes: { href: "https://example.com" } },
    { ...x, attributes: { onclick: "alert(1)" } },
    { ...x, attributes: { width: 5 } },
    { ...x, style: { position: "fixed" } },
    { ...x, style: { backgroundColor: "URL(https://example.com)" } },
    { ...x, children: "x" },
    { name: "mi" },
  ]) {
    assert.equal(isFormulaElement(math(other)), false, JSON.stringify(other));
    assert.equal(parseFormulaReply({ type: "formula", id: 1, formula: math(other) }), null);
  }
  assert.deepEqual(parseFormulaReply({ type: "formula", id: 1, formula: math(x), more: 1 }), {
    type: "formula",
    id: 1,
    formula: math(x),
  });
  assert.deepEqual(parseFormulaReply({ type: "formula", id: 1, formula: null }), {
    type: "formula",
    id: 1,
    formula: null,
  });
  assert.deepEqual(parseFormulaReply({ type: "ready" }), { type: "ready" });
  assert.equal(parseFormulaReply("ready"), null);
  assert.deepEqual(parseFormulaRequest({ id: 1, source: "x", display: true }), { id: 1, source: "x", display: true });
  assert.equal(parseFormulaRequest({ id: 1, source: "x" }), null);
});
