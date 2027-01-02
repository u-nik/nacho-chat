import assert from "node:assert/strict";
import test from "node:test";
import { FORMULA_DEPTH_MAX, FORMULA_LENGTH_MAX, FORMULA_SIZE_MAX_EM } from "../../src/constants/chat.ts";
import { formulaTree } from "../../src/lib/formula.ts";
import { styledLetters } from "../../src/lib/formula-letters.ts";
import { parseFormulaReply, parseFormulaRequest } from "../../src/lib/formula-protocol.ts";
import { isFormulaElement, partsMax } from "../../src/lib/formula-tree.ts";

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
      assert.equal(formula.attributes.displaystyle, display ? "true" : undefined);
    }
  }
  // Equations with a number stand on their own line alone.
  const equations = "\\begin{align} a &= b \\tag{1} \\\\ c &= d \\end{align}";
  assert.equal(named(formulaTree(equations, true), "mtr").length, 2);
  assert.equal(formulaTree(equations, false), null);
  assert.equal(formulaTree("x \\tag{1}", false), null);
  assert.equal(formulaTree("\\begin{pmatrix}a\\end{pmatrix} \\tag{1}", false), null);
  // KaTeX leaves the number out of its MathML in these.
  for (const [source, shown] of [
    [equations, "a=b(1)c=d"],
    ["\\begin{align*} a &= b \\\\ c &= d \\tag*{A $x^2$} \\end{align*}", "a=bc=dA x2"],
    ["\\tag{2} x = y", "x=y(2)"],
    // Wherever it is written, it stands at the end of its line.
    ["\\begin{equation}\\tag{1} E=mc^2\\end{equation}", "E=mc2(1)"],
    ["\\begin{align} \\tag{1} a &= b \\\\ \\tag{2} c &= \\frac{\\tag*{}d}{e} \\end{align}", null],
    ["\\begin{align} a \\tag{1} &= b \\\\ c &= \\frac{\\tag{2} d}{e} \\end{align}", "a=b(1)c=de(2)"],
    ["\\begin{gather} \\text{so }\\tag{1}\\text{it is} \\\\ \\tag{2}^2 x \\end{gather}", "so it is(1)2x(2)"],
    ["\\begin{align} \\begin{cases} \\tag{1} a \\\\ b \\end{cases} &= c \\end{align}", "{ab=c(1)"],
    // One that belongs to all lines stands behind all of them.
    ["\\tag{1}\\begin{aligned} a &= b \\\\ c &= d \\end{aligned}", "a=bc=d(1)"],
    ["\\begin{aligned} a &= b \\tag{1} \\\\ c &= d \\end{aligned}", "a=bc=d(1)"],
    ["\\begin{align} a \\tag{1} \\tag{2} \\end{align}", null],
  ]) {
    const formula = formulaTree(source, true);
    assert.equal(formula === null ? null : text(formula), shown, source);
  }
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
  // Letters with accents stay letters, also where KaTeX takes the dot from below one or puts two on it.
  for (const words of ["Grüße", "français", "naïf", "está aquí", "Çeşme", "Tiếng Việt", "příliš žluťoučký"]) {
    assert.equal(text(formulaTree(`\\text{${words}}`, false)), words);
  }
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
  assert.ok(elements(formulaTree(usual, false)).length <= partsMax(usual));
  assert.equal(
    formulaTree(`${"\\sqrt{".repeat(FORMULA_DEPTH_MAX + 1)}x${"}".repeat(FORMULA_DEPTH_MAX + 1)}`, false),
    null,
  );
});

test("a formula has no more characters than its length allows", () => {
  // Neighboring letters in words and neighboring digits are one element, however many they are.
  const words = `\\def\\a{${"aक".repeat(145)}}\\def\\b{${"\\a".repeat(22)}}\\text{${"\\b".repeat(21)}}`;
  const digits = `\\def\\a{${"1".repeat(100)}}${"\\a".repeat(100)}`;
  const once = `\\def\\a{${"x".repeat(200)}}\\text{\\a\\a\\a\\a}`;
  // Few enough as KaTeX writes them, but each of them becomes two.
  const bold = `\\def\\a{${"1".repeat(40)}}\\mathbf{\\a\\a\\a\\a\\a}`;
  for (const source of [words, digits, once, bold]) {
    assert.ok(source.length <= FORMULA_LENGTH_MAX);
    assert.equal(formulaTree(source, false), null, source);
    assert.equal(formulaTree(source, true), null, source);
  }
  // As long as it was typed, a formula is drawn, also if every letter becomes two characters.
  for (const source of [
    `\\text{${"aक".repeat(480)}}`,
    "1".repeat(FORMULA_LENGTH_MAX),
    `\\text{${"<".repeat(900)}}`,
    `\\mathbf{${"x".repeat(980)}}`,
    "\\def\\a{abc}\\text{\\a\\a\\a}",
    // The source, which KaTeX adds to its answer, does not count.
    `\\def\\a{${"1".repeat(100)}}\\a\\a\\a`,
  ]) {
    const formula = formulaTree(source, false);
    assert.notEqual(formula, null, source);
    assert.ok(text(formula).length <= partsMax(source), source);
  }
  assert.equal(text(formulaTree(`\\text{${"<".repeat(900)}}`, false)), "<".repeat(900));
});

test("a formula has only so many signs that grow with what they stand around", () => {
  // `count` signs of a macro within each other, `beside` times.
  const nested = (sign, count, beside) =>
    `\\def\\a#1{${sign}}\\def\\b{${"\\a{".repeat(count)}x${"}".repeat(count)}}${"\\b ".repeat(beside)}`.padEnd(980);
  for (const sign of ["\\left\\{#1\\right\\}", "\\sqrt[3]{#1}", "\\sqrt{#1}", "\\underbrace{#1}"]) {
    assert.equal(formulaTree(nested(sign, 48, 5), false), null, sign);
    assert.notEqual(formulaTree(nested(sign, 12, 5), false), null, sign);
  }
  // Beside each other as well.
  const bars = (count) => `\\def\\m{${"\\middle|".repeat(20)}}\\left|${"\\m ".repeat(count)}\\right|`.padEnd(980);
  assert.equal(formulaTree(bars(15), false), null);
  assert.notEqual(formulaTree(bars(10), false), null);
  // Everything around one counts, also what does not grow itself: here only one level in six does.
  const above = (sign, count, beside) =>
    `\\def\\a#1{${sign}}\\def\\b{${"\\a{".repeat(count)}x${"}".repeat(count)}}${"\\b".repeat(beside)}`.padEnd(
      FORMULA_LENGTH_MAX,
    );
  for (const [open, close] of [
    ["\\mathop{", "}\\limits_a"],
    ["\\underset{a}{", "}"],
    ["\\overset{a}{", "}"],
    ["\\boxed{", "}"],
    ["{", "}^2"],
  ]) {
    const sign = `${open.repeat(5)}\\left(#1\\right)${close.repeat(5)}`;
    assert.equal(formulaTree(above(sign, 3, 20), false), null, sign);
    assert.notEqual(formulaTree(above(sign, 2, 3), false), null, sign);
  }
  // One with something above or below counts twice.
  const limits = `${"\\mathop{".repeat(5)}\\left(#1\\right)${"}\\limits_a".repeat(5)}`;
  assert.equal(formulaTree(above(limits, 3, 10), false), null);
  assert.notEqual(formulaTree(above(limits, 3, 8), false), null);
  // What somebody types stays below it: brackets around fractions, binomials, roots, a matrix of roots.
  for (const source of [
    "\\left(\\frac ab\\right)+".repeat(41),
    "\\binom12".repeat(120),
    "\\sqrt2+".repeat(140),
    "\\big|".repeat(200),
    `\\begin{pmatrix}${`${"\\sqrt2&".repeat(9)}\\\\`.repeat(14)}\\end{pmatrix}`,
    `${"\\left(".repeat(16)}x${"\\right)".repeat(16)}`,
  ]) {
    assert.ok(source.length <= FORMULA_LENGTH_MAX);
    assert.notEqual(formulaTree(source, true), null, source);
  }
});

test("a sign grows only where LaTeX lets it", () => {
  // Browsers let these grow with whatever is beside them, unless they are told not to.
  for (const sign of ["\\mid", "\\parallel", "\\uparrow", "\\Updownarrow", "\\to", "("]) {
    const [mo] = named(formulaTree(`${sign} x \\frac{a}{b}`, true), "mo");
    assert.equal(mo.attributes.stretchy, "false", sign);
  }
  for (const source of [
    "\\left(x\\right)",
    "\\left\\uparrow x\\right.",
    "\\binom nk",
    "\\xrightarrow{x}",
    "\\widehat{xy}",
  ]) {
    const [mo] = named(formulaTree(source, true), "mo");
    assert.equal(mo.attributes.stretchy, "true", source);
  }
  // Browsers have space around a bar, which none has as a bracket.
  const [bar] = named(formulaTree("\\left(\\frac ab\\middle|c\\right)", true), "mo").slice(1);
  assert.deepEqual(bar.attributes, {
    fence: "true",
    stretchy: "true",
    symmetric: "true",
    lspace: "0.05em",
    rspace: "0.05em",
  });
});

// Firefox measures only the sign itself otherwise, and draws the brackets around it too short.
test("a large sign with its limits is in a row of its own", () => {
  const rowsIn = (source, display) =>
    named(formulaTree(source, display), "mrow").filter(
      ({ children }) => children.length === 1 && /^m(?:under|over|sub|sup)/u.test(children[0].name),
    ).length;
  for (const sum of [
    "\\sum_{k=1}^n",
    "\\sum_k",
    "\\prod^n",
    "\\int_0^1",
    "\\bigcup\\limits_i",
    "{\\color{red}\\sum}_k",
  ]) {
    assert.equal(rowsIn(`\\left(${sum} a_k\\right)`, true), 1, sum);
    assert.equal(rowsIn(`\\left(${sum} a_k\\right)`, false), 1, sum);
  }
  assert.equal(rowsIn("x_k^2 \\lim_{n} \\hat{y}", true), 0);
});

test("a bracket of a size of its own stands around the middle of the line", () => {
  // `\Big` is 1.8 em high. The space beside it is as high, for the browsers that let the bracket grow only upwards.
  for (const source of ["\\Bigl(x\\Bigr)", "\\Big/", "\\Big\\uparrow", "x^{\\Big]}"]) {
    const formula = formulaTree(source, true);
    const [sign] = named(formula, "mo");
    assert.deepEqual([sign.attributes.minsize, sign.attributes.maxsize], ["1.8em", "1.8em"], source);
    assert.deepEqual([sign.attributes.stretchy, sign.attributes.symmetric], ["true", "true"], source);
    const beside = elements(formula).find(({ children }) => children[0] === sign);
    assert.deepEqual(beside.children[1].attributes, { width: "0em", height: "1.15em", depth: "0.65em" }, source);
  }
});

test("slashes and the bars of a pair have no space around them, dots a thin one beside letters", () => {
  for (const source of ["a/b", "a\\backslash b", "x_{\\ldots}", "(\\ldots)", "\\lvert x\\rvert", "\\lVert x\\rVert"]) {
    for (const { attributes } of named(formulaTree(source, false), "mo")) {
      assert.deepEqual([attributes.lspace, attributes.rspace], ["0em", "0em"], source);
    }
  }
  for (const [source, left, right] of [
    ["a_1\\cdots a_n", "0.167em", "0.167em"],
    ["a+\\cdots+b", "0em", "0em"],
    ["a,\\ldots,b", "0em", "0.167em"],
    // KaTeX puts a space there itself.
    ["(a\\cdots)", "0.167em", "0em"],
    ["(n-1)\\cdots(2)", "0.167em", "0.167em"],
  ]) {
    const dots = named(formulaTree(source, false), "mo").find((mo) => /[\u2026\u22ef]/u.test(text(mo)));
    assert.deepEqual([dots.attributes.lspace, dots.attributes.rspace], [left, right], source);
  }
  // A relation keeps what a browser gives it.
  assert.equal(named(formulaTree("x\\mid y", false), "mo")[0].attributes.lspace, undefined);
});

test("the cells of a column are aligned as LaTeX does it", () => {
  const [center, right] = ["-webkit-center", "-webkit-right"];
  for (const [source, ...columns] of [
    ["\\begin{aligned}a+b&=c\\\\d&=e+f\\end{aligned}", right, "left"],
    ["\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}", center, center],
    ["\\begin{array}{lcr}a&b&c\\end{array}", "left", center, right],
    ["\\begin{gathered}a+b\\\\c\\end{gathered}", center],
    ["\\begin{cases}a&b\\\\c&d\\end{cases}", "left", "left"],
    ["a+b \\\\ c", center],
  ]) {
    for (const row of named(formulaTree(source, true), "mtr")) {
      assert.deepEqual(
        row.children.map(({ style }) => style.textAlign),
        columns,
        source,
      );
    }
  }
  // Within a text, a new line begins at the left.
  assert.equal(named(formulaTree("a+b \\\\ c", false), "mtd")[0].style.textAlign, "left");
});

test("the bars beside a part are lines as high as it is", () => {
  // The elements with a line to their left or right.
  const bars = (source) =>
    elements(formulaTree(source, true)).flatMap(({ style }) => {
      const sides = [style.borderLeft, style.borderRight].map((line) => (line === undefined ? "." : "|"));
      return sides.includes("|") ? [sides.join("x")] : [];
    });
  for (const [source, ...lines] of [
    ["\\left|\\frac12\\right|", "|x|"],
    ["\\left.\\frac x2\\right|_0^1", ".x|"],
    ["\\left|x\\right.", "|x."],
    ["\\left\\lvert x\\right)", "|x."],
    ["\\begin{vmatrix}a&b\\end{vmatrix}", "|x|"],
    ["\\left|\\left|x\\right|\\right|", "|x|", "|x|"],
    // Two lines are two elements.
    ["\\left\\|x\\right\\|", "|x|", "|x|"],
    ["\\begin{Vmatrix}a&b\\end{Vmatrix}", "|x|", "|x|"],
    ["\\left|x\\right\\|", "|x|", ".x|"],
    // One of a size of its own stands alone, also with an index.
    ["\\bigl|x\\bigr\\|", "|x.", "|x.", "|x."],
    ["f\\Big|_{x=0}", "|x."],
    // Letters, relations and one in the middle are characters.
    ["|x|"],
    ["\\lvert x\\rvert"],
    ["x\\mid y"],
    ["\\left(x\\middle|y\\right)"],
  ]) {
    assert.deepEqual(bars(source), lines, source);
  }
  // The character stays where it was, for whoever hears or copies the formula, too small to see.
  for (const [source, copied] of [
    ["\\left|x\\right|", "∣x∣"],
    ["\\left\\|x\\right\\|", "∥x∥"],
  ]) {
    const formula = formulaTree(source, true);
    assert.equal(text(formula), copied);
    const hidden = named(formula, "mpadded");
    assert.equal(hidden.length, 2);
    for (const bar of hidden) {
      assert.deepEqual(bar.attributes, { width: "0.167em", height: "0.75em", depth: "0.25em" });
      assert.equal(bar.children[0].attributes.stretchy, "false");
      assert.equal(bar.children[0].style.color, "transparent");
    }
  }
  // `\Big` is 1.8 em high, around the middle of the line.
  const [big] = named(formulaTree("\\Big|", true), "mpadded");
  assert.deepEqual(big.attributes, { width: "0.167em", height: "1.15em", depth: "0.65em" });
});

test("only the end of a text in italics has room for its last letter", () => {
  const room = (source) =>
    named(formulaTree(source, true), "mtext").map(({ children, style }) => [children[0], style.paddingRight]);
  assert.deepEqual(room("\\textit{Größe}+x"), [
    ["Gr", undefined],
    ["ö", undefined],
    ["ße", "0.15em"],
  ]);
  assert.deepEqual(room("\\textit{f}"), [["f", "0.15em"]]);
  assert.deepEqual(room("\\text{f}"), [["f", undefined]]);
});

test("an accent stands in a box of its own, right above its letter", () => {
  const above = (source) => {
    const [accent] = named(formulaTree(source, true), "mover");
    return accent.children[1];
  };
  for (const [source, sign] of [
    ["\\hat{H}", "ˆ"],
    ["\\check{C}", "ˇ"],
    ["\\tilde{X}", "˜"],
    ["\\bar{x}", "ˉ"],
    ["\\dot{x}", "˙"],
    ["\\ddot{x}", "¨"],
    ["\\breve{x}", "˘"],
    ["\\acute{x}", "ˊ"],
    ["\\grave{x}", "ˋ"],
    ["\\mathring{A}", "˚"],
    ["\\hat{AB}", "ˆ"],
    // Above one letter the wide ones are the same.
    ["\\widehat{x}", "ˆ"],
    ["\\widetilde{x}", "˜"],
    ["\\vec{v}", "→"],
  ]) {
    const box = above(source);
    assert.equal(box.name, "mpadded", source);
    assert.deepEqual(Object.keys(box.attributes).sort(), ["depth", "height", "voffset"], source);
    assert.equal(text(box), sign, source);
    // It neither grows nor has space beside it.
    assert.deepEqual(box.children[0].attributes, { stretchy: "false", lspace: "0em", rspace: "0em" }, source);
  }
  // One that grows with its letters is the browser's, with a gap below it.
  for (const [source, sign] of [
    ["\\widehat{ab}", "ˆ"],
    ["\\widetilde{ab}", "~"],
    ["\\overrightarrow{AB}", "→"],
    ["\\overbrace{ab}", "⏞"],
  ]) {
    const [accent] = named(formulaTree(source, true), "mover");
    assert.deepEqual([accent.children[0].name, accent.children[0].style], ["mrow", { paddingTop: "0.1em" }], source);
    assert.deepEqual([accent.children[1].name, text(accent.children[1])], ["mo", sign], source);
  }
  assert.deepEqual(named(formulaTree("\\underbrace{ab}", true), "munder")[0].children[0].style, {
    paddingBottom: "0.1em",
  });
  // A line is one, also where KaTeX knows no character for it.
  for (const [source, side] of [
    ["\\overline{f}", "borderTop"],
    ["\\overlinesegment{f}", "borderTop"],
    ["\\underline{f}", "borderBottom"],
    ["\\underlinesegment{f}", "borderBottom"],
  ]) {
    const formula = formulaTree(source, true);
    assert.equal(text(formula), "f", source);
    assert.ok(
      elements(formula).some(({ style }) => side in style),
      source,
    );
  }
});

test("a formula has only so many fractions in each other's numerators", () => {
  const above = (count, open = "\\frac{", close = "}{y}") => `${open.repeat(count)}x${close.repeat(count)}`;
  // Whatever is between them, and whatever command makes them.
  for (const [open, close] of [
    ["\\frac{", "}{y}"],
    ["\\sqrt{\\frac{", "}{y}}"],
    ["\\dfrac{y}{\\tfrac{", "}{y}}"],
    ["{", "\\atop y}"],
    ["\\left(\\frac{", "}{y}\\right)"],
  ]) {
    assert.notEqual(formulaTree(above(8, open, close), false), null, open);
    assert.equal(formulaTree(above(16, open, close), false), null, open);
  }
  // Many such towers beside each other count together.
  const towers = `\\def\\a{${above(9)}}`;
  assert.notEqual(formulaTree(`${towers}\\a`, false), null);
  assert.equal(formulaTree(`${towers}${"\\a".repeat(12)}`, false), null);
  // A proof has its premises above the line, a continued fraction the rest of it below.
  assert.equal(named(formulaTree(above(10, "\\dfrac{", "}{B}"), true), "mfrac").length, 10);
  assert.equal(named(formulaTree(above(20, "\\cfrac{1}{1+", "}"), true), "mfrac").length, 20);
  assert.equal(named(formulaTree("\\frac{a}{b}+".repeat(40), true), "mfrac").length, 40);
});

test("an operator or a letter that KaTeX makes of other parts shows all of them", () => {
  for (const [source, reads] of [
    ["a\\overset{!}{=}b", "a=!b"],
    ["a\\stackrel{f}{\\to}b", "a→fb"],
    ["\\underset{x\\in X}{\\max}f", "max\u2061x∈Xf"],
    ["\\overset{\\circ}{A}", "A∘"],
    ["7\\bmod3", "7mod3"],
    ["a\\coloneqq b", "a≔b"],
    ["a\\mathbin{xy}b", "axyb"],
    ["a\\mathrel{\\overset{!}{=}}b", "a=!b"],
    ["\\bm{=}\\dddot{x}", "=x..."],
    ["a\\plim_n b", "aplim\u2061nb"],
    ["\\mathop{\\sum\\sum}_i x", "∑∑ix"],
    ["\\ulcorner a\\urcorner", "⌜a⌝"],
    ["\\overline{\\overset{!}{=}}", "=!"],
  ]) {
    assert.equal(text(formulaTree(source, true)).replaceAll(/\s/gu, ""), reads, source);
  }
  const gaps = (source) => named(formulaTree(source, false), "mspace").map(({ attributes }) => attributes.width);
  // The space of a relation, the one KaTeX asks for, and none where nothing stands beside it.
  assert.deepEqual(gaps("a\\overset{!}{=}b"), ["0.278em", "0.278em"]);
  assert.deepEqual(gaps("\\overset{!}{=}b"), ["0.278em"]);
  assert.deepEqual(gaps("a\\overset{f}{+}b"), ["0.22em", "0.22em"]);
  assert.deepEqual(gaps("a\\mathop{xy}b"), ["0.167em", "0.167em"]);
  assert.deepEqual(gaps("a\\plim b"), ["0.167em", "0.167em"]);
  assert.deepEqual(gaps("\\ulcorner a\\urcorner"), []);
  assert.deepEqual(gaps("\\overset{\\circ}{A}B"), []);
  // Nothing shows: no space of a relation either.
  assert.deepEqual(gaps("a\\mathrel{\\mkern3mu}b\\mathrel{\\kern0.4em}c"), ["0.4em"]);
  // An index, a limit or a color belongs to the operator.
  assert.deepEqual(gaps("a\\stackrel{d}{=}_n b"), ["0.278em", "0.278em"]);
  assert.deepEqual(gaps("a\\mathop{xy}_n b"), ["0.167em", "0.167em"]);
  assert.deepEqual(gaps("a\\textcolor{red}{\\overset{!}{=}}b"), ["0.278em", "0.278em"]);
  // Below an accent it is a letter like any other.
  assert.deepEqual(gaps("a\\hat{\\overset{!}{=}}b"), []);
});

test("an operator has its space once, and none within a sign made of several", () => {
  const spaces = (source) =>
    named(formulaTree(source, false), "mo").map(({ attributes: { lspace, rspace }, children }) => [
      children[0],
      lspace,
      rspace,
    ]);
  // The space around the whole is an element: the operators at its edges have none.
  assert.deepEqual(spaces("a\\mathrel{\\perp\\perp}b"), [
    ["⊥", "0em", undefined],
    ["⊥", undefined, "0em"],
  ]);
  assert.deepEqual(spaces("a\\mathrel{\\sim_n}b"), [["∼", "0em", "0em"]]);
  assert.deepEqual(spaces("a\\overset{f}{=}b"), [["=", "0em", "0em"]]);
  // Below an accent it is a letter, and has none.
  assert.deepEqual(spaces("a\\hat{=}b"), [
    ["=", "0em", "0em"],
    ["ˆ", "0em", "0em"],
  ]);
  // What stands alone keeps that of the browser, and `:=` is one sign.
  assert.deepEqual(spaces("a=b"), [["=", undefined, undefined]]);
  assert.deepEqual(spaces("a:b"), [[":", undefined, undefined]]);
  assert.deepEqual(spaces("a:=b"), [
    [":", "0.278em", "0em"],
    ["=", "0em", undefined],
  ]);
  assert.deepEqual(spaces("a\\mathrel{:=}b"), [
    [":", "0em", "0em"],
    ["=", "0em", "0em"],
  ]);
});

test("a negative space moves what follows it closer", () => {
  const moved = (source) =>
    named(formulaTree(source, false), "mspace").map(({ attributes, style }) => [attributes.width, style.marginLeft]);
  assert.deepEqual(moved("f\\!(x)"), [[undefined, "-0.167em"]]);
  assert.deepEqual(moved("a\\negmedspace b\\negthickspace c"), [
    [undefined, "-0.222em"],
    [undefined, "-0.278em"],
  ]);
  assert.deepEqual(moved("a\\kern-0.3em b\\kern0.3em c"), [
    [undefined, "-0.3em"],
    ["0.3em", undefined],
  ]);
  assert.deepEqual(moved("X\\perp\\!\\!\\!\\perp Y"), Array(3).fill([undefined, "-0.167em"]));
  // No further than half an em, however many there are, and nothing at an edge: the page cuts off what stands outside.
  assert.deepEqual(moved("a\\hspace{-5em}b\\hspace{-5em}c"), Array(2).fill([undefined, "-0.5em"]));
  assert.deepEqual(moved("a\\kern-0.4em\\kern-0.4em\\!b"), [
    [undefined, "-0.4em"],
    [undefined, "-0.1em"],
  ]);
  for (const source of [
    "\\!a",
    "a\\!",
    "\\hspace{-5em}a",
    "{\\!a}",
    "a\\!{}",
    "\\mathrel{\\!=}",
    "\\sqrt{a\\!}",
    "\\!\\!",
  ]) {
    assert.deepEqual(moved(source), [], source);
  }
  assert.deepEqual(moved("a\\,\\!"), []);
  assert.deepEqual(moved("a^{\\!}"), [["0em", undefined]]);
  assert.equal(moved("\\!\\begin{aligned}a&=b\\end{aligned}").length, 0);
  assert.equal(text(formulaTree("f\\!(x)", false)), "f(x)");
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
