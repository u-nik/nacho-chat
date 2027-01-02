import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { TABLE_CELLS_MAX, TABLE_COLUMNS_MAX, TABLE_ROWS_MAX } from "../../src/constants/chat.ts";
import { LIMITS } from "../../src/constants/limits.ts";
import {
  codeRanges as codeRangesOf,
  parseReading as parseReadingOf,
  syntaxTree as syntaxTreeOf,
} from "../../src/lib/markdown-syntax.ts";

// The Space has formulas here; what is different without them has its own tests.
const codeRanges = (text) => codeRangesOf(text, true);
const parseReading = (text) => parseReadingOf(text, true);
const syntaxTree = (text) => syntaxTreeOf(text, true);

// The headings, tables and formulas in a text, from front to back: each with its text as the parser reads it.
function structures(text) {
  const found = [];
  const said = (node) => node.value ?? (node.children ?? []).map(said).join("");
  const walk = (node) => {
    if (node.type === "heading") {
      found.push(`h${node.depth} ${said(node)}`);
    } else if (node.type === "table") {
      found.push(`table ${node.children.map((row) => row.children.map(said).join("|")).join(" / ")}`);
    } else if (node.type === "math" || node.type === "inlineMath") {
      found.push(`${node.type} ${node.value}`);
    }
    node.children?.forEach(walk);
  };
  walk(syntaxTree(text));
  return found;
}

// A table with this many columns and rows below its header.
function table(columns, rows, cell = "x") {
  const row = `|${`${cell}|`.repeat(columns)}`;
  return [row, `|${"-|".repeat(columns)}`, ...Array(rows).fill(row)].join("\n");
}

test("signs, a space and a text begin a heading, at most six of them", () => {
  assert.deepEqual(structures("# A\n## B **b**\n###### C ##"), ["h1 A", "h2 B b", "h6 C"]);
  assert.deepEqual(structures("> # A\n\n- ## B\n\nText\n# C\nText"), ["h1 A", "h2 B", "h1 C"]);
  // A channel, an issue, signs alone, one sign too many, and what is underlined.
  assert.deepEqual(structures("#general\n#376\n#\n## ##\n####### A\n\\# B\n    # C"), []);
  assert.deepEqual(structures("A\n===\n\nB\n---"), []);
});

test("a table needs its row of dashes; its cells hold whatever fits on a line", () => {
  assert.deepEqual(structures("a | b\n:-- | --:\n**1** | `x \\| y`\n3"), ["table a|b / 1|x | y / 3"]);
  assert.deepEqual(structures("> | a |\n> |---|\n> | $$x \\| y$$ |"), ["table a / x | y", "inlineMath x | y"]);
  assert.deepEqual(structures("a | b\nc | d"), []);
  assert.deepEqual(structures("a | b | c\n--|--"), []);
  assert.deepEqual(structures("a\n--"), []);
});

test("a table larger than allowed is text, right at its limits", () => {
  assert.equal(structures(table(TABLE_COLUMNS_MAX, 1)).length, 1);
  assert.deepEqual(structures(table(TABLE_COLUMNS_MAX + 1, 1)), []);
  assert.equal(structures(table(2, TABLE_ROWS_MAX)).length, 1);
  assert.deepEqual(structures(table(2, TABLE_ROWS_MAX + 1)), []);
  // What stands around it is read as before, and so is another table.
  assert.deepEqual(structures(`# A\n\n${table(TABLE_COLUMNS_MAX + 1, 1)}\n\n**b** $$x$$\n\n${table(1, 1)}`), [
    "h1 A",
    "inlineMath x",
    "table x / x",
  ]);
});

// How many cells the rendering makes of the tables: it fills every row up to the width of the header.
function cells(text) {
  const walk = (node) =>
    node.type === "table"
      ? node.align.length * node.children.length
      : (node.children ?? []).reduce((sum, child) => sum + walk(child), 0);
  return walk(syntaxTree(text));
}

test("the cells of all tables of a message together have a limit", () => {
  // Rows of one short cell each: a few characters that would become twenty cells.
  const wide = `${table(TABLE_COLUMNS_MAX, 0)}\n${"a\n".repeat(TABLE_ROWS_MAX)}`;
  assert.equal(cells(wide), TABLE_CELLS_MAX);
  assert.equal(cells(`${wide}\n${wide}\n${wide}`), TABLE_CELLS_MAX);
  assert.equal(cells(`${table(1, 1)}\n\n${wide}\n${table(3, 1)}`), 2 + 6);
});

test("a message as long as one may be, with a wide header and thousands of short rows, is text", () => {
  const head = `${"|a".repeat(500)}|\n${"|-".repeat(500)}|\n`;
  const wide = head + "b\n".repeat((LIMITS.messageLength - head.length) / 2);
  assert.equal(parseReading(wide).markdown, true);
  assert.equal(cells(wide), 0);
  assert.deepEqual(structures(wide), []);
  const many = `${table(TABLE_COLUMNS_MAX, 0)}\n${"a\n".repeat(TABLE_ROWS_MAX)}\n`.repeat(30);
  assert.equal(cells(many.slice(0, LIMITS.messageLength)), TABLE_CELLS_MAX);
  assert.ok(cells("|a\n|-\n".repeat(LIMITS.messageLength / 6)) <= TABLE_CELLS_MAX);
});

test("two dollar signs on each side make a formula; prices are none", () => {
  assert.deepEqual(structures("Also $$E = mc^2$$ und $$a$b$$."), ["inlineMath E = mc^2", "inlineMath a$b"]);
  assert.deepEqual(structures("Also\n$$\na\n\nb\n$$\nund"), ["math a\n\nb"]);
  assert.deepEqual(structures("$$\na\n$$$\nund"), ["math a"]);
  assert.deepEqual(structures("> $$\n> a\n> $$\n\n- $$\n  b\n  $$"), ["math a", "math b"]);
  for (const price of [
    "Es kostet $5 oder $6, höchstens 7$ und nie $8$.",
    "Von $$$ bis $$$ ist alles dabei",
    "US$ 5 $$ 6",
    "\\$\\$x\\$\\$",
    "`$$x$$`",
    "```latex\n$$x$$\n```",
    "das Ende\n$$",
  ]) {
    assert.deepEqual(structures(price), [], price);
  }
});

test("where the Space has no formulas, there are headings and tables, and two dollar signs are text", () => {
  const types = (node) => [node.type, ...(node.children ?? []).flatMap(types)];
  const text = "# A $$x$$\n| $$a | b$$ |\n|---|---|\n$$\n\n$$\n# B\n$$";
  const found = types(syntaxTreeOf(text, false));
  assert.equal(found.filter((type) => type === "heading").length, 2);
  assert.equal(found.filter((type) => type === "table").length, 1);
  assert.equal(found.filter((type) => type === "tableCell").length, 3);
  assert.equal(found.includes("math") || found.includes("inlineMath"), false);
  assert.equal(types(syntaxTree(text)).includes("inlineMath"), true);
});

test("a formula counts as code, with its dollar signs: nothing in it is a mention", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const text = `$$<@${id}>$$ und <@${id}>\n$$\n<@${id}>\n$$`;
  assert.deepEqual(
    codeRanges(text).map(([start, end]) => text.slice(start, end)),
    [`$$<@${id}>$$`, `$$\n<@${id}>\n$$`],
  );
});

test("the server refuses the same tables", () => {
  const source = readFileSync(new URL("../../../server/internal/linkpreview/structure.go", import.meta.url), "utf8");
  const number = (name) => Number(new RegExp(`${name}\\s+= (\\d+)`).exec(source)?.[1]);
  assert.equal(number("maxTableColumns"), TABLE_COLUMNS_MAX);
  assert.equal(number("maxTableRows"), TABLE_ROWS_MAX);
  assert.match(source, /maxTableCells\s+= maxTableColumns \* \(maxTableRows \+ 1\)/);
  assert.equal(TABLE_CELLS_MAX, TABLE_COLUMNS_MAX * (TABLE_ROWS_MAX + 1));
});
