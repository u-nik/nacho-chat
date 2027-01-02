import { MARKDOWN_LENGTH_MAX } from "../../constants/chat.ts";
import type { MentionRange } from "../mentions.ts";
import {
  type Block,
  BOLD,
  CODE,
  DELIMITER_ROW,
  fingerprint,
  formulaInLine,
  formulaText,
  type Inline,
  ITALIC,
  isBlank,
  type LinkInline,
  type ListBlock,
  normalBlocks,
  STRIKETHROUGH,
  type TableBlock,
} from "./document.ts";
import {
  markNames,
  markOf,
  marksIn,
  type NamedText,
  type NamePick,
  needsBlankLine,
  readMarked,
  type Source,
  type SourcePart,
  type Spelling,
  unmark,
} from "./read.ts";

// Writes the blocks of the rich-text composer (document.ts) as the Markdown of the composer's field: the text with the
// names of members, groups, channels and emoji and where they stand. A text that has not changed is written
// back as it was, and so is every part of it that has not changed. What changed is written as a careful person would
// type it, and read back with the parser of the rendering: only if that shows the same is it taken. Otherwise that part
// alone (a line, a paragraph, a block) is written with every sign escaped that could mean something; the parts around it
// keep how they were written, except an unchanged part that reads otherwise next to a new neighbour (`PASSES`). The
// whole text is read back first; the parts only where it does not read back as it is.

export interface Field {
  text: string;
  ranges: MentionRange[];
}

// How much is escaped: only what Markdown would otherwise read, or every sign that could mean something. The names of
// emoji stay as they are in both, and addresses (outside the text of a link) keep where they lead: an escape would keep
// an emoji text and change where a link leads. With every sign escaped, an address stands in angle brackets or with its
// first dot escaped (`escapeText`), and links as before.
type Escaping = "careful" | "full";

const ESCALATION: Record<Escaping, readonly Escaping[]> = { careful: ["careful", "full"], full: ["full"] };

// What a pass keeps as the read text spelled it: every part that has not changed; of those only the parts that meet the
// same parts as in the read text; nothing.
type Kept = "all" | "joints" | "none";

interface Pass {
  from: Escaping;
  checking: boolean;
  kept: Kept;
}

// How the whole text is written, one pass after another until it reads back as it is: first without reading each part
// written anew on its own (while a person types, the whole text is read once), then reading each one and escaping more
// where it does not read back, then with every sign escaped in every part written anew. An unchanged part can read
// otherwise next to a new neighbour (a code fence the text left open, code indented after a list): then the parts at
// each joint the read text did not have are written anew, at last every part. Where nothing reads back, `writeField`
// takes the text of a pass that read back each part, whose blocks differ least from the editor's, of two the one that
// keeps more of the read text.
const PASSES: readonly Pass[] = [
  { from: "careful", checking: false, kept: "all" },
  { from: "careful", checking: true, kept: "all" },
  { from: "full", checking: true, kept: "all" },
  { from: "careful", checking: true, kept: "joints" },
  { from: "full", checking: true, kept: "joints" },
  { from: "careful", checking: true, kept: "none" },
  { from: "full", checking: true, kept: "none" },
];

// How many blocks read back differ from the ones wanted: those of either that are not in their longest common sequence,
// as many as the shortest edit from one to the other takes (Myers, "An O(ND) difference algorithm"). The steps grow with
// the blocks times the blocks that differ, not with the blocks squared.
function differing(read: readonly Block[], wanted: readonly Block[]): number {
  const left = wanted.map((block) => fingerprint([block]));
  const right = read.map((block) => fingerprint([block]));
  const most = left.length + right.length;
  // reach[k + most + 1]: how far into `left` an edit of the length tried so far gets on diagonal k (blocks of `left`
  // passed minus blocks of `right` passed).
  const reach = new Int32Array(2 * most + 3);
  for (let edits = 0; edits <= most; edits += 1) {
    for (let k = -edits; k <= edits; k += 2) {
      // One block of `right` more (from diagonal k + 1), or one of `left` more (from k - 1), whichever gets further.
      const down = reach[k + most + 2] ?? 0;
      const across = reach[k + most] ?? 0;
      let x = k === -edits || (k !== edits && across < down) ? down : across + 1;
      let y = x - k;
      while (x < left.length && y < right.length && left[x] === right[y]) {
        x += 1;
        y += 1;
      }
      reach[k + most + 1] = x;
      if (x >= left.length && y >= right.length) {
        return edits;
      }
    }
  }
  return most;
}

const MARKS = [STRIKETHROUGH, BOLD, ITALIC] as const;

const DELIMITER: Record<number, string> = { [BOLD]: "**", [ITALIC]: "*", [STRIKETHROUGH]: "~~" };

// What Markdown counts as punctuation and as space next to a format's sign (CommonMark, "flanking").
const PUNCTUATION = /[\p{P}\p{S}]/u;
const SPACE = /\s/u;
const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/u;

// Where a sign could start something: an address in angle brackets (`<https://…>`, `<a@b.c>`), a character reference,
// a link, an address written as it is.
const AUTOLINK = /^<(?:[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*|[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+)>/u;
const REFERENCE = /^&(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});/u;
const REFERENCE_AMPERSAND = /&(?=(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});)/gu;
const ADDRESS = /(?:https?:\/\/|www\.)[^\s<]*/giu;
// The name of an emoji of the Space as the composer writes it (custom-emoji.ts): sending turns it into the emoji, so an
// escape inside would keep it text. Kept as it is wherever it still reads as text.
const SHORTCODE = /:[a-z0-9_-]+:/gu;

// What at the start of a line would begin a block: a quote, a list item, a heading.
const BULLET_START = /^[-+*](?=[ \t]|$)/u;
const ORDERED_START = /^(\d{1,9})([.)])(?=[ \t]|$)/u;
const HEADING_START = /^#{1,6}[ \t]/u;
// The signs around a formula: two dollar signs, no more and no fewer. Alone on a line, they begin one on its own lines.
const FORMULA_SIGNS = /(?<!\$)\$\$(?!\$)/gu;
const FORMULA_START = /^\$\$[ \t]*$/u;
const DOLLARS = /^\$+$/u;

type CharKind = "space" | "punctuation" | "other";

// The parser looks at one UTF-16 unit: a character beyond (an emoji, say) is neither space nor punctuation to it.
function kindOf(char: string): CharKind {
  if (char === "" || SPACE.test(char)) {
    return "space";
  }
  return char.length === 1 && PUNCTUATION.test(char) ? "punctuation" : "other";
}

function lastChar(text: string): string {
  return [...text.slice(-2)].pop() ?? "";
}

function firstChar(text: string): string {
  return [...text.slice(0, 2)][0] ?? "";
}

// A character as a reference, which Markdown reads as the character but counts as punctuation next to a format's sign.
function reference(char: string): string {
  return `&#${char.codePointAt(0) ?? 0};`;
}

// A space at both edges, where the sign around a text would otherwise be read as part of it, or a space it has there
// would be dropped (Markdown drops one on each side).
function padded(text: string, sign: string): string {
  const pad =
    text.startsWith(sign) || text.endsWith(sign) || (text.startsWith(" ") && text.endsWith(" ") && text.trim() !== "")
      ? " "
      : "";
  return pad + text + pad;
}

// Text as code: the fence is longer than any run of backticks in it.
function codeSpan(text: string): string {
  const runs = new Set(text.match(/`+/gu) ?? []);
  let fence = "`";
  while (runs.has(fence)) {
    fence += "`";
  }
  return fence + padded(text, "`") + fence;
}

// Where a link leads. A character reference in it would be read as its character (`&copy;` as ©): its `&` is escaped.
function destination(url: string): string {
  if (/^[^\s()<>\\]*$/u.test(url)) {
    return url.replace(REFERENCE_AMPERSAND, "\\&");
  }
  return `<${url.replace(/[<>\\]/gu, "\\$&").replace(REFERENCE_AMPERSAND, "\\&")}>`;
}

// Where in a text addresses stand: inside them nothing is escaped, they become links as they are. Likewise the names of
// emoji (`SHORTCODE`).
function ranges(text: string, pattern: RegExp): [number, number][] {
  return [...text.matchAll(pattern)].map((match) => [match.index, match.index + match[0].length]);
}

// The end of an address as the parser links it: without the punctuation after it, and without a closing parenthesis
// that has no opening one (GFM, "autolinks").
function addressEnd(text: string, start: number, end: number): number {
  let last = end;
  for (;;) {
    const char = text[last - 1] ?? "";
    const part = text.slice(start, last);
    if ("?!.,:*_~".includes(char) && char !== "") {
      last -= 1;
    } else if (char === ")" && (part.match(/\)/gu)?.length ?? 0) > (part.match(/\(/gu)?.length ?? 0)) {
      last -= 1;
    } else {
      return last;
    }
  }
}

interface RunContext {
  before: string;
  after: string;
  lineStart: boolean;
  link: boolean;
  cell: boolean;
  escaping: Escaping;
}

// Escapes what in a run of text Markdown would read as something else. `before`, `after`: the characters around it in
// the line ("" at its edges); `lineStart`: the run starts the line; `link`: the run is the text of a link; `cell`: it
// stands in a table, where a pipe ends the cell; `formulas`: the Space has them, and two dollar signs mean something.
function escapeText(
  text: string,
  { before, after, lineStart, link, cell, escaping, formulas }: RunContext & { formulas: boolean },
): string {
  const chars = [...text];
  // One pair of dollar signs alone is no formula.
  const pairs = formulas ? ranges(text, FORMULA_SIGNS) : [];
  const closed = escaping === "full" || pairs.length > 1;
  // In the text of a link an address links nothing (GFM): it is text like any other there.
  const addresses = link ? [] : ranges(text, ADDRESS);
  const shortcodes = ranges(text, SHORTCODE);
  // With every sign escaped, an address next to a format's sign could take the sign in, or a reference that keeps the
  // sign apart: one with a scheme stands in angle brackets, which end it; one with `www.` only gets its first dot
  // escaped, so that the parser does not read on into what follows (the rendering links the address even so).
  const wrapped = new Map<number, number>();
  const broken = new Set<number>();
  if (escaping === "full") {
    for (const [start, end] of addresses) {
      const last = addressEnd(text, start, end);
      if (/^www\./iu.test(text.slice(start))) {
        broken.add(start + 3);
      } else if (!/[>\\]/u.test(text.slice(start, last))) {
        wrapped.set(start, last);
      }
    }
  }
  // The addresses written as they are.
  const kept = addresses.filter(([start]) => !wrapped.has(start) && !broken.has(start + 3));
  let out = "";
  let offset = 0;
  let skip = 0;
  chars.forEach((char, index) => {
    const at = offset;
    offset += char.length;
    if (at < skip) {
      return;
    }
    const until = wrapped.get(at);
    if (until !== undefined) {
      out += `<${text.slice(at, until)}>`;
      skip = until;
      return;
    }
    if (broken.has(at)) {
      out += "\\.";
      return;
    }
    const previous = index === 0 ? before : (chars[index - 1] ?? "");
    const next = index === chars.length - 1 ? after : (chars[index + 1] ?? "");
    const rest = text.slice(at);
    const inAddress = kept.some(([start, end]) => at >= start && at < end);
    const inShortcode = shortcodes.some(([start, end]) => at > start && at < end - 1);
    const spaced = kindOf(previous) === "space" && kindOf(next) === "space";
    let escaped: boolean;
    switch (char) {
      case "\\":
        // At the end of a run, the sign of a format may follow.
        escaped = index === chars.length - 1 || ASCII_PUNCTUATION.test(next);
        break;
      case "`":
        escaped = true;
        break;
      case "*":
      case "~":
        escaped = !inAddress && (escaping === "full" || !spaced);
        break;
      case "_": {
        // Within a word, `_` formats nothing.
        const inWord = kindOf(previous) === "other" && kindOf(next) === "other";
        escaped = !inAddress && (escaping === "full" ? !(inShortcode && inWord) : !inShortcode && !spaced && !inWord);
        break;
      }
      case "[":
        escaped = link || (!inAddress && (escaping === "full" || /\]\(/u.test(rest)));
        break;
      case "]":
        escaped = link || (!inAddress && escaping === "full");
        break;
      case "<":
        escaped = escaping === "full" || AUTOLINK.test(rest);
        break;
      case "&":
        escaped = REFERENCE.test(rest) || (escaping === "full" && !inAddress);
        break;
      case "|":
        escaped = cell || (escaping === "full" && !inAddress);
        break;
      case "$":
        // Right beside a formula, the signs would be read as some of its own.
        escaped =
          formulas &&
          ((closed && pairs.some(([start]) => at === start)) ||
            (before === "$" && DOLLARS.test(text.slice(0, offset))) ||
            (after === "$" && DOLLARS.test(rest)));
        break;
      case ">":
      case "!":
      case "#":
        escaped = escaping === "full" && !inAddress;
        break;
      default:
        escaped = false;
    }
    out += escaped ? `\\${char}` : char;
  });
  if (!lineStart) {
    return out;
  }
  // At the start of a line: a quote, a list item, a heading, a formula on its own lines.
  if (
    out.startsWith(">") ||
    BULLET_START.test(out) ||
    HEADING_START.test(out) ||
    (formulas && after === "" && FORMULA_START.test(out))
  ) {
    return `\\${out}`;
  }
  return out.replace(ORDERED_START, "$1\\$2");
}

// The format all text of an inline has, as far as Markdown marks it around it.
function outerFormat(inline: Inline): number {
  if (inline.type === "link") {
    return inline.children.reduce((format, run) => format & run.format, BOLD | ITALIC | STRIKETHROUGH);
  }
  return inline.type === "break" ? 0 : inline.format & (BOLD | ITALIC | STRIKETHROUGH);
}

// The first character an inline is written with (for escaping and for the signs of formats next to it).
function leadingChar(inline: Inline | undefined): string {
  if (inline === undefined || inline.type === "break") {
    return "";
  }
  if (inline.type === "text") {
    return (inline.format & CODE) !== 0 ? "`" : firstChar(inline.text);
  }
  return inline.type === "link" ? "[" : inline.type === "formula" ? "$" : "<";
}

// A line of a text under another one, which must not make a table of the two.
function noDelimiterRow(line: string): string {
  return DELIMITER_ROW.test(line) ? `\\${line}` : line;
}

// The signs that close and open formats between two runs. Markdown reads a sign as closing only if it follows other
// text than space, and after punctuation only if space or punctuation follows; as opening only if it precedes other text
// than space, and before punctuation only if space or punctuation precedes it. Signs of the same character in a row are
// read as one. Where a sign would not be read, the character next to it becomes a reference, which counts as
// punctuation.
function boundary(
  closing: readonly number[],
  opening: readonly number[],
  before: string,
  after: string,
): { text: string; referenceBefore: boolean; referenceAfter: boolean } {
  const runs: { text: string; closes: boolean; opens: boolean }[] = [];
  for (const [mark, opens] of [
    ...closing.map((mark) => [mark, false] as const),
    ...opening.map((mark) => [mark, true] as const),
  ]) {
    const sign = DELIMITER[mark] ?? "";
    const last = runs[runs.length - 1];
    if (last !== undefined && last.text[0] === sign[0]) {
      last.text += sign;
      last.closes ||= !opens;
      last.opens ||= opens;
    } else {
      runs.push({ text: sign, closes: !opens, opens });
    }
  }
  let referenceBefore = false;
  let referenceAfter = false;
  let beforeKind = kindOf(before);
  let afterKind = kindOf(after);
  // A format closed and opened again around a space (formats that overlap): the space becomes a reference.
  if (runs[0]?.closes === true && beforeKind === "space" && before !== "") {
    referenceBefore = true;
    beforeKind = "punctuation";
  }
  if (runs[runs.length - 1]?.opens === true && afterKind === "space" && after !== "") {
    referenceAfter = true;
    afterKind = "punctuation";
  }
  for (let pass = 0; pass < 2; pass += 1) {
    runs.forEach((run, index) => {
      const previous = index === 0 ? beforeKind : "punctuation";
      const next = index === runs.length - 1 ? afterKind : "punctuation";
      if (run.closes && previous === "punctuation" && next === "other") {
        referenceAfter = true;
        afterKind = "punctuation";
      }
      if (run.opens && next === "punctuation" && previous === "other") {
        referenceBefore = true;
        beforeKind = "punctuation";
      }
    });
  }
  return { text: runs.map((run) => run.text).join(""), referenceBefore, referenceAfter };
}

interface Unit {
  blocks: Block[];
  markdown: string;
  // Empty lines before it.
  gap: number;
}

// The parts written anew lately, by what they are, how carefully and whether formulas count: while a person types, one
// part changes, and the others are taken as they were written, without being written and read again.
const WRITTEN = new Map<string, Spelling>();
const WRITTEN_MAX = 256;

// The sign the items of a written list begin with (`-`, `*`, `+`, or `.` and `)` after a number).
function signOf(markdown: string): string | undefined {
  return /^ {0,3}(?:\d{1,9}([.)])|([-*+]))/u.exec(markdown)?.slice(1).find(Boolean);
}

// The sign a list is written with: lists of the same kind in a row, with empty lines between them or not, are one list
// where they have the same sign. Null where the lists before and after it take both signs of its kind.
function listSign(list: ListBlock, before: string | undefined, after: string | undefined): string | null {
  return (list.ordered ? [".", ")"] : ["-", "*", "+"]).find((sign) => sign !== before && sign !== after) ?? null;
}

// A part of a sequence with the empty lines before it, and how the read text spelled it if it is the same.
interface Part {
  blocks: Block[];
  gap: number;
  spelling: SourcePart | null;
}

class Writer {
  readonly picks: NamePick[] = [];
  private readonly spellings: Map<string, SourcePart[]> | null;
  private readonly used = new Map<string, number>();
  // Whether each part written anew is read back on its own, and which unchanged parts keep their spelling (`PASSES`).
  private readonly checking: boolean;
  private readonly kept: Kept;
  private readonly formulas: boolean;

  constructor(spellings: Map<string, SourcePart[]> | null, { checking, kept }: Pass, formulas: boolean) {
    this.formulas = formulas;
    this.spellings = spellings;
    this.checking = checking;
    this.kept = kept;
  }

  // Whether Markdown reads back as the blocks.
  private readsAs(markdown: string, blocks: readonly Block[]): boolean {
    return fingerprint(readMarked(markdown, this.picks, this.formulas).blocks) === fingerprint(blocks);
  }

  // Writes a part anew, as carefully as `from` allows, and escapes more where it does not read back as it is. The last
  // attempt stands even so: only this part can be off.
  private checked(blocks: readonly Block[], from: Escaping, write: (escaping: Escaping) => string): string {
    const attempts = this.checking ? ESCALATION[from] : [from];
    let markdown = "";
    for (const escaping of attempts) {
      markdown = write(escaping);
      if (attempts.length === 1 || this.readsAs(markdown, blocks)) {
        break;
      }
    }
    return markdown;
  }

  private name(pick: NamePick): string {
    const mark = markOf(this.picks.length);
    this.picks.push(pick);
    return mark;
  }

  // How the read text spelled a part that is the same; null for a new part.
  private spelling(blocks: Block[]): SourcePart | null {
    if (this.spellings === null) {
      return null;
    }
    const key = fingerprint(blocks);
    const used = this.used.get(key) ?? 0;
    const spelling = this.spellings.get(key)?.[used];
    if (spelling === undefined) {
      return null;
    }
    this.used.set(key, used + 1);
    return spelling;
  }

  // Markdown written elsewhere, with its marks numbered anew among this text's names.
  private renumbered(spelling: Spelling): string {
    let markdown = "";
    let end = 0;
    for (const mark of marksIn(spelling.markdown, spelling.picks)) {
      markdown += spelling.markdown.slice(end, mark.index) + (mark.pick === undefined ? "" : this.name(mark.pick));
      end = mark.index + mark.length;
    }
    return markdown + spelling.markdown.slice(end);
  }

  // A part written anew, or taken as it was written lately. `sign`: a list's (`listSign`).
  private written(part: Block[], sign: string, from: Escaping): string {
    return this.cached(`${sign} ${fingerprint(part)}`, from, () =>
      part[0]?.type === "line"
        ? this.paragraph(part, from)
        : this.checked(part, from, (escaping) => this.fresh(part, sign, escaping)),
    );
  }

  // What `write` writes, or what it wrote lately for the same `what` in a pass of the same kind (`WRITTEN`).
  private cached(what: string, from: Escaping, write: () => string): string {
    // A quote written anew holds parts as the read text spelled them, as far as the pass keeps them.
    const key = `${this.checking ? "checked" : "unchecked"} ${this.kept} ${this.formulas} ${from} ${what}`;
    const known = WRITTEN.get(key);
    if (known !== undefined) {
      WRITTEN.delete(key);
      WRITTEN.set(key, known);
      return this.renumbered(known);
    }
    const markdown = write();
    WRITTEN.set(key, { markdown, picks: [...this.picks] });
    for (const old of WRITTEN.keys()) {
      if (WRITTEN.size <= WRITTEN_MAX) {
        break;
      }
      WRITTEN.delete(old);
    }
    return markdown;
  }

  // One line of text: formats as `**`, `*` and `~~` around the runs that have them, opened in the order in which they
  // end later and closed where the next run does not have them.
  line(inlines: readonly Inline[], escaping: Escaping, { link = false, lineStart = true, cell = false } = {}): string {
    let out = "";
    const open: number[] = [];
    // Where signs stand in the line, and whether they open a format.
    const signs: { start: number; end: number; opens: boolean }[] = [];
    // The character that ends at `end` becomes a reference. If an opening sign stands right before it, that sign now
    // precedes punctuation, and the character before the sign must not be other text.
    const referenceAt = (end: number): void => {
      const char = lastChar(out.slice(0, end));
      const start = end - char.length;
      // A backslash left before the reference would escape it.
      const replacement =
        ((/\\+$/u.exec(out.slice(0, start))?.[0].length ?? 0) % 2 === 1 ? "\\" : "") + reference(char);
      out = out.slice(0, start) + replacement + out.slice(end);
      for (const sign of signs) {
        if (sign.start >= end) {
          sign.start += replacement.length - char.length;
          sign.end += replacement.length - char.length;
        }
      }
      const sign = signs.find((candidate) => candidate.end === start && candidate.opens);
      if (sign !== undefined && kindOf(lastChar(out.slice(0, sign.start))) === "other") {
        referenceAt(sign.start);
      }
    };
    const reach = (from: number, mark: number): number => {
      let to = from;
      while (to < inlines.length && (outerFormat(inlines[to] as Inline) & mark) !== 0) {
        to += 1;
      }
      return to - from;
    };
    const step = (wanted: number, index: number, written: (before: string, lineStart: boolean) => string): void => {
      let keep = 0;
      while (keep < open.length && (wanted & (open[keep] ?? 0)) !== 0) {
        keep += 1;
      }
      const closing = open.splice(keep).reverse();
      const opening = MARKS.filter((mark) => (wanted & mark) !== 0 && !open.includes(mark)).sort(
        (left, right) => reach(index, right) - reach(index, left),
      );
      open.push(...opening);
      const signed = closing.length > 0 || opening.length > 0;
      let text = written(signed ? "*" : lastChar(out), lineStart && out === "" && !signed);
      if (signed) {
        const boundaryAt = boundary(closing, opening, lastChar(out), firstChar(text));
        if (boundaryAt.referenceBefore) {
          referenceAt(out.length);
        }
        if (boundaryAt.referenceAfter) {
          const char = firstChar(text);
          text = reference(char) + text.slice(char.length);
        }
        signs.push({ start: out.length, end: out.length + boundaryAt.text.length, opens: opening.length > 0 });
        out += boundaryAt.text;
      }
      out += text;
    };
    inlines.forEach((inline, index) => {
      const format = outerFormat(inline);
      const next = inlines[index + 1];
      // Where the formats change, a sign follows the inline.
      const after = (next === undefined ? 0 : outerFormat(next)) === format ? leadingChar(next) : "*";
      step(format, index, (before, start) =>
        this.inline(inline, { before, after, lineStart: start, link, cell, escaping }),
      );
    });
    step(0, inlines.length, () => "");
    return out;
  }

  private inline(inline: Inline, context: RunContext): string {
    // In a cell, every pipe is escaped, in code as well.
    const held = (markdown: string): string => (context.cell ? markdown.replaceAll("|", "\\|") : markdown);
    switch (inline.type) {
      case "text":
        return (inline.format & CODE) !== 0
          ? held(codeSpan(inline.text))
          : escapeText(inline.text, { ...context, formulas: this.formulas });
      case "formula":
        return held(formulaText(padded(inline.source, "$")));
      case "mention":
        return this.name(inline.pick);
      case "emoji":
        return this.name({ kind: "emoji", name: inline.name });
      case "link": {
        const outer = outerFormat(inline);
        const children = inline.children.map((run): LinkInline => ({ ...run, format: run.format & ~outer }));
        const text = this.line(children, context.escaping, { link: true, lineStart: false, cell: context.cell });
        return `[${text}](${held(destination(inline.url))})`;
      }
      case "break":
        return "";
    }
  }

  // The lines of a list item's text, without empty lines at its edges and with one where it has several.
  private itemLines(inlines: readonly Inline[], escaping: Escaping): string[] {
    const lines: Inline[][] = [[]];
    for (const inline of inlines) {
      if (inline.type === "break") {
        lines.push([]);
      } else {
        lines[lines.length - 1]?.push(inline);
      }
    }
    const written = lines.map((line, index) => {
      const markdown = this.line(line, escaping);
      return index === 0 ? markdown : noDelimiterRow(markdown);
    });
    while (written[0] === "") {
      written.shift();
    }
    while (written[written.length - 1] === "") {
      written.pop();
    }
    return written.filter((line, index) => line !== "" || written[index - 1] !== "");
  }

  // A list: `-` for its items, or numbers counted from its start; `sign` keeps it apart from a list of the same kind
  // right before it.
  private list(list: ListBlock, sign: string, escaping: Escaping): string {
    const lines: string[] = [];
    list.items.forEach((item, index) => {
      if (index > 0 && list.spread) {
        lines.push("");
      }
      const marker = list.ordered ? `${list.start + index}${sign}` : sign;
      const indent = " ".repeat(marker.length + 1);
      const [first, ...rest] = this.itemLines(item.children, escaping);
      const nested =
        item.list === null ? [] : this.list(item.list, item.list.ordered ? "." : "-", escaping).split("\n");
      // In a spread list, a blank line also sets an item's text apart from the list in it.
      const apart = list.spread && first !== undefined && nested.length > 0 ? [""] : [];
      lines.push(first === undefined ? marker : `${marker} ${first}`);
      for (const line of [...rest, ...apart, ...nested]) {
        lines.push(line === "" ? "" : indent + line);
      }
    });
    return lines.join("\n");
  }

  private code(block: Extract<Block, { type: "code" }>): string {
    const tilde = block.language.includes("`");
    const char = tilde ? "~" : "`";
    const longest = Math.max(
      2,
      ...[...block.text.matchAll(tilde ? /^ {0,3}(~+)/gmu : /^ {0,3}(`+)/gmu)].map((match) => match[1]?.length ?? 0),
    );
    const fence = char.repeat(longest + 1);
    return `${fence}${block.language}\n${block.text === "" ? "" : `${block.text}\n`}${fence}`;
  }

  // A heading. Signs at its end, after a space, would close it.
  private heading(block: Extract<Block, { type: "heading" }>, escaping: Escaping): string {
    const text = this.line(block.children, escaping, { lineStart: false });
    return `${"#".repeat(block.level)} ${text.replace(/(^|[ \t])(#+)$/u, "$1\\$2")}`;
  }

  private table({ align, rows }: TableBlock, escaping: Escaping): string {
    const row = (cells: readonly string[]): string => `|${cells.map((cell) => ` ${cell} `).join("|")}|`;
    const [header = "", ...body] = rows.map((cells) =>
      row(cells.map((cell) => this.line(cell, escaping, { lineStart: false, cell: true }))),
    );
    const delimiter = align.map((side) => {
      const [left, right] = [side === "left" || side === "center", side === "right" || side === "center"];
      return `${left ? ":" : "-"}-${right ? ":" : "-"}`;
    });
    return [header, row(delimiter), ...body].join("\n");
  }

  // A paragraph: whole where it reads back as it is; otherwise line by line, so that a line that needs every sign escaped
  // leaves the others as they are; at last with every sign escaped.
  private paragraph(lines: Block[], from: Escaping): string {
    const write = (line: Block, escaping: Escaping): string =>
      line.type === "line" ? this.line(line.children, escaping) : "";
    const joined = (written: readonly string[]): string =>
      written.map((line, index) => (index === 0 ? line : noDelimiterRow(line))).join("\n");
    const whole = joined(lines.map((line) => write(line, from)));
    if (!this.checking || from === "full" || this.readsAs(whole, lines)) {
      return whole;
    }
    // A line keeps how it was written while the person types in another one.
    const lined = joined(
      lines.map((line) =>
        this.cached(`line ${fingerprint([line])}`, from, () =>
          this.checked([line], from, (escaping) => write(line, escaping)),
        ),
      ),
    );
    if (this.readsAs(lined, lines)) {
      return lined;
    }
    const full = joined(lines.map((line) => write(line, "full")));
    return this.readsAs(full, lines) ? full : lined;
  }

  // Every block but a paragraph.
  private fresh(blocks: Block[], sign: string, escaping: Escaping): string {
    const [block] = blocks;
    switch (block?.type) {
      case "list":
        return this.list(block, sign, escaping);
      case "quote": {
        const inner = this.sequence(block.children, escaping);
        return inner === ""
          ? ">"
          : inner
              .split("\n")
              .map((line) => (line === "" ? ">" : `> ${line}`))
              .join("\n");
      }
      case "code":
        return this.code(block);
      case "heading":
        return this.heading(block, escaping);
      case "table":
        return this.table(block, escaping);
      case "formula":
        return `$$\n${block.source === "" ? "" : `${block.source}\n`}$$`;
      default:
        return this.paragraph(blocks, escaping);
    }
  }

  // The parts of a sequence of blocks: lines in a row form a paragraph, every other block is a part of its own.
  private units(blocks: readonly Block[], from: Escaping): { units: Unit[]; empties: number } {
    const parts: Part[] = [];
    let gap = 0;
    let paragraph: Block[] = [];
    let paragraphGap = 0;
    const add = (part: Block[], before: number): void => {
      parts.push({ blocks: part, gap: before, spelling: this.kept === "none" ? null : this.spelling(part) });
    };
    const flush = (): void => {
      if (paragraph.length > 0) {
        add(paragraph, paragraphGap);
        paragraph = [];
      }
    };
    for (const block of blocks) {
      if (isBlank(block)) {
        flush();
        gap += 1;
      } else if (block.type === "line") {
        if (paragraph.length === 0) {
          paragraphGap = gap;
          gap = 0;
        }
        paragraph.push(block);
      } else {
        flush();
        add([block], gap);
        gap = 0;
      }
    }
    flush();
    if (this.kept === "joints") {
      // Two parts that did not meet in the read text are both written anew, and so is a first part that was not first.
      const joints = parts.map((part, index) => {
        const previous = parts[index - 1];
        if (previous === undefined) {
          return part.spelling !== null && part.spelling.index !== 0;
        }
        return (
          previous.spelling === null || part.spelling === null || previous.spelling.index + 1 !== part.spelling.index
        );
      });
      joints.forEach((joint, index) => {
        const [previous, part] = [parts[index - 1], parts[index]];
        if (joint && part !== undefined) {
          part.spelling = null;
          if (previous !== undefined) {
            previous.spelling = null;
          }
        }
      });
    }
    const units: Unit[] = [];
    parts.forEach((part, index) => {
      const [block] = part.blocks;
      const previous = units[units.length - 1];
      const before = previous?.blocks[0]?.type === "list" ? signOf(previous.markdown) : undefined;
      let markdown: string;
      if (block?.type !== "list") {
        markdown = part.spelling === null ? this.written(part.blocks, "", from) : this.renumbered(part.spelling);
      } else if (part.spelling !== null && signOf(part.spelling.markdown) !== before) {
        markdown = this.renumbered(part.spelling);
      } else {
        // A new list, or one now right after a list with its sign: a sign that keeps it apart from both neighbours.
        const next = parts[index + 1];
        const after =
          next?.spelling != null && next.blocks[0]?.type === "list" ? signOf(next.spelling.markdown) : undefined;
        let sign = listSign(block, before, after);
        if (sign === null && next !== undefined) {
          // Both signs of its kind are taken around it: the list after it is written anew, with the other one.
          next.spelling = null;
          sign = listSign(block, before, undefined);
        }
        markdown = this.written(part.blocks, sign ?? (block.ordered ? "." : "-"), from);
      }
      units.push({ blocks: part.blocks, markdown, gap: part.gap });
    });
    return { units, empties: gap };
  }

  private join(units: readonly Unit[]): string {
    return units
      .map((unit, index) => {
        const previous = units[index - 1];
        const before = previous?.blocks[previous.blocks.length - 1];
        const after = unit.blocks[0];
        if (previous === undefined || before === undefined || after === undefined) {
          return unit.markdown;
        }
        const needed = needsBlankLine(before, after, unit.markdown) ? 1 : 0;
        return "\n".repeat(1 + unit.gap + needed) + unit.markdown;
      })
      .join("");
  }

  // The blocks of a quote: empty lines at its edges show nothing.
  private sequence(blocks: readonly Block[], from: Escaping): string {
    return this.join(this.units(blocks, from).units);
  }

  // The whole text: empty lines before and after it stay. `from`: how carefully the parts written anew start.
  document(blocks: readonly Block[], from: Escaping): string {
    const { units, empties } = this.units(blocks, from);
    const [first] = units;
    if (first === undefined) {
      // A text of empty lines; the editor always has one.
      return "\n".repeat(Math.max(0, empties - 1));
    }
    const before = first.gap;
    first.gap = 0;
    return "\n".repeat(before) + this.join(units) + "\n".repeat(empties);
  }
}

// Lines as they are, names as marks; null where there is more than lines.
function plainText(blocks: readonly Block[]): { marked: string; picks: NamePick[] } | null {
  const picks: NamePick[] = [];
  const lines: string[] = [];
  const mark = (pick: NamePick): string => {
    picks.push(pick);
    return markOf(picks.length - 1);
  };
  const plain = (inline: Inline): string => {
    switch (inline.type) {
      case "text":
        return inline.text;
      case "mention":
        return mark(inline.pick);
      case "emoji":
        return mark({ kind: "emoji", name: inline.name });
      case "formula":
        return formulaText(formulaInLine(inline.source));
      case "link":
        return inline.children.map(plain).join("");
      case "break":
        return "\n";
    }
  };
  for (const block of blocks) {
    if (block.type !== "line") {
      return null;
    }
    lines.push(block.children.map(plain).join(""));
  }
  return { marked: lines.join("\n"), picks };
}

// Which of the blocks (by their index) are in a part that is as the text was read: it goes out as it was spelled there.
export function unchangedBlocks(blocks: readonly Block[], source: Source | null): Set<number> {
  const unchanged = new Set<number>();
  if (source === null) {
    return unchanged;
  }
  const whole = fingerprint(blocks) === source.whole;
  // Of parts that are the same, as many as the read text had (`Writer.spelling`).
  const used = new Map<string, number>();
  let start = 0;
  while (start < blocks.length) {
    // Lines in a row form a paragraph, every other block is a part of its own.
    let end = start + 1;
    if (isLineOfText(blocks[start])) {
      while (isLineOfText(blocks[end])) {
        end += 1;
      }
    }
    const key = fingerprint(blocks.slice(start, end));
    const before = used.get(key) ?? 0;
    used.set(key, before + 1);
    if (whole || before < (source.parts.get(key)?.length ?? 0)) {
      for (let index = start; index < end; index += 1) {
        unchanged.add(index);
      }
    }
    start = end;
  }
  return unchanged;
}

function isLineOfText(block: Block | undefined): boolean {
  return block?.type === "line" && !normalBlocks([block]).every(isBlank);
}

// What was written last: while a person types, settling the emoji (editor.ts) and reporting the field's text write the
// same blocks one after the other.
let written: { whole: string; source: Source | null; formulas: boolean; field: NamedText }[] = [];
const WRITTEN_FIELDS_MAX = 4;

// Writes the editor's blocks as the field's text and where the names in it stand. `source`: what the editor read; what
// has not changed since is written back as it was. `formulas` is whether the Space has them, as it was read.
export function writeField(blocks: readonly Block[], source: Source | null, formulas: boolean): NamedText {
  const normal = normalBlocks(blocks);
  const whole = JSON.stringify(normal);
  if (source !== null && whole === source.whole) {
    return { text: source.text, ranges: source.ranges, emoji: source.emoji };
  }
  const known = written.find(
    (entry) => entry.whole === whole && entry.source === source && entry.formulas === formulas,
  );
  const field = known?.field ?? writeBlocks(normal, whole, source, formulas);
  written = [{ whole, source, formulas, field }, ...written.filter((entry) => entry !== known)].slice(
    0,
    WRITTEN_FIELDS_MAX,
  );
  return field;
}

function writeBlocks(normal: readonly Block[], whole: string, source: Source | null, formulas: boolean): NamedText {
  // A text too long for the parser shows as typed (markdown-syntax.ts): the editor read it line by line, and so it is
  // written.
  const plain = plainText(normal);
  if (plain !== null && plain.marked.length > MARKDOWN_LENGTH_MAX) {
    return unmark(plain.marked, plain.picks);
  }
  // Where no pass reads back, the text of the first checking pass whose blocks differ least (the first pass escapes no
  // part further where it does not read back), where no text can be read, the first.
  let best: { field: NamedText; differing: number } | null = null;
  // Each text written, read as it is when loaded (`readField`: the names numbered by place), so that a pass writing what
  // an earlier one wrote (in a new text every part is new) is neither read nor compared again. `read` is `null` for a
  // text too long for the parser: it reads back line by line (markdown-syntax.ts) and shows none of the blocks.
  const tried = new Map<string, { read: readonly Block[] | null; differing: number | null }>();
  for (const pass of PASSES) {
    const writer = new Writer(source?.parts ?? null, pass, formulas);
    const field = unmark(writer.document(normal, pass.from), writer.picks);
    const key = JSON.stringify(field);
    let reading = tried.get(key);
    if (reading === undefined) {
      const { marked, picks } = markNames(field.text, field.ranges, field.emoji);
      const read = marked.length > MARKDOWN_LENGTH_MAX ? null : readMarked(marked, picks, formulas).blocks;
      if (read !== null && fingerprint(read) === whole) {
        return field;
      }
      reading = { read, differing: null };
      tried.set(key, reading);
    }
    let count = Number.POSITIVE_INFINITY;
    if (pass.checking && reading.read !== null) {
      reading.differing ??= differing(reading.read, normal);
      count = reading.differing;
    }
    if (best === null || count < best.differing) {
      best = { field, differing: count };
    }
  }
  // `PASSES` is never empty: some pass has written the text.
  return best?.field ?? { text: "", ranges: [], emoji: [] };
}
