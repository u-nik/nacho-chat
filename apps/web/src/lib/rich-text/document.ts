import { emojiText } from "../custom-emoji.ts";
import { type MentionPick, pickText } from "../mentions.ts";
import type { ColumnAlignment } from "./view.ts";

// The characters the field stands for names with (U+FDD0 to U+FDEF, read.ts), which no text needs.
const MARK_CHAR = /[\uFDD0-\uFDEF]/gu;

// Text from elsewhere and a name held as text: mark characters become U+FFFD, as reading the stored text makes them.
export function withoutMarks(text: string): string {
  return text.replace(MARK_CHAR, "\uFFFD");
}

// The text of the rich-text composer (specification 3.7, 5.12) as blocks and runs of formatted text: neither Markdown
// nor the editor's own nodes, but what both translate to and in which two texts are compared. Markdown becomes this in
// read.ts, this becomes Markdown in write.ts, and editor.ts moves it into and out of the editor.

// The formats of a run of text, as bits; the same bits as the editor's (Lexical's TextNode).
export const BOLD = 1;
export const ITALIC = 2;
export const STRIKETHROUGH = 4;
export const CODE = 16;
export const FORMATS = BOLD | ITALIC | STRIKETHROUGH | CODE;

export interface TextRun {
  type: "text";
  text: string;
  format: number;
}

// An emoji of the Space, where its name goes out as one (`emojiPlaces` in mentions.ts); the text has its name between
// colons.
export interface EmojiRun {
  type: "emoji";
  name: string;
  format: number;
}

// A formula within the text: LaTeX, which shows what it stands for.
export interface FormulaRun {
  type: "formula";
  source: string;
  format: number;
}

// What the text of a link holds: a name in it is text.
export type LinkInline = TextRun | EmojiRun | FormulaRun;

export type Inline =
  | LinkInline
  // `auto`: written as the address itself (`https://…`, `<https://…>`), which the text shows as it is.
  | { type: "link"; url: string; auto: boolean; children: LinkInline[] }
  // A member, group or channel; the text shows its name, the stored text its ID.
  | { type: "mention"; pick: MentionPick; format: number }
  // A new line within a list item.
  | { type: "break" };

export interface ListBlock {
  type: "list";
  ordered: boolean;
  start: number;
  // A blank line between the items: the rendering sets them apart.
  spread: boolean;
  items: ListItem[];
}

export interface ListItem {
  children: Inline[];
  // The list nested in the item, below its text.
  list: ListBlock | null;
}

export interface TableBlock {
  type: "table";
  // One entry per column.
  align: ColumnAlignment[];
  // The first row is the header, and sets how many columns there are.
  rows: Inline[][][];
}

// Under another line, this one makes a table of the two: `--- | :-:`.
export const DELIMITER_ROW = /^(?=.*[|:])\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/u;

const HEADING_LEVELS = [1, 2, 3] as const;
export type HeadingLevel = (typeof HEADING_LEVELS)[number];

// A line is a paragraph of the editor; lines that follow each other without an empty one form a paragraph of
// Markdown, an empty line is a blank line.
export type Block =
  | { type: "line"; children: Inline[] }
  | { type: "heading"; level: HeadingLevel; children: Inline[] }
  | ListBlock
  | { type: "quote"; children: Block[] }
  | { type: "code"; language: string; text: string }
  | TableBlock
  // On lines of its own.
  | { type: "formula"; source: string };

// The size of a heading: four signs and more look like three.
export function headingLevel(signs: number): HeadingLevel {
  return HEADING_LEVELS.find((level) => level >= signs) ?? 3;
}

export const EMPTY_LINE: Block = { type: "line", children: [] };

// Whether a line holds nothing that shows: Markdown reads it as a blank line.
export function isBlank(block: Block): boolean {
  return (
    block.type === "line" &&
    block.children.every((inline) => inline.type === "text" && inline.text.trim() === "" && inline.format === 0)
  );
}

function sameRun(left: Inline | undefined, right: TextRun): left is TextRun {
  return left !== undefined && left.type === "text" && left.format === right.format;
}

// Runs of the same format become one, empty runs go: two texts that show the same are written the same.
export function joinRuns<T extends Inline>(inlines: readonly T[]): T[] {
  const joined: T[] = [];
  for (const inline of inlines) {
    if (inline.type === "text") {
      if (inline.text === "") {
        continue;
      }
      const last = joined[joined.length - 1];
      if (sameRun(last, inline)) {
        joined[joined.length - 1] = { ...last, text: last.text + inline.text } as T;
        continue;
      }
    }
    joined.push(inline);
  }
  return joined;
}

// Spaces and tabs at the edges of a line show nothing (Markdown drops them); in code they stay.
function trimLine(inlines: readonly Inline[]): Inline[] {
  const runs = [...inlines];
  const first = runs[0];
  if (first?.type === "text" && (first.format & CODE) === 0) {
    runs[0] = { ...first, text: first.text.replace(/^[ \t]+/u, "") };
  }
  const last = runs[runs.length - 1];
  if (last?.type === "text" && (last.format & CODE) === 0) {
    runs[runs.length - 1] = { ...last, text: last.text.replace(/[ \t]+$/u, "") };
  }
  return joinRuns(runs);
}

// The format at the edges of an inline: a link has the formats all its text has.
function edgeFormat(inline: Inline | undefined): number {
  if (inline === undefined || inline.type === "break") {
    return 0;
  }
  if (inline.type === "link") {
    return inline.children.reduce((format, run) => format & run.format, FORMATS);
  }
  return inline.format;
}

// Spaces at the edge of a formatted run belong to the format only where the text on both sides has it too: Markdown
// cannot put a format's sign next to a space, and a formatted space looks like any other. The writer (write.ts) and the
// comparison see the same runs.
export function settleSpaces(inlines: readonly Inline[]): Inline[] {
  const pieces: Inline[] = [];
  for (const inline of inlines) {
    if (inline.type !== "text" || (inline.format & CODE) !== 0) {
      pieces.push(inline);
      continue;
    }
    for (const match of inline.text.matchAll(/\s+|\S+/gu)) {
      pieces.push({ type: "text", text: match[0], format: inline.format });
    }
  }
  const isSpace = (inline: Inline | undefined): boolean => inline?.type === "text" && /^\s+$/u.test(inline.text);
  return joinRuns(
    pieces.map((piece, index) => {
      if (piece.type !== "text" || !isSpace(piece)) {
        return piece;
      }
      let before = index - 1;
      while (before >= 0 && isSpace(pieces[before])) {
        before -= 1;
      }
      let after = index + 1;
      while (after < pieces.length && isSpace(pieces[after])) {
        after += 1;
      }
      return { ...piece, format: piece.format & edgeFormat(pieces[before]) & edgeFormat(pieces[after]) };
    }),
  );
}

// A formula as the text has it.
export function formulaText(source: string): string {
  return `$$${source}$$`;
}

// A command that a comment ends (`\alpha%`), any other sign behind a backslash, a comment with the end of its line.
const TO_LINE_END = /(\\[a-z]+)(?:%[^\n]*\n)+|\\.|%[^\n]*\n/gisu;

// The LaTeX of a formula within the text: a line of it goes on after a space, and without one behind a comment, which
// takes the end of its line along. Only a command does not run into what follows it.
export function formulaInLine(source: string): string {
  return source.includes("\n")
    ? source
        .replace(TO_LINE_END, (part, command?: string) =>
          command === undefined ? (part.startsWith("%") ? "" : part) : `${command} `,
        )
        .replace(/\s*\n\s*/gu, " ")
    : source;
}

// In code, an emoji is its name as text and a formula its source, as they go out there.
function normalUnit(run: LinkInline): LinkInline {
  if (run.type === "text") {
    return run;
  }
  if ((run.format & CODE) !== 0) {
    const text = run.type === "emoji" ? emojiText(run.name) : formulaText(formulaInLine(run.source));
    return { type: "text", text, format: run.format };
  }
  return run.type === "emoji" ? run : { ...run, source: formulaInLine(run.source) };
}

// Two formulas in a row are a space apart: their signs would otherwise be read as one.
function apart<T extends Inline>(inlines: readonly T[]): (T | TextRun)[] {
  return inlines.flatMap((inline, index) =>
    inline.type === "formula" && inlines[index - 1]?.type === "formula"
      ? [{ type: "text", text: " ", format: 0 }, inline]
      : [inline],
  );
}

// The form in which two texts are compared: a name in code is text (the stored text keeps it as written), an address
// written as itself counts as its text (whether the editor has recognized it as a link yet changes nothing about what is
// stored), spaces settled and runs joined.
function normalInlines(inlines: readonly Inline[]): Inline[] {
  const flat: Inline[] = [];
  for (const inline of inlines) {
    if (inline.type === "link") {
      const children = inline.children.map(normalUnit);
      flat.push(...(inline.auto ? children : [{ ...inline, children: apart(joinRuns(children)) }]));
    } else if (inline.type === "mention" && (inline.format & CODE) !== 0) {
      flat.push({ type: "text", text: withoutMarks(pickText(inline.pick)), format: inline.format });
    } else if (inline.type === "emoji" || inline.type === "formula") {
      flat.push(normalUnit(inline));
    } else {
      flat.push(inline);
    }
  }
  return settleSpaces(apart(joinRuns(flat)));
}

// The lines of a run of text, each trimmed.
function normalLines(inlines: readonly Inline[]): Inline[][] {
  const lines: Inline[][] = [[]];
  for (const inline of inlines) {
    if (inline.type === "break") {
      lines.push([]);
    } else {
      lines[lines.length - 1]?.push(inline);
    }
  }
  return lines.map((line) => normalInlines(trimLine(normalInlines(line))));
}

// Empty lines at the start and end of a sequence of blocks in a quote or list item show nothing.
function trimEmpty<T>(lines: readonly T[], empty: (line: T) => boolean): T[] {
  let start = 0;
  let end = lines.length;
  while (start < end && empty(lines[start] as T)) {
    start += 1;
  }
  while (end > start && empty(lines[end - 1] as T)) {
    end -= 1;
  }
  return lines.slice(start, end);
}

// Whether a block can follow a line of text directly: Markdown would read a list that starts with an empty item, or
// with another number than 1, as part of the text, also at the start of a quote.
export function followsText(block: Block): boolean {
  switch (block.type) {
    case "list": {
      const first = block.items[0];
      return first !== undefined && first.children.length > 0 && (!block.ordered || block.start === 1);
    }
    case "quote": {
      const first = block.children.find((child) => !isBlank(child));
      return first === undefined || followsText(first);
    }
    default:
      return true;
  }
}

function normalList(list: ListBlock): ListBlock {
  let blankLine = false;
  const items = list.items.map((item): ListItem => {
    // Several empty lines in an item are one blank line, which sets its parts apart.
    const lines = trimEmpty(normalLines(item.children), (line) => line.length === 0).filter(
      (line, index, all) => line.length > 0 || (all[index - 1]?.length ?? 0) > 0,
    );
    blankLine ||= lines.some((line) => line.length === 0);
    return {
      children: lines.flatMap((line, index): Inline[] => (index === 0 ? line : [{ type: "break" }, ...line])),
      list: item.list === null ? null : normalList(item.list),
    };
  });
  // A list is spread where a blank line sets its parts apart: between items, in an item, between an item's text and the
  // list in it (which needs one before a list that cannot follow text directly). A single item without parts has
  // nothing to set apart.
  const textAndList = items.some((item) => item.children.length > 0 && item.list !== null);
  const needsBlank = items.some((item) => item.children.length > 0 && item.list !== null && !followsText(item.list));
  const settable = items.length > 1 || blankLine || textAndList;
  return {
    ...list,
    start: list.ordered ? list.start : 1,
    spread: settable && (list.spread || blankLine || needsBlank),
    items,
  };
}

// In a quote, the parser counts a blank line between a list and another one as setting the first one apart.
function quoted(blocks: readonly Block[]): Block[] {
  return blocks.map((block, index) => {
    if (block.type !== "list") {
      return block;
    }
    let next = index + 1;
    while (next < blocks.length && isBlank(blocks[next] as Block)) {
      next += 1;
    }
    const following = blocks[next];
    const blank = next > index + 1 || (following?.type === "list" && !followsText(following));
    return following?.type === "list" && blank ? { ...block, spread: true } : block;
  });
}

// What stands on one line, whatever broke it: a heading, a cell.
function oneLine(inlines: readonly Inline[]): Inline[] {
  const joined = inlines.map(
    (inline): Inline => (inline.type === "break" ? { type: "text", text: " ", format: 0 } : inline),
  );
  return normalInlines(trimLine(normalInlines(joined)));
}

// An address in a cell keeps a sign that would end the cell only as its number (`%7C`), which leads to the same place.
const PIPED_ADDRESS = /(?:https?:\/\/|www\.)[^\s<]*\|[^\s<]*/giu;

// A pipe behind a single backslash, which code in a cell cannot hold: there `\|` is the pipe alone.
const ESCAPED_PIPE = /(?<!\\)(?:\\\\)*\\\|/u;

// In a cell, code with such a pipe is text.
function withoutEscapedPipe<T extends Inline>(inline: T): T {
  if (inline.type === "link") {
    return { ...inline, children: inline.children.map(withoutEscapedPipe) };
  }
  return inline.type === "text" && (inline.format & CODE) !== 0 && ESCAPED_PIPE.test(inline.text)
    ? { ...inline, format: inline.format & ~CODE }
    : inline;
}

// What a cell can hold: a pipe is `\|` there, in a formula too, where that stands for a double line (`\Vert`).
function cellInline<T extends Inline>(inline: T): T {
  switch (inline.type) {
    case "formula":
      return {
        ...inline,
        source: inline.source.replace(/\\(.)/gsu, (pair, sign) => (sign === "|" ? "\\Vert " : pair)),
      };
    case "link":
      return { ...inline, children: inline.children.map(cellInline) };
    case "text":
      return (inline.format & CODE) !== 0
        ? inline
        : { ...inline, text: inline.text.replace(PIPED_ADDRESS, (address) => address.replaceAll("|", "%7C")) };
    default:
      return inline;
  }
}

function normalCell(inlines: readonly Inline[]): Inline[] {
  // An address may go on in what was code.
  const text = oneLine(oneLine(inlines).map(withoutEscapedPipe));
  return normalInlines(trimLine(text.map(cellInline)));
}

// Every row has as many cells as the header.
function normalTable({ align, rows }: TableBlock): Block[] {
  const columns = Array.from({ length: rows[0]?.length ?? 0 }, (_, column) => column);
  if (columns.length === 0) {
    return [];
  }
  return [
    {
      type: "table",
      align: columns.map((column) => align[column] ?? null),
      rows: rows.map((row) => columns.map((column) => normalCell(row[column] ?? []))),
    },
  ];
}

function normalBlock(block: Block): Block[] {
  switch (block.type) {
    case "line":
      // A line the editor broke in two is two lines.
      return normalLines(block.children).map((children) =>
        children.length === 0 ? EMPTY_LINE : { type: "line", children },
      );
    case "list":
      return [normalList(block)];
    case "quote":
      return [{ type: "quote", children: quoted(trimEmpty(normalBlocks(block.children), isBlank)) }];
    case "heading": {
      const children = oneLine(block.children);
      return [children.length === 0 ? EMPTY_LINE : { ...block, children }];
    }
    case "table":
      return normalTable(block);
    case "code":
    case "formula":
      return [block];
  }
}

export function normalBlocks(blocks: readonly Block[]): Block[] {
  return blocks.flatMap(normalBlock);
}

// What a part of a text is, independent of how its Markdown spells it: equal for two parts that show the same.
export function fingerprint(blocks: readonly Block[]): string {
  return JSON.stringify(normalBlocks(blocks));
}
