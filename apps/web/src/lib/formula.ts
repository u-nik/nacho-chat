import katex from "katex";
import {
  FORMULA_DEPTH_MAX,
  FORMULA_EXPANSIONS_MAX,
  FORMULA_GROWING_PARTS,
  FORMULA_SIZE_MAX_EM,
  FORMULA_VISITS_PER_PART,
} from "../constants/chat.ts";
import { styledLetters } from "./formula-letters.ts";
import { type FormulaElement, type FormulaNode, type FormulaStyle, partsMax } from "./formula-tree.ts";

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

// Takes KaTeX's MathML apart. null: more elements, more characters or deeper than a formula may be.
function mathNodes(markup: string, most: number): MathNode | null {
  const root: MathNode = { name: "", attributes: {}, children: [] };
  const open = [root];
  let count = 0;
  let characters = 0;
  for (const [, closing, name, attributes = "", empty, text] of markup.matchAll(
    /<(\/?)([a-z]+)((?: [a-zA-Z:-]+ ?="[^"]*")*)(\/?)>|([^<]+)/gu,
  )) {
    const parent = open.at(-1);
    if (parent === undefined) {
      return null;
    }
    if (text !== undefined) {
      // The LaTeX itself stands in there as well, and nobody sees it.
      if (parent.name !== "annotation") {
        const shown = unescaped(text);
        characters += shown.length;
        if (characters > most) {
          return null;
        }
        parent.children.push(shown);
      }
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

// The size a bracket has of itself (`\Big(`). The arrow of `\xrightarrow` has a least width there, and no greatest.
const ownSize = ({ attributes }: MathNode): number | null =>
  attributes.maxsize === undefined ? null : length(attributes.minsize);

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
// Browsers know no negative width (`\!`): what follows moves back by the margin.
const space = (width: number): FormulaElement =>
  width < 0 ? element("mspace", [], {}, { marginLeft: inEm(width) }) : element("mspace", [], { width: inEm(width) });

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

// Dots and slashes, which some browsers give the space of a relation.
const TIGHT = /^[/\\\u2026\u22ee-\u22f1]$/u;

// An operator beside other parts. Browsers let some signs grow by themselves (`\uparrow`), and others not even as a
// bracket (`\right|`); in LaTeX exactly the brackets grow, with hardly any space around them. The brackets that do not
// (`\lvert`) are those KaTeX says it of.
function operatorElement(node: MathNode): FormulaElement {
  const drawn = textElement(node);
  const { fence, stretchy } = drawn.attributes;
  const grows = fence === "true" || ownSize(node) !== null;
  const beside = fence === "true" ? "0.05em" : stretchy === "false" || TIGHT.test(textOf(node)) ? "0em" : null;
  return {
    ...drawn,
    attributes: {
      ...(grows ? { stretchy: "true", symmetric: "true" } : { stretchy: "false" }),
      ...(beside === null ? {} : { lspace: beside, rspace: beside }),
      ...drawn.attributes,
    },
  };
}

// KaTeX puts other parts into an operator or a letter (`\overset{!}{=}`, `\bmod`, `\bm{xy}`), where browsers draw only
// text.
const isComposed = ({ name, children }: MathNode): boolean =>
  (name === "mi" || name === "mn" || name === "mo" || name === "mtext") && children.some(isElement);

const textOf = (node: MathNode | string): string => (isElement(node) ? node.children.map(textOf).join("") : node);

// The parts of these stand above, below or behind each other, not in a row.
const SCRIPTS = new Set(["mover", "msub", "msubsup", "msup", "munder", "munderover"]);
const inRow = ({ name }: MathNode): boolean => !SCRIPTS.has(name) && name !== "mfrac" && name !== "mroot";

// A large sign (`\sum`, `\prod`, `\int`), alone or with its limits.
const LARGE = /^[\u220f-\u2211\u222b-\u2233\u22c0-\u22c3\u2a00-\u2a0c]+$/u;

// The space beside such an operator if KaTeX does not say it: none at a corner (`\ulcorner`) and where nothing shows
// (`\mathrel{\mkern-3mu}`), little at a name or a large sign (`\mathop{ab}`, `\plim`, `\mathop{\sum\sum}`), and that of
// a relation at everything else.
function spaceBeside(node: MathNode): number {
  const text = textOf(node);
  if (node.name !== "mo" || /^[\s\u2063\u231c-\u231f]*$/u.test(text)) {
    return 0;
  }
  return /^\p{L}+\u2061?$/u.test(text) || LARGE.test(text) ? 1 / 6 : 5 / 18;
}

const hasAccent = ({ attributes }: MathNode): boolean =>
  attributes.accent === "true" || attributes.accentunder === "true";

// KaTeX writes the negative spaces that have a name as characters, which would make room.
const NEGATIVE: Readonly<Record<string, number>> = {
  "\u200a\u2063": -1 / 18,
  "\u2009\u2063": -3 / 18,
  "\u205f\u2063": -4 / 18,
  "\u2005\u2063": -5 / 18,
};
// This far they move what follows them, in em (`\!\!\!`): the page shows a formula only within its own width.
const BACK_MAX = 0.5;

// How far a negative space moves back; undefined for everything else.
function backOf(node: MathNode): number | undefined {
  if (node.name === "mspace") {
    return node.attributes.width?.startsWith("-") === true ? -(length(node.attributes.width) ?? 0) : undefined;
  }
  const named = node.name === "mtext" ? NEGATIVE[textOf(node)] : undefined;
  return named === undefined ? undefined : -named;
}

// Whether a part of a row shows nothing.
const isBlank = (node: MathNode | string): boolean =>
  isElement(node)
    ? ["mrow", "mstyle", "mtext"].includes(node.name)
      ? node.children.every(isBlank)
      : node.name === "mspace" && node.attributes.mathbackground === undefined
    : /^[\s\u2063]*$/u.test(node);

// For each negative space of a row how far it moves back, undefined for the other parts. At an edge it would only take
// something of the first or the last sign away.
function backIn(parts: readonly MathNode[]): (number | undefined)[] {
  const first = parts.findIndex((part) => !isBlank(part));
  const last = parts.findLastIndex((part) => !isBlank(part));
  let left = BACK_MAX;
  return parts.map((part, index) => {
    const back = backOf(part);
    if (back === undefined) {
      left = isBlank(part) ? left : BACK_MAX;
      return undefined;
    }
    const moved = index > first && index < last ? Math.min(back, left) : 0;
    left -= moved;
    return moved;
  });
}

// The part whose space holds for the whole: an operator with an index, a limit or a color is still one, below an accent
// it is a letter.
function carrierOf(node: MathNode): MathNode | null {
  const [first, ...others] = node.children.filter(isElement);
  return first !== undefined &&
    (node.name === "mstyle" ? others.length === 0 : SCRIPTS.has(node.name) && !hasAccent(node))
    ? first
    : null;
}

function isLarge(node: MathNode): boolean {
  const carrier = carrierOf(node);
  return node.name === "mo" ? LARGE.test(textOf(node)) : carrier !== null && isLarge(carrier);
}

function composedIn(node: MathNode): MathNode | null {
  if (isComposed(node)) {
    return node;
  }
  const carrier = carrierOf(node);
  return carrier === null ? null : composedIn(carrier);
}

// A part at the edge of such an operator, without the space a browser would put there: it is around the whole.
function withoutSpace(node: MathNode, side: "lspace" | "rspace"): MathNode {
  if (isComposed(node)) {
    return node;
  }
  if (node.name === "mo") {
    return { ...node, attributes: { ...node.attributes, [side]: "0em" } };
  }
  const carrier = carrierOf(node);
  return carrier === null
    ? node
    : { ...node, children: node.children.map((child) => (child === carrier ? withoutSpace(carrier, side) : child)) };
}

// The relations of a keyboard are one sign beside each other (`:=`, `==`): browsers would put them apart.
const TYPED = /^[:<=>]$/u;
const isTyped = (node: MathNode | undefined): boolean => node?.name === "mo" && TYPED.test(String(node.children[0]));

// Dots in a row have a thin space beside a letter, a number and what is in brackets, and before a comma; none beside an
// operator and at the edge of a bracket.
const DOTS = /^[\u2026\u22ef\u22f1]$/u;
const BEFORE_DOTS = /^[)\]}\u27e9]$/u;
const AFTER_DOTS = /^[([{\u27e8,]$/u;
function withDots(part: MathNode, index: number, all: readonly MathNode[]): MathNode {
  if (part.name !== "mo" || !DOTS.test(textOf(part))) {
    return part;
  }
  const beside = (other: MathNode | undefined, signs: RegExp) =>
    inEm(other !== undefined && (other.name !== "mo" || signs.test(textOf(other))) ? 1 / 6 : 0);
  const before = all.slice(0, index).findLast((other) => !isBlank(other));
  const after = all.slice(index + 1).find((other) => !isBlank(other));
  const spaces = { lspace: beside(before, BEFORE_DOTS), rspace: beside(after, AFTER_DOTS) };
  return { ...part, attributes: { ...part.attributes, ...spaces } };
}

// The parts of an element, with the space between two of them where it is not what a browser gives them.
function partsOf(node: MathNode): MathNode[] {
  const all = node.children.filter(isElement);
  const parts = inRow(node) ? all.map(withDots) : all;
  if (hasAccent(node)) {
    // WebKit would draw the accent over the space as well (`\hat{=}`).
    return parts.map((part, index) => (index === 0 ? withoutSpace(withoutSpace(part, "lspace"), "rspace") : part));
  }
  if (!inRow(node)) {
    return parts;
  }
  const isWhole = isComposed(node);
  return parts.map((part, index) => {
    const goesOn = isTyped(part) && isTyped(parts[index - 1]);
    const isFollowed = isTyped(part) && isTyped(parts[index + 1]);
    const isFirst = index === 0;
    const begun =
      goesOn || (isWhole && isFirst)
        ? withoutSpace(part, "lspace")
        : isFollowed && !isFirst
          ? { ...part, attributes: { lspace: inEm(5 / 18), ...part.attributes } }
          : part;
    return isFollowed || (isWhole && index === parts.length - 1) ? withoutSpace(begun, "rspace") : begun;
  });
}

// The bars of `\left|…\right|`, of a determinant and of `\Big|`, with the lines that each is drawn as: WebKit often
// leaves their characters too short. A line is as high as what it stands beside, also in print and in the colors of a
// system. The characters stay, too small to see, for whoever hears the formula or copies it.
const BARS: Readonly<Record<string, number>> = { "\u2223": 1, "|": 1, "\u2225": 2, "\u2016": 2 };
// The space on each side of a bar, as wide as `\!` takes away: Firefox misplaces what moves back beyond the bar.
const BESIDE_BAR = inEm(1 / 6);

interface Bar {
  character: string;
  lines: number;
}

function barOf(part: MathNode | string | undefined): Bar | null {
  if (part === undefined || !isElement(part) || part.name !== "mo" || part.attributes.stretchy === "false") {
    return null;
  }
  const character = textOf(part);
  const lines = BARS[character];
  return lines === undefined ? null : { character, lines };
}

// What is so high around the middle of a line, which is a quarter of an em above it.
const aroundMiddle = (size: number) => ({ height: inEm(size / 2 + 0.25), depth: inEm(size / 2 - 0.25) });

// It is the space between the bar and what stands beside it.
function hiddenBar({ character }: Bar, size: number): FormulaElement {
  const attributes = { stretchy: "false", lspace: "0em", rspace: "0em" };
  return element("mpadded", [element("mo", [character], attributes, { color: "transparent", fontSize: "0.1em" })], {
    width: BESIDE_BAR,
    ...aroundMiddle(size),
  });
}

// So many lines to the left and right of a part. Each has an element of its own: of the two lines of one border, a small
// one shows only one.
function besideLines(parts: FormulaNode[], left: number, right: number): FormulaElement {
  const isLast = left <= 1 && right <= 1;
  return element(
    "mrow",
    isLast ? parts : [besideLines(parts, left - 1, right - 1)],
    {},
    {
      ...(left > 0 ? { borderLeft: RULE } : {}),
      ...(left > 1 ? { paddingLeft: BESIDE_BAR } : {}),
      ...(right > 0 ? { borderRight: RULE } : {}),
      ...(right > 1 ? { paddingRight: BESIDE_BAR } : {}),
    },
  );
}

function withSpace(drawn: FormulaElement, style: FormulaStyle): FormulaElement {
  return { ...drawn, style: { ...drawn.style, ...style } };
}

// A bar of a size of its own (`\Big|`).
function barElement(part: MathNode): FormulaElement | null {
  const bar = barOf(part);
  const size = ownSize(part);
  return bar === null || size === null
    ? null
    : withSpace(besideLines([hiddenBar(bar, size)], bar.lines, 0), { marginLeft: BESIDE_BAR });
}

// Another sign of a size of its own (`\Big(`), beside a space as high as it: next to a small part, WebKit lets it grow
// only upwards, and with an exponent Chromium puts it lower.
function sizedElement(part: MathNode): FormulaElement | null {
  const size = ownSize(part);
  return size === null
    ? null
    : element("mrow", [operatorElement(part), element("mspace", [], { width: "0em", ...aroundMiddle(size) })]);
}

// The bar at the end of a row, which is as high as the row.
const barAtEnd = (part: MathNode | string | undefined): Bar | null =>
  part !== undefined && isElement(part) && part.attributes.fence === "true" && part.attributes.minsize === undefined
    ? barOf(part)
    : null;

function rowElement(node: MathNode, size: number): FormulaElement {
  const drawn = content(node, size);
  const [first, ...others] = node.children;
  const [left, right] = [barAtEnd(first), barAtEnd(others.at(-1))];
  if (left !== null) {
    drawn.splice(0, 1, hiddenBar(left, 1));
  }
  if (right !== null) {
    drawn.splice(-1, 1, hiddenBar(right, 1));
  }
  return withSpace(besideLines(drawn, left?.lines ?? 0, right?.lines ?? 0), {
    ...(left === null ? {} : { marginLeft: BESIDE_BAR }),
    ...(right === null ? {} : { marginRight: BESIDE_BAR }),
  });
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
// Chromium aligns the elements in a cell only by the older names; the other browsers know them too. WebKit applies them
// again within what they align: src/globals.css ends them there.
const CENTERED = "-webkit-center";
const ALIGNED: Readonly<Record<string, string>> = { left: "left", right: "-webkit-right" };

// Two lines at the same place, `||`, are one here.
function tableElement(node: MathNode, size: number): FormulaElement {
  const { columnalign, columnlines, columnspacing, rowlines, rowspacing } = node.attributes;
  const between = (length(rowspacing) ?? 0) / 2 + 0.12;
  const rows = node.children.filter(isElement).map((row, rowIndex, all) => {
    // KaTeX has empty cells there for the number of an equation (NUMBER).
    const cells = row.children.filter(isElement).filter((cell) => cell.attributes.class === undefined);
    return element(
      "mtr",
      cells.map((cell, index) => {
        const line = LINES[listed(columnlines, index) ?? ""];
        const below = LINES[listed(rowlines, rowIndex) ?? ""];
        const gap = (at: number) => (length(listed(columnspacing, at)) ?? 0.8) / 2;
        const isLast = index === cells.length - 1;
        return element(
          "mtd",
          content(cell, size),
          {},
          {
            textAlign: ALIGNED[listed(columnalign, index) ?? ""] ?? CENTERED,
            paddingTop: inEm(between),
            paddingBottom: inEm(between),
            paddingLeft: index === 0 ? "0" : inEm(gap(index - 1)),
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
    return [rowElement(row, size)];
  }
  const look = { displaystyle: String(display), scriptlevel: "0" };
  const cell = { textAlign: display ? CENTERED : "left", padding: "0.12em 0" };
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
  "mspace",
  "msqrt",
  "mstyle",
  "msub",
  "msubsup",
  "msup",
  "munder",
  "munderover",
]);

// The line above or below a part (`\overline`): browsers put the character KaTeX uses for it far away from the part. For
// `\overlinesegment` KaTeX knows no character and writes this word.
const LINES_BESIDE: readonly unknown[] = ["\u203e", "undefined"];

// The accents above a letter (`\hat`), and the two for which KaTeX uses the characters of a keyboard. Every browser places
// one in its own way: into the letter, far above it, or wider than the room it has reserved. In a box as high as the sign
// itself, all of them put it right above the letter. The measures are those of the font (src/globals.css): its signs
// stand above the letter x.
const SIGN = /^[\u00a8\u02c6\u02c7\u02c9-\u02cb\u02d8-\u02da\u02dc]$/u;
const TYPED_SIGNS: Readonly<Record<string, string>> = { "^": "\u02c6", "~": "\u02dc" };
const SIGN_BOX = { height: "0.26em", depth: "0em", voffset: "-0.473em" };
// The arrow of `\vec` is a small one of the usual ones: its own character has no width.
const VECTOR = "\u20d7";
const VECTOR_BOX = { height: "0.23em", depth: "0em", voffset: "0em" };

// The accent above a part; null for one that grows with it. A letter alone has the same with `\widehat` as with `\hat`.
function accentElement(part: MathNode, sign: MathNode): FormulaElement | null {
  const character = String(sign.children[0]);
  const isWide = sign.attributes.stretchy === "true" && Array.from(textOf(part)).length > 1;
  const isVector = character === VECTOR;
  const drawn = isVector ? "\u2192" : (TYPED_SIGNS[character] ?? character);
  if (isWide || !(isVector || SIGN.test(drawn))) {
    return null;
  }
  const attributes = { stretchy: "false", lspace: "0em", rspace: "0em" };
  return element(
    "mpadded",
    [element("mo", [drawn], attributes, isVector ? { fontSize: "0.5em" } : {})],
    isVector ? VECTOR_BOX : SIGN_BOX,
  );
}

// A letter or more with a sign above or below that belongs to it; null for everything else (`\underset`).
function signedElement(node: MathNode, size: number): FormulaElement | null {
  const [part, sign] = node.children;
  if (part === undefined || !isElement(part) || sign === undefined || !isElement(sign) || sign.name !== "mo") {
    return null;
  }
  const isAbove = node.name === "mover";
  const beside = isAbove ? { paddingTop: "0.1em" } : { paddingBottom: "0.1em" };
  if (LINES_BESIDE.includes(sign.children[0])) {
    return element(
      "mrow",
      [translated(part, size)],
      {},
      isAbove ? { borderTop: RULE, ...beside } : { borderBottom: RULE, ...beside },
    );
  }
  const [below, above] = content(node, size);
  if (below === undefined || above === undefined) {
    return null;
  }
  const accent = isAbove ? accentElement(part, sign) : null;
  if (accent !== null) {
    return element(node.name, [below, accent], keptAttributes(node));
  }
  // One that grows touches the letters without a gap. The narrow hat has the better form for those browsers that let
  // none grow.
  return sign.attributes.stretchy === "true"
    ? element(
        node.name,
        [element("mrow", [below], {}, beside), sign.children[0] === "^" ? { ...above, children: ["\u02c6"] } : above],
        keptAttributes(node),
      )
    : null;
}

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
  "\u00b8": "\u0327",
};

// KaTeX writes an i or a j below an accent without its dot.
const DOTLESS: Readonly<Record<string, string>> = { "\u0131": "i", "\u0237": "j" };

// A letter of a word with its accent (`\text{Grüße}`), which KaTeX takes apart into two elements, or with two of them
// (`ế`), one around the other; null for anything else.
function accentedLetter({ children: [base, sign] }: MathNode): string | null {
  if (base === undefined || !isElement(base) || sign === undefined || !isElement(sign)) {
    return null;
  }
  const below = base.name === "mtext" ? String(base.children[0]) : base.name === "mover" ? accentedLetter(base) : null;
  const accent = ACCENTS[String(sign.children[0])];
  if (below === null || accent === undefined) {
    return null;
  }
  const letter = `${DOTLESS[below] ?? below}${accent}`.normalize("NFC");
  return Array.from(letter).length === 1 ? letter : null;
}

function translated(node: MathNode, size: number): FormulaElement {
  const { attributes, name } = node;
  switch (name) {
    case "mi":
    case "mn":
    case "mo":
    case "mtext":
      if (backOf(node) !== undefined) {
        return space(0);
      }
      return isComposed(node) ? element("mrow", content(node, size)) : textElement(node);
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
      const letter = accentedLetter(node);
      const signed = letter === null ? signedElement(node, size) : element("mtext", [letter]);
      if (signed !== null) {
        return signed;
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
      if (backOf(node) !== undefined) {
        return space(0);
      }
      break;
  }
  if (name === "mrow") {
    return rowElement(node, size);
  }
  if (!PLAIN.has(name)) {
    return element("mrow", content(node, size));
  }
  const drawn = element(name, content(node, size), keptAttributes(node));
  // Firefox measures a sum without its limits if they are not in a row of their own, and draws the brackets around it
  // too short.
  return SCRIPTS.has(name) && isLarge(node) ? element("mrow", [drawn]) : drawn;
}

// Between the name of a function and what it is applied to (`\sin x`) stands an operator nobody sees.
const APPLIED = "\u2061";
const OPENING = /^[([{|\u27e8]$/u;

function drawnPart(part: MathNode, next: MathNode | undefined, size: number): FormulaElement {
  if (part.name !== "mo" || isComposed(part)) {
    const drawn = translated(part, size);
    // The last letter of a text leans out of it. `ö` in the middle is a part of its own.
    return drawn.style.fontStyle === "italic" && next === undefined
      ? withSpace(drawn, { paddingRight: "0.15em" })
      : drawn;
  }
  if (part.children[0] !== APPLIED) {
    return barElement(part) ?? sizedElement(part) ?? operatorElement(part);
  }
  // A gap follows it as after an operator, none before a bracket. Browsers do not agree on that themselves.
  const gap = next === undefined || (next.name === "mo" && OPENING.test(String(next.children[0]))) ? 0 : 1 / 6;
  return element("mo", [APPLIED], { lspace: "0em", rspace: inEm(gap) });
}

function content(node: MathNode, size: number): FormulaElement[] {
  const parts = partsOf(node);
  const backs = inRow(node) ? backIn(parts) : [];
  return parts.flatMap((part, index) => {
    const back = backs[index];
    if (back !== undefined) {
      return back === 0 ? [] : [space(-back)];
    }
    const drawn = drawnPart(part, parts[index + 1], size);
    const operator = inRow(node) ? composedIn(part) : null;
    if (operator === null) {
      return [drawn];
    }
    // Where something stands before or after it, a composed operator has its space.
    const beside = (there: boolean, own: string | undefined) => {
      const width = there ? (length(own) ?? spaceBeside(operator)) : 0;
      return width === 0 ? [] : [space(width)];
    };
    return [
      ...beside(index > 0, operator.attributes.lspace),
      drawn,
      ...beside(index < parts.length - 1, operator.attributes.rspace),
    ];
  });
}

const elementsIn = (node: FormulaNode): number =>
  typeof node === "string" ? 0 : node.children.reduce((sum, child) => sum + elementsIn(child), 1);

const charactersIn = (node: FormulaNode): number =>
  typeof node === "string" ? node.length : node.children.reduce((sum, child) => sum + charactersIn(child), 0);

// The signs that are as large as what they stand around (`\left(`, a root, a brace, an arrow with text on it): each counts
// FORMULA_GROWING_PARTS, and one more for every element around it, two for one with something above or below
// (`\underset`, `\sum\limits`). Many beside each other cost WebKit time, and Firefox measures all that is around one for
// each of them.
function growthIn(node: FormulaNode, around = 0): number {
  if (typeof node === "string") {
    return 0;
  }
  const isGrowing =
    node.name === "mo" ? node.attributes.stretchy !== "false" : node.name === "msqrt" || node.name === "mroot";
  const within = around + (STACKED.has(node.name) ? 2 : 1);
  return node.children.reduce(
    (sum, child) => sum + growthIn(child, within),
    isGrowing ? FORMULA_GROWING_PARTS + around : 0,
  );
}

const STACKED = new Set(["mover", "munder", "munderover"]);

// How often WebKit comes by the elements that hold others: each numerator they stand in doubles it.
function visitsIn(node: FormulaNode, times = 1): number {
  if (typeof node === "string" || node.children.every((child) => typeof child === "string")) {
    return 0;
  }
  return node.children.reduce(
    (sum, child, index) => sum + visitsIn(child, node.name === "mfrac" && index === 0 ? times * 2 : times),
    times,
  );
}

// The number of an equation (`\tag{1}`). In an environment (`align`) KaTeX leaves it out of its MathML and only marks
// its line with cells for it. So it is written a second time where the `\tag` stands, as a part that begins with a
// character nobody types.
const NUMBER_MARK = "\uffff";
const NUMBER = {
  "\\tag": "\\@ifstar\\tag@marked\\tag@paren",
  "\\tag@paren": "\\tag@marked{({#1})}",
  "\\tag@marked": `\\tag@literal{#1}\\raisebox{0pt}{${NUMBER_MARK}#1}`,
};

const withoutMark = (node: MathNode): MathNode => ({
  ...node,
  children: node.children.map((child, index) =>
    index > 0 ? child : isElement(child) ? withoutMark(child) : child.slice(NUMBER_MARK.length),
  ),
});

// Takes the numbers out of a part and puts each at the end of its line, wherever it is written. What is left over counts
// for the whole formula, and KaTeX has already put that one behind it.
function takeNumbers(node: MathNode): MathNode[] {
  const numbers: MathNode[] = [];
  node.children = node.children.flatMap((child): MathNode["children"] => {
    if (!isElement(child)) {
      return [child];
    }
    if (child.name !== "mpadded" || !textOf(child).startsWith(NUMBER_MARK)) {
      numbers.push(...takeNumbers(child));
      return [child];
    }
    numbers.push(withoutMark(child));
    return inRow(node) ? [] : [{ name: "mrow", attributes: {}, children: [] }];
  });
  const cells = node.children.filter(isElement);
  const last = cells.findLast((cell) => cell.attributes.class === undefined);
  if (node.name !== "mtr" || last === undefined || cells.every((cell) => cell.attributes.class === undefined)) {
    return numbers;
  }
  const gap: MathNode = { name: "mspace", attributes: { width: "2em" }, children: [] };
  last.children.push(...numbers.flatMap((number) => [gap, ...number.children]));
  return [];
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
      // An object of its own: `\gdef` leaves its macros in there.
      macros: { ...NUMBER },
    });
  } catch {
    // Not only what KaTeX refuses: it works recursively and fails on thousands of nested parts itself.
    return null;
  }
  const most = partsMax(source);
  // span > math > semantics > the formula, and next to it the LaTeX it was made of.
  let formula = mathNodes(markup, most);
  for (let step = 0; step < 4 && formula !== null; step += 1) {
    formula = formula.children.find(isElement) ?? null;
  }
  if (formula === null || formula.children.length === 0 || isRefused(formula)) {
    return null;
  }
  takeNumbers(formula);
  const drawn = formula.name === "mrow" ? linesOf(formula, 1, display) : [translated(formula, 1)];
  // Not `display="block"`: as a block it would be as wide as its box, and nothing would say how wide it is drawn
  // (useDrawnWidth in src/components/message/).
  const math = element("math", drawn, display ? { displaystyle: "true" } : {});
  // Counted once more: sizes within each other over many lines become one of each for every line, and a letter in another
  // style two characters.
  const isTooLarge =
    elementsIn(math) > most ||
    charactersIn(math) > most ||
    growthIn(math) > most ||
    visitsIn(math) > FORMULA_VISITS_PER_PART * most;
  return isTooLarge ? null : math;
}
