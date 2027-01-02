import { type EmojiAt, emojiText } from "../custom-emoji.ts";
import { syntaxTree } from "../markdown-syntax.ts";
import { type MentionPick, type MentionRange, pickText } from "../mentions.ts";
import {
  type Block,
  BOLD,
  CODE,
  EMPTY_LINE,
  fingerprint,
  followsText,
  headingLevel,
  type Inline,
  ITALIC,
  joinRuns,
  type LinkInline,
  type ListBlock,
  type ListItem,
  STRIKETHROUGH,
  withoutMarks,
} from "./document.ts";
import type { ColumnAlignment } from "./view.ts";

// Reads the composer's Markdown into blocks (document.ts) with the parser that renders messages
// (src/lib/markdown-syntax.ts): what the editor shows is what the history will show. The names the field holds for
// members, groups and channels (their ranges) become mentions, and the names of emoji that go out as emoji become them.

// What a name in the text stands for.
export type NamePick = MentionPick | { kind: "emoji"; name: string };

// A name as the text has it.
function nameText(pick: NamePick): string {
  return pick.kind === "emoji" ? emojiText(pick.name) : pickText(pick);
}

// A name in the text while it is read: like the ID it becomes in the stored text (`<@…>`, mentions.ts), between two
// characters that Markdown counts as punctuation, so that formats around it read as they will in the message; in between
// its number among the names, written in characters that mean nothing to Markdown and that nobody types
// (noncharacters). A mark the parser takes apart (in an address, say) cannot move the names after it.
const DIGIT = 0xfdd0;
const BASE = 32;
// Behind an address the parser finds only after reading, a mark may lose its end to the text that follows (`inlines`).
const MARKED = /<([\uFDD0-\uFDEF]+)(?:>|$)/gu;
const MARK_CUT = /<[\uFDD0-\uFDEF]+$/u;
// In code and addresses, what is left of a mark is a name too.
const MARK_LEFT = /<?([\uFDD0-\uFDEF]+)>?/gu;

export function markOf(index: number): string {
  let digits = "";
  let rest = index;
  do {
    digits = String.fromCharCode(DIGIT + (rest % BASE)) + digits;
    rest = Math.floor(rest / BASE);
  } while (rest > 0);
  return `<${digits}>`;
}

function indexOf(digits: string): number {
  let index = 0;
  for (const digit of digits) {
    index = index * BASE + ((digit.codePointAt(0) ?? DIGIT) - DIGIT);
  }
  return index;
}

// The marks in a text, in order, with the name each stands for.
export function marksIn(
  text: string,
  picks: readonly NamePick[],
): { index: number; length: number; pick: NamePick | undefined }[] {
  return [...text.matchAll(MARKED)].map((match) => ({
    index: match.index,
    length: match[0].length,
    pick: picks[indexOf(match[1] ?? "")],
  }));
}

// Where the names in a text stand, each from front to back.
export interface NamedText {
  text: string;
  ranges: MentionRange[];
  emoji: EmojiAt[];
}

// Puts every name back in place of its mark; returns the text and where each name stands.
export function unmark(text: string, picks: readonly NamePick[]): NamedText {
  const ranges: MentionRange[] = [];
  const emoji: EmojiAt[] = [];
  let unmarked = "";
  let end = 0;
  for (const mark of marksIn(text, picks)) {
    unmarked += text.slice(end, mark.index);
    if (mark.pick !== undefined) {
      const at = unmarked.length;
      if (mark.pick.kind === "emoji") {
        emoji.push({ at, name: mark.pick.name });
      } else {
        ranges.push({ ...mark.pick, at });
      }
      unmarked += nameText(mark.pick);
    }
    end = mark.index + mark.length;
  }
  return { text: unmarked + text.slice(end), ranges, emoji };
}

// A node of the tree the parser reads (mdast), as far as the reading needs it.
interface Point {
  line: number;
  offset?: number | undefined;
}

interface MarkdownNode {
  type: string;
  children?: MarkdownNode[];
  value?: string;
  url?: string;
  ordered?: boolean | null;
  start?: number | null;
  spread?: boolean | null;
  lang?: string | null;
  meta?: string | null;
  depth?: number;
  align?: readonly ColumnAlignment[] | null;
  data?: { tableRefused?: boolean } | undefined;
  position?: { start: Point; end: Point } | undefined;
}

// How a part of the text was spelled: written back as it was while nothing in it changes (write.ts).
export interface Spelling {
  // Markdown with marks in place of the names.
  markdown: string;
  // The names behind the marks, by their number.
  picks: readonly NamePick[];
}

// A part of the read text as it was spelled, and where it stood among the parts: which parts met in it.
export interface SourcePart extends Spelling {
  index: number;
}

// What a text was when the editor read it: unchanged, it is written back as it was, and so is every unchanged part.
export interface Source extends NamedText {
  // What the whole text is (fingerprint).
  whole: string;
  // How each part of it was spelled, by what it is; parts that are the same more than once in their order.
  parts: Map<string, SourcePart[]>;
}

export interface Reading {
  blocks: Block[];
  source: Source;
  // Whether a table in the text is text because it is too large.
  tableRefused: boolean;
}

// Whether two blocks of Markdown need a blank line between them: around a table (a line after it would be one of its
// rows), after a quote, and after a list unless another list
// follows (with another sign, write.ts), a line would otherwise continue them; after a line, what cannot follow text
// directly (document.ts) and indented code would continue it. A list that cannot follow text directly would continue
// the list before it, too. `markdown`: how the second block is spelled.
export function needsBlankLine(before: Block, after: Block, markdown: string): boolean {
  if (before.type === "table" || after.type === "table") {
    return true;
  }
  switch (before.type) {
    case "quote":
      return true;
    case "list":
      return after.type !== "list" || !followsText(after);
    case "line":
      return !followsText(after) || /^(?: {4}|\t)/u.test(markdown);
    default:
      return false;
  }
}

class Reader {
  private readonly source: string;
  private readonly picks: readonly NamePick[];
  readonly parts = new Map<string, SourcePart[]>();
  private remembered = 0;

  constructor(source: string, picks: readonly NamePick[]) {
    this.source = source;
    this.picks = picks;
  }

  // Text in code and addresses shows names as text, as the editor holds text (`withoutMarks`).
  private plain(value: string): string {
    return value.replace(MARK_LEFT, (_, digits: string) => {
      const pick = this.picks[indexOf(digits)];
      return pick === undefined ? "" : withoutMarks(nameText(pick));
    });
  }

  // Text with marks becomes runs, mentions and emoji; a line end within it becomes a break.
  private text(value: string, format: number, into: Inline[]): void {
    const lines = value.split("\n");
    lines.forEach((line, index) => {
      if (index > 0) {
        into.push({ type: "break" });
      }
      into.push(...namedLine(line, this.picks, format));
    });
  }

  private inlines(nodes: readonly MarkdownNode[], format: number, into: Inline[]): void {
    nodes.forEach((node, index) => {
      switch (node.type) {
        case "text": {
          const before = nodes[index - 1];
          const cut = before?.type === "link" && MARK_CUT.test(before.url ?? "");
          this.text(cut ? (node.value ?? "").replace(/^>/u, "") : (node.value ?? ""), format, into);
          break;
        }
        case "emphasis":
          this.inlines(node.children ?? [], format | ITALIC, into);
          break;
        case "strong":
          this.inlines(node.children ?? [], format | BOLD, into);
          break;
        case "delete":
          this.inlines(node.children ?? [], format | STRIKETHROUGH, into);
          break;
        case "inlineCode":
          into.push({ type: "text", text: this.plain(node.value ?? ""), format: format | CODE });
          break;
        case "inlineMath":
          into.push({ type: "formula", source: this.plain(node.value ?? ""), format });
          break;
        case "break":
          into.push({ type: "break" });
          break;
        case "link": {
          const inner: Inline[] = [];
          this.inlines(node.children ?? [], format, inner);
          const start = node.position?.start.offset;
          const url = this.plain(node.url ?? "");
          // `[…](…)` names its text; an address written as itself (`<…>` or bare) shows the address. The parser finds
          // some bare addresses only after reading (next to code, an email address): those have no place in the text.
          const auto = start === undefined || this.source[start] !== "[";
          // A line break in the text of a link: a line of the editor is a paragraph, so the link goes on in the next one.
          let children: LinkInline[] = [];
          const flush = (): void => {
            const runs = children.filter((run) => run.type !== "text" || run.text !== "");
            if (runs.length > 0) {
              into.push({ type: "link", url, auto, children: runs });
            }
            children = [];
          };
          for (const inline of inner) {
            if (inline.type === "break") {
              flush();
              into.push(inline);
            } else {
              children.push(
                inline.type === "text" || inline.type === "emoji" || inline.type === "formula"
                  ? inline
                  : inline.type === "mention"
                    ? // A name keeps its own format, as a run of text would.
                      { type: "text", text: withoutMarks(pickText(inline.pick)), format: inline.format }
                    : { type: "text", text: "", format },
              );
            }
          }
          flush();
          break;
        }
        default:
          if (node.value !== undefined) {
            this.text(node.value, format, into);
          } else {
            this.inlines(node.children ?? [], format, into);
          }
      }
    });
  }

  private phrasing(node: MarkdownNode): Inline[] {
    const into: Inline[] = [];
    this.inlines(node.children ?? [], 0, into);
    return joinRuns(into);
  }

  // A paragraph is a line of the editor per line of its text.
  private lines(node: MarkdownNode): Block[] {
    const lines: Block[] = [];
    let line: Inline[] = [];
    for (const inline of this.phrasing(node)) {
      if (inline.type === "break") {
        lines.push({ type: "line", children: line });
        line = [];
      } else {
        line.push(inline);
      }
    }
    lines.push({ type: "line", children: line });
    return lines;
  }

  // What a list item holds besides its text and the list below it becomes text, line by line: the editor's items hold
  // one run of text. A formula stays one, on a line within the text.
  private itemText(node: MarkdownNode, into: Inline[]): void {
    switch (node.type) {
      case "paragraph":
      case "heading":
        into.push(...this.phrasing(node));
        break;
      case "tableRow":
        (node.children ?? []).forEach((cell, index) => {
          into.push({ type: "text", text: index === 0 ? "" : " | ", format: 0 }, ...this.phrasing(cell));
        });
        break;
      case "math": {
        const source = this.plain(node.value ?? "");
        into.push(
          source.trim() === "" || source.includes("$$")
            ? { type: "text", text: source.replace(/\s*\n\s*/gu, " "), format: 0 }
            : { type: "formula", source, format: 0 },
        );
        break;
      }
      case "code":
        (node.value ?? "").split("\n").forEach((line, index) => {
          if (index > 0) {
            into.push({ type: "break" });
          }
          into.push({ type: "text", text: this.plain(line), format: CODE });
        });
        break;
      default:
        (node.children ?? []).forEach((child, index) => {
          if (index > 0) {
            into.push({ type: "break" });
          }
          this.itemText(child, into);
        });
    }
  }

  private list(node: MarkdownNode): ListBlock {
    const items: ListItem[] = [];
    for (const itemNode of node.children ?? []) {
      const children: Inline[] = [];
      // The editor nests one list in an item, below its text: further lists below the item join it.
      const nested: ListBlock[] = [];
      let previous: MarkdownNode | null = null;
      for (const child of itemNode.children ?? []) {
        if (child.type === "list") {
          nested.push(this.list(child));
          continue;
        }
        if (previous !== null) {
          // A blank line between two paragraphs of an item: an empty line of its text.
          const blank = (child.position?.start.line ?? 0) - (previous.position?.end.line ?? 0) > 1;
          children.push({ type: "break" }, ...(blank ? [{ type: "break" } as const] : []));
        }
        this.itemText(child, children);
        previous = child;
      }
      const [first, ...more] = nested;
      items.push({
        children: trimRuns(children),
        list: first === undefined ? null : { ...first, items: [first.items, ...more.map((list) => list.items)].flat() },
      });
    }
    return {
      type: "list",
      ordered: node.ordered === true,
      start: node.start ?? 1,
      // The rendering sets a list apart where it or one of its items is spread.
      spread: node.spread === true || (node.children ?? []).some((item) => item.spread === true),
      items,
    };
  }

  // One block of Markdown: a paragraph is a line per line of text.
  private block(node: MarkdownNode): Block[] {
    switch (node.type) {
      case "paragraph":
        return this.lines(node);
      case "list":
        return [this.list(node)];
      case "heading":
        return [{ type: "heading", level: headingLevel(node.depth ?? 1), children: this.phrasing(node) }];
      case "table":
        return [
          {
            type: "table",
            align: [...(node.align ?? [])],
            rows: (node.children ?? []).map((row) => (row.children ?? []).map((cell) => this.phrasing(cell))),
          },
        ];
      case "math":
        return [{ type: "formula", source: this.plain(node.value ?? "") }];
      case "blockquote":
        return [{ type: "quote", children: this.blocks(node.children ?? [], false) }];
      case "code":
        return [
          {
            type: "code",
            // A name in the info string is text there too.
            language: this.plain([node.lang, node.meta].filter(Boolean).join(" ")),
            text: this.plain(node.value ?? ""),
          },
        ];
      default: {
        // Nothing else is read (markdown-syntax.ts); its text stays.
        const into: Inline[] = [];
        this.inlines([node], 0, into);
        return [{ type: "line", children: trimRuns(into.filter((inline) => inline.type !== "break")) }];
      }
    }
  }

  // The blocks of a sequence (the text, a quote), with an empty line for each blank line the text has between them
  // beyond the one Markdown needs there. `spelled`: the parts are remembered with their spelling.
  blocks(nodes: readonly MarkdownNode[], spelled: boolean): Block[] {
    const blocks: Block[] = [];
    let previous: { node: MarkdownNode; blocks: Block[] } | null = null;
    for (const node of nodes) {
      const own = this.block(node);
      if (previous !== null) {
        const blank = (node.position?.start.line ?? 0) - this.endLine(previous.node) - 1;
        const before = previous.blocks[previous.blocks.length - 1];
        const after = own[0];
        const needed =
          before !== undefined && after !== undefined && needsBlankLine(before, after, this.spelling(node)) ? 1 : 0;
        for (let line = 0; line < blank - needed; line += 1) {
          blocks.push(EMPTY_LINE);
        }
      }
      if (spelled) {
        this.remember(node, own);
      }
      blocks.push(...own);
      previous = { node, blocks: own };
    }
    return blocks;
  }

  // The last line of a block that holds some of it: in a quote, the parser counts the blank lines after a list to it.
  private endLine(node: MarkdownNode): number {
    const end = node.position?.end.line ?? 0;
    const trailing = /(?:\n[ \t>]*)+$/u.exec(this.spelling(node))?.[0] ?? "";
    return end - (trailing.match(/\n/gu)?.length ?? 0);
  }

  // The Markdown of a block as the text spells it.
  private spelling(node: MarkdownNode): string {
    return this.source.slice(node.position?.start.offset ?? 0, node.position?.end.offset ?? 0);
  }

  private remember(node: MarkdownNode, blocks: Block[]): void {
    if (node.position?.start.offset === undefined || node.position.end.offset === undefined) {
      return;
    }
    const key = fingerprint(blocks);
    const part = { markdown: this.spelling(node), picks: this.picks, index: this.remembered };
    this.remembered += 1;
    this.parts.set(key, [...(this.parts.get(key) ?? []), part]);
  }
}

// Leading and trailing spaces of a line show nothing: Markdown drops them.
function trimRuns(inlines: Inline[]): Inline[] {
  const runs = inlines.filter((inline) => inline.type !== "text" || inline.text !== "");
  const first = runs[0];
  if (first?.type === "text" && first.format === 0) {
    runs[0] = { ...first, text: first.text.replace(/^[ \t]+/u, "") };
  }
  return runs.filter((inline) => inline.type !== "text" || inline.text !== "");
}

// The text with marks in place of the names its ranges stand for and of its emoji; those that no longer fit are left
// out.
export function markNames(
  text: string,
  ranges: readonly MentionRange[],
  emoji: readonly EmojiAt[],
): { marked: string; picks: NamePick[] } {
  // A noncharacter the person brought along would be read as a name.
  const clean = withoutMarks(text);
  const named: { at: number; pick: NamePick }[] = [
    ...ranges.map(({ at, kind, id, name }) => ({ at, pick: { kind, id, name } })),
    ...emoji.map(({ at, name }) => ({ at, pick: { kind: "emoji" as const, name } })),
  ];
  const picks: NamePick[] = [];
  let marked = "";
  let end = 0;
  for (const { at, pick } of named.sort((left, right) => left.at - right.at)) {
    const name = nameText(pick);
    // A name may hold such a character too (one unit, as its stand-in): it is the name all the same.
    if (at < end || !clean.startsWith(withoutMarks(name), at)) {
      continue;
    }
    marked += clean.slice(end, at) + markOf(picks.length);
    picks.push(pick);
    end = at + name.length;
  }
  return { marked: marked + clean.slice(end), picks };
}

// Reads Markdown with marks into blocks and remembers how each part of it is spelled. `formulas` is whether the Space
// has them: otherwise `$$` is text.
export function readMarked(
  marked: string,
  picks: readonly NamePick[],
  formulas: boolean,
): { blocks: Block[]; parts: Map<string, SourcePart[]>; tableRefused: boolean } {
  const reader = new Reader(marked, picks);
  const root = syntaxTree(marked, formulas) as MarkdownNode | null;
  if (root === null) {
    // What the rendering shows as typed (markdown-syntax.ts) is text line by line in the editor too.
    return { blocks: plainLines(marked, picks), parts: reader.parts, tableRefused: false };
  }
  const children = root.children ?? [];
  const blocks = reader.blocks(children, true);
  // Blank lines before and after the text are empty lines of the editor; a text without a block is all of them.
  const lineCount = marked.split("\n").length;
  const first = children[0];
  const last = children[children.length - 1];
  const before = first === undefined ? lineCount : (first.position?.start.line ?? 1) - 1;
  const after = last === undefined ? 0 : lineCount - (last.position?.end.line ?? lineCount);
  return {
    blocks: [
      ...Array.from({ length: before }, () => EMPTY_LINE),
      ...blocks,
      ...Array.from({ length: after }, () => EMPTY_LINE),
    ],
    parts: reader.parts,
    tableRefused: root.data?.tableRefused === true,
  };
}

// A line of text with marks, all in one format.
function namedLine(line: string, picks: readonly NamePick[], format: number): Inline[] {
  const inlines: Inline[] = [];
  let end = 0;
  for (const { index, length, pick } of marksIn(line, picks)) {
    inlines.push({ type: "text", text: line.slice(end, index), format });
    if (pick !== undefined) {
      inlines.push(
        pick.kind === "emoji" ? { type: "emoji", name: pick.name, format } : { type: "mention", pick, format },
      );
    }
    end = index + length;
  }
  inlines.push({ type: "text", text: line.slice(end), format });
  return inlines;
}

function plainLines(marked: string, picks: readonly NamePick[]): Block[] {
  return marked.split("\n").map((line): Block => {
    const children = namedLine(line, picks, 0);
    return { type: "line", children: children.filter((inline) => inline.type !== "text" || inline.text !== "") };
  });
}

// Reads the composer's text for the editor, with the names in it and the emoji: the places where they go out as such
// (`emojiPlaces` in mentions.ts).
export function readField(
  text: string,
  ranges: readonly MentionRange[],
  emoji: readonly EmojiAt[],
  formulas: boolean,
): Reading {
  const { marked, picks } = markNames(text, ranges, emoji);
  const { blocks, parts, tableRefused } = readMarked(marked, picks, formulas);
  const kept = unmark(marked, picks);
  return {
    blocks,
    source: { text, ranges: kept.ranges, emoji: kept.emoji, whole: fingerprint(blocks), parts },
    tableRefused,
  };
}
