import katex from "katex";
import { FORMULA_DEPTH_MAX, FORMULA_EXPANSIONS_MAX, FORMULA_SIZE_MAX_EM } from "../constants/chat.ts";
import { styledLetters } from "./formula-letters.ts";
import { elementsMax, type FormulaElement, type FormulaNode, type FormulaStyle } from "./formula-tree.ts";

// A formula in LaTeX as the elements that draw it (specification 3.7). KaTeX reads it and answers with MathML as a
// text. That text never reaches the page: this module takes it apart, keeps the elements and attributes it knows, and
// translates what the browsers' MathML does not have (letters in other styles, frames, the columns of a matrix).
// Runs in the worker (src/lib/formula-worker.ts): some formulas take arbitrarily long.

// What KaTeX answers with, before it is translated.
interface MathNode {
  name: string;
  attributes: Readonly<Record<string, string>>;
  children: (MathNode | string)[];
}

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", gt: ">", lt: "<", quot: '"', "#x27": "'" };
const unescaped = (text: string): string => text.replaceAll(/&(#?\w+);/gu, (all, name) => ENTITIES[name] ?? all);

// Takes KaTeX's MathML apart. null: more elements or deeper than a formula may be.
function mathNodes(markup: string, most: number): MathNode | null {
  const root: MathNode = { name: "", attributes: {}, children: [] };
  const open = [root];
  let count = 0;
  for (const [, closing, name, attributes = "", empty, text] of markup.matchAll(
    /<(\/?)([a-z]+)((?: [a-zA-Z:-]+ ?="[^"]*")*)(\/?)>|([^<]+)/gu,
  )) {
    const parent = open.at(-1);
    if (parent === undefined) {
      return null;
    }
    if (text !== undefined) {
      parent.children.push(unescaped(text));
    } else if (closing === "/") {
      open.pop();
    } else {
      const node: MathNode = {
        name: name ?? "",
        attributes: Object.fromEntries(
          Array.from(attributes.matchAll(/([a-zA-Z:-]+) ?="([^"]*)"/gu), ([, key = "", value = ""]) => [
            key,
            unescaped(value),
          ]),
        ),
        children: [],
      };
      count += 1;
      if (count > most || open.length > FORMULA_DEPTH_MAX) {
        return null;
      }
      parent.children.push(node);
      if (empty !== "/") {
        open.push(node);
      }
    }
  }
  return root;
}

// KaTeX colors a command red that it does not trust (`\href`, `\includegraphics`, `\htmlClass`) and leaves out the rest.
// No formula can ask for this color itself.
const REFUSED = "refused";

const isElement = (node: MathNode | string): node is MathNode => typeof node !== "string";

function isRefused(node: MathNode): boolean {
  return node.attributes.mathcolor === REFUSED || node.children.some((child) => isElement(child) && isRefused(child));
}

const EM: Readonly<Record<string, number>> = { em: 1, ex: 0.45, pt: 0.1, px: 1 / 15, mu: 1 / 18 };

// A length in em, no longer than one may be; null for what is none (`+0.6em`, `-1width`, `100%`).
function length(value: string | undefined): number | null {
  const [, size, unit = ""] = /^(-?[\d.]+)(em|ex|pt|px|mu)$/u.exec(value ?? "") ?? [];
  const em = Number(size) * (EM[unit] ?? 0);
  return size === undefined || Number.isNaN(em)
    ? null
    : Math.min(Math.max(em, -FORMULA_SIZE_MAX_EM), FORMULA_SIZE_MAX_EM);
}

const inEm = (value: number): string => `${Number(value.toFixed(3))}em`;

// The attributes that keep their meaning in every browser, with the values they may have.
const FLAG = /^(?:true|false)$/u;
const FLAGS: Readonly<Record<string, RegExp>> = {
  accent: FLAG,
  accentunder: FLAG,
  displaystyle: FLAG,
  fence: FLAG,
  largeop: FLAG,
  movablelimits: FLAG,
  scriptlevel: /^[0-2]$/u,
  separator: FLAG,
  stretchy: FLAG,
};
const LENGTHS = ["depth", "height", "linethickness", "lspace", "maxsize", "minsize", "rspace", "voffset", "width"];

function keptAttributes({ attributes }: MathNode): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(attributes)) {
    if (FLAGS[name]?.test(value) === true) {
      kept[name] = value;
    } else if (LENGTHS.includes(name)) {
      const size = length(value);
      if (size !== null) {
        kept[name] = inEm(size);
      }
    }
  }
  return kept;
}

const element = (
  name: string,
  children: FormulaNode[],
  attributes: Record<string, string> = {},
  style: FormulaStyle = {},
): FormulaElement => ({ name, attributes, style, children });

const RULE = "0.06em solid";
const space = (width: number): FormulaElement => element("mspace", [], { width: inEm(width) });

// The elements that hold text, with their style: letters and digits as characters of their own, words as text whose
// font says it.
const WORDS: readonly [part: RegExp, style: FormulaStyle][] = [
  [/bold/u, { fontWeight: "bold" }],
  [/italic/u, { fontStyle: "italic" }],
  [/sans-serif/u, { fontFamily: "var(--font-sans)" }],
  [/monospace/u, { fontFamily: "var(--font-mono)" }],
];

function textElement(node: MathNode): FormulaElement {
  const text = node.children.filter((child) => typeof child === "string").join("");
  const variant = node.attributes.mathvariant ?? "";
  if (node.name === "mi" || node.name === "mn") {
    return variant === "normal"
      ? element(node.name, [text], { mathvariant: "normal" })
      : element(node.name, [styledLetters(text, variant)]);
  }
  const style = Object.assign({}, ...WORDS.filter(([part]) => part.test(variant)).map(([, look]) => look));
  return element(node.name, [text], keptAttributes(node), style);
}

// What a frame around a part looks like, by the name MathML has for it.
const ENCLOSED: Readonly<Record<string, FormulaStyle>> = {
  actuarial: { borderTop: RULE, borderRight: RULE, paddingRight: "0.15em" },
  bottom: { borderBottom: RULE },
  box: { border: RULE, padding: "0.25em" },
  left: { borderLeft: RULE, paddingLeft: "0.3em" },
  phasorangle: { borderBottom: RULE, borderLeft: RULE, paddingLeft: "0.15em" },
  right: { borderRight: RULE, paddingRight: "0.3em" },
  top: { borderTop: RULE },
};
// Lines through a part, drawn by src/globals.css.
const STRIKES: Readonly<Record<string, string>> = {
  downdiagonalstrike: "down",
  horizontalstrike: "across",
  updiagonalstrike: "up",
};

function enclosed(node: MathNode, size: number): FormulaElement {
  const names = node.attributes.notation?.split(" ") ?? [];
  const strikes = names.flatMap((name) => STRIKES[name] ?? []);
  return element(
    "mrow",
    content(node, size),
    strikes.length > 0 ? { "data-strike": strikes.join(" ") } : {},
    Object.assign({}, ...names.map((name) => ENCLOSED[name] ?? {})),
  );
}

// One value per column or row of a table; the last one holds for all that follow.
const listed = (attribute: string | undefined, at: number): string | undefined => {
  const values = attribute?.split(" ") ?? [];
  return values[Math.min(at, values.length - 1)];
};
const LINES: Readonly<Record<string, string>> = { solid: RULE, dashed: "0.06em dashed" };
// Chromium aligns the elements in a cell only by the older names; the other browsers know them too.
const ALIGNED: Readonly<Record<string, string>> = { left: "left", right: "-webkit-right" };

// Two lines at the same place, `||`, are one here.
function tableElement(node: MathNode, size: number): FormulaElement {
  const { columnalign, columnlines, columnspacing, rowlines, rowspacing } = node.attributes;
  const between = (length(rowspacing) ?? 0) / 2 + 0.12;
  const rows = node.children.filter(isElement).map((row, rowIndex, all) => {
    // The empty cells that push the number of an equation (`\tag`) to the edge.
    const cells = row.children.filter(isElement).filter((cell) => cell.attributes.class !== "mtr-glue");
    return element(
      "mtr",
      cells.map((cell, index) => {
        const isNumber = cell.attributes.class === "mml-eqn-num";
        const line = LINES[listed(columnlines, index) ?? ""];
        const below = LINES[listed(rowlines, rowIndex) ?? ""];
        const gap = (at: number) => (length(listed(columnspacing, at)) ?? 0.8) / 2;
        const isLast = index === cells.length - 1;
        return element(
          "mtd",
          content(cell, size),
          {},
          {
            textAlign: ALIGNED[listed(columnalign, index) ?? ""] ?? "center",
            paddingTop: inEm(between),
            paddingBottom: inEm(between),
            paddingLeft: isNumber ? "2em" : index === 0 ? "0" : inEm(gap(index - 1)),
            paddingRight: isLast ? "0" : inEm(gap(index)),
            ...(line !== undefined && !isLast ? { borderRight: line } : {}),
            ...(below !== undefined && rowIndex < all.length - 1 ? { borderBottom: below } : {}),
          },
        );
      }),
    );
  });
  const { scriptlevel } = keptAttributes(node);
  return element("mtable", rows, scriptlevel === undefined ? {} : { scriptlevel }, { borderSpacing: "0" });
}

// `\\` outside a matrix begins a new line, which MathML does not do itself.
const isNewLine = (node: MathNode | string): boolean =>
  isElement(node) && node.name === "mspace" && node.attributes.linebreak === "newline";

// What stands on each line. A size or a style goes on over the lines after it (`\large a \\ b`): each gets its own.
function brokenAt(children: MathNode["children"]): MathNode["children"][] {
  const lines: MathNode["children"][] = [[]];
  for (const child of children) {
    if (isNewLine(child)) {
      lines.push([]);
      continue;
    }
    const parts =
      isElement(child) && child.name === "mstyle"
        ? brokenAt(child.children).map((line) => (line.length === 0 ? [] : [{ ...child, children: line }]))
        : [[child]];
    lines.at(-1)?.push(...(parts[0] ?? []));
    lines.push(...parts.slice(1));
  }
  return lines;
}

function linesOf(row: MathNode, size: number, display: boolean): FormulaElement[] {
  const lines = brokenAt(row.children);
  if (lines.length === 1) {
    return [element("mrow", content(row, size))];
  }
  const look = { displaystyle: String(display), scriptlevel: "0" };
  const cell = { textAlign: display ? "center" : "left", padding: "0.12em 0" };
  const rows = lines
    .filter((line) => line.length > 0)
    .map((line) =>
      element("mtr", [element("mtd", [element("mstyle", content({ ...row, children: line }, size), look)], {}, cell)]),
    );
  return [element("mtable", rows, {}, { borderSpacing: "0" })];
}

const PLAIN = new Set([
  "mfrac",
  "mover",
  "mphantom",
  "mroot",
  "mrow",
  "mspace",
  "msqrt",
  "mstyle",
  "msub",
  "msubsup",
  "msup",
  "munder",
  "munderover",
]);

// The line above or below a part (`\overline`): browsers put the character KaTeX uses for it far away from the part.
const BAR = "\u203e";

// The accents that KaTeX puts above a letter in words, by the character it uses for each.
const ACCENTS: Readonly<Record<string, string>> = {
  "\u02ca": "\u0301",
  "\u02cb": "\u0300",
  "\u02c6": "\u0302",
  "\u02dc": "\u0303",
  "\u02c9": "\u0304",
  "\u02d8": "\u0306",
  "\u02d9": "\u0307",
  "\u00a8": "\u0308",
  "\u02da": "\u030a",
  "\u02dd": "\u030b",
  "\u02c7": "\u030c",
};

// A letter of a word with its accent (`\text{Grüße}`), which KaTeX takes apart into two elements; null for anything
// else.
function accentedLetter({ children: [base, sign] }: MathNode): string | null {
  if (base === undefined || !isElement(base) || base.name !== "mtext" || sign === undefined || !isElement(sign)) {
    return null;
  }
  const accent = ACCENTS[String(sign.children[0])];
  const letter = `${base.children[0]}${accent}`.normalize("NFC");
  return accent !== undefined && Array.from(letter).length === 1 ? letter : null;
}

function translated(node: MathNode, size: number): FormulaElement {
  const { attributes, name } = node;
  switch (name) {
    case "mi":
    case "mn":
    case "mo":
    case "mtext":
      return textElement(node);
    case "mtable":
      return tableElement(node, size);
    case "menclose":
      return enclosed(node, size);
    case "mpadded": {
      const inside = content(node, size);
      const [only] = node.children;
      if (only !== undefined && isElement(only) && only.attributes.mathbackground !== undefined) {
        // A `\rule`: WebKit does not draw one inside of what moves it up or down.
        return element("mrow", inside);
      }
      if (attributes.style?.startsWith("border") === true) {
        return element("mrow", inside, {}, ENCLOSED.box);
      }
      if (attributes.width?.startsWith("+") === true) {
        // The room beside the text on an arrow.
        const room = space(length(attributes.lspace) ?? 0);
        return element("mrow", [room, ...inside, room]);
      }
      // What begins to the left of its place (`\llap`) stands in its place.
      return attributes.lspace?.endsWith("width") === true
        ? element("mrow", inside)
        : element("mpadded", inside, keptAttributes(node));
    }
    case "mover":
    case "munder": {
      const [part, sign] = node.children;
      const letter = accentedLetter(node);
      if (letter !== null) {
        return element("mtext", [letter]);
      }
      if (part !== undefined && isElement(part) && sign !== undefined && isElement(sign) && sign.children[0] === BAR) {
        const line =
          name === "mover" ? { borderTop: RULE, paddingTop: "0.1em" } : { borderBottom: RULE, paddingBottom: "0.1em" };
        return element("mrow", [translated(part, size)], {}, line);
      }
      break;
    }
    case "mstyle": {
      // `\Large` says a size compared to the text, and MathML one compared to what stands around it.
      const own = length(attributes.mathsize);
      if (own !== null && own > 0) {
        return element("mstyle", content(node, own), keptAttributes(node), { fontSize: inEm(own / size) });
      }
      if (attributes.style?.startsWith("text-shadow") === true) {
        return element("mstyle", content(node, size), keptAttributes(node), { fontWeight: "bold" });
      }
      break;
    }
    case "mspace":
      if (attributes.mathbackground !== undefined) {
        return element("mspace", [], keptAttributes(node), { backgroundColor: "currentColor" });
      }
      break;
  }
  return PLAIN.has(name)
    ? element(name, content(node, size), keptAttributes(node))
    : element("mrow", content(node, size));
}

// Between the name of a function and what it is applied to (`\sin x`) stands an operator nobody sees.
const APPLIED = "\u2061";
const OPENING = /^[([{|\u27e8]$/u;

function content(node: MathNode, size: number): FormulaElement[] {
  const parts = node.children.filter(isElement);
  return parts.map((part, index) => {
    if (part.name !== "mo" || part.children[0] !== APPLIED) {
      return translated(part, size);
    }
    // A gap follows it as after an operator, none before a bracket. Browsers do not agree on that themselves.
    const next = parts[index + 1];
    const gap = next === undefined || (next.name === "mo" && OPENING.test(String(next.children[0]))) ? 0 : 1 / 6;
    return element("mo", [APPLIED], { lspace: "0em", rspace: inEm(gap) });
  });
}

function countOf(nodes: readonly FormulaNode[]): number {
  return nodes.reduce((sum, node) => (typeof node === "string" ? sum : sum + 1 + countOf(node.children)), 0);
}

// The formula as elements; null if it cannot be read or would be too large. `display`: it stands on its own line.
export function formulaTree(source: string, display: boolean): FormulaElement | null {
  let markup: string;
  try {
    markup = katex.renderToString(source, {
      output: "mathml",
      displayMode: display,
      throwOnError: true,
      strict: "ignore",
      trust: false,
      errorColor: REFUSED,
      maxExpand: FORMULA_EXPANSIONS_MAX,
      maxSize: FORMULA_SIZE_MAX_EM,
    });
  } catch {
    // Not only what KaTeX refuses: it works recursively and fails on thousands of nested parts itself.
    return null;
  }
  // span > math > semantics > the formula, and next to it the LaTeX it was made of.
  let formula = mathNodes(markup, elementsMax(source));
  for (let step = 0; step < 4 && formula !== null; step += 1) {
    formula = formula.children.find(isElement) ?? null;
  }
  if (formula === null || formula.children.length === 0 || isRefused(formula)) {
    return null;
  }
  const drawn = formula.name === "mrow" ? linesOf(formula, 1, display) : [translated(formula, 1)];
  // Counted once more: sizes within each other over many lines become one of each for every line.
  if (countOf(drawn) > elementsMax(source)) {
    return null;
  }
  return element("math", drawn, display ? { display: "block" } : {});
}
