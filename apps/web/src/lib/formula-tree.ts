import { FORMULA_PARTS_BASE, FORMULA_PARTS_PER_CHARACTER } from "../constants/chat.ts";

// A formula as the elements the page makes of it (src/lib/formula.ts builds them, src/components/message/formula.tsx
// draws them). It comes from a worker as a message: the page takes only what it knows (isFormulaElement).

export type FormulaStyle = Readonly<Record<string, string>>;

export interface FormulaElement {
  name: string;
  attributes: Readonly<Record<string, string>>;
  style: FormulaStyle;
  children: readonly FormulaNode[];
}

export type FormulaNode = FormulaElement | string;

const FORMULA_ELEMENTS = [
  "math",
  "mfrac",
  "mi",
  "mn",
  "mo",
  "mover",
  "mpadded",
  "mphantom",
  "mroot",
  "mrow",
  "mspace",
  "msqrt",
  "mstyle",
  "msub",
  "msubsup",
  "msup",
  "mtable",
  "mtd",
  "mtext",
  "mtr",
  "munder",
  "munderover",
] as const;

const ELEMENTS: ReadonlySet<unknown> = new Set(FORMULA_ELEMENTS);

const ATTRIBUTES: ReadonlySet<string> = new Set([
  "accent",
  "accentunder",
  "data-bar-left",
  "data-bar-right",
  "data-strike",
  "depth",
  "display",
  "displaystyle",
  "fence",
  "height",
  "largeop",
  "linethickness",
  "lspace",
  "mathvariant",
  "maxsize",
  "minsize",
  "movablelimits",
  "rspace",
  "scriptlevel",
  "separator",
  "stretchy",
  "voffset",
  "width",
]);

const STYLES: ReadonlySet<string> = new Set([
  "backgroundColor",
  "border",
  "borderBottom",
  "borderLeft",
  "borderRight",
  "borderSpacing",
  "borderTop",
  "color",
  "fontFamily",
  "fontSize",
  "fontStyle",
  "fontWeight",
  "marginLeft",
  "padding",
  "paddingBottom",
  "paddingLeft",
  "paddingRight",
  "paddingTop",
  "textAlign",
]);

// This many elements a formula may become, and this many characters: many letters or digits can be one element. A macro
// can make a long formula of a short text: what a message costs those who read it stays in proportion to its length.
export function partsMax(source: string): number {
  return FORMULA_PARTS_BASE + FORMULA_PARTS_PER_CHARACTER * source.length;
}

function isValues(value: unknown, names: ReadonlySet<string>): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.entries(value).every(
      ([name, entry]) => names.has(name) && typeof entry === "string" && !entry.toLowerCase().includes("url("),
    )
  );
}

// Whether something is an element of a formula, all the way down.
export function isFormulaElement(value: unknown): value is FormulaElement {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { name, attributes, style, children } = value as Record<string, unknown>;
  return (
    ELEMENTS.has(name) &&
    isValues(attributes, ATTRIBUTES) &&
    isValues(style, STYLES) &&
    Array.isArray(children) &&
    children.every((child) => typeof child === "string" || isFormulaElement(child))
  );
}
