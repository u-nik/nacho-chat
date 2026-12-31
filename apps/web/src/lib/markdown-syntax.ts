import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import {
  MARKDOWN_DEPTH_MAX,
  MARKDOWN_LENGTH_MAX,
  MARKDOWN_READINGS_MAX,
  MARKDOWN_SYNC_LENGTH,
} from "../constants/chat.ts";
import { structureSyntax } from "./markdown-structure.ts";

// Which Markdown syntax a message knows (specification 3.7), whether a text can be rendered with it and what in it is
// code. Whoever needs to know asks the same parser here as the rendering does, instead of interpreting fences and
// backticks a second time.

// What the parser does not read at all: HTML, underlined headings, thematic breaks, images, task lists, footnotes and
// link reference definitions (which would disappear without rendering). Headings (`headingAtx`) and tables are read by
// constructs of their own instead, with the limits of a message (markdown-structure.ts).
const DISABLED_CONSTRUCTS = [
  "htmlFlow",
  "htmlText",
  "headingAtx",
  "setextUnderline",
  "thematicBreak",
  "labelStartImage",
  "definition",
  "table",
  "tasklistCheck",
  "gfmFootnoteDefinition",
  "gfmFootnoteCall",
  "gfmPotentialFootnoteCall",
] as const;

interface SyntaxSettings {
  micromarkExtensions?: unknown[];
}

// remark plugin: turns off the syntax that does not belong to the subset. The parser reads its extensions from
// `micromarkExtensions`, where remark-gfm registers them.
export function restrictSyntax(this: { data: () => object }): void {
  const settings: SyntaxSettings = this.data();
  const extensions = settings.micromarkExtensions ?? [];
  settings.micromarkExtensions = extensions;
  extensions.push({ disable: { null: [...DISABLED_CONSTRUCTS] } });
}

// The syntax of a message for everyone who reads it: the rendering (message-body.tsx) and `readMarkdown`. One list for
// both, so that they do not drift apart.
export const SYNTAX_PLUGINS = [remarkGfm, restrictSyntax, structureSyntax];

const parser = unified().use(remarkParse).use(SYNTAX_PLUGINS);

// A node of the parsed text (mdast), as far as whoever reads it here needs it.
export interface SyntaxNode {
  type: string;
  position?: { start: { offset?: number | undefined }; end: { offset?: number | undefined } } | undefined;
  // Of a table: how each of its columns is aligned.
  align?: readonly (string | null)[] | null | undefined;
  children?: SyntaxNode[];
}

export type CodeRange = readonly [start: number, end: number];

// What the parser reads from a text.
export interface Reading {
  // Whether the text can be rendered as Markdown. Otherwise it is shown as typed, and nothing in it is code.
  markdown: boolean;
  // Where code is, from front to back, each with start and end (exclusive): code blocks including their fences, inline
  // code including its backticks, what only its indentation makes code, and formulas including their dollar signs.
  code: readonly CodeRange[];
}

// What counts as code for whoever reads a text (specification 3.7): what stands in it is no mention, emoji, keyword or
// address.
const CODE = new Set(["code", "inlineCode", "math", "inlineMath"]);

// A text that is shown as text: without Markdown, without code.
export const PLAIN: Reading = { markdown: false, code: [] };

function read(text: string): Reading {
  let root: SyntaxNode;
  try {
    root = parser.parse(text);
  } catch {
    // The parser works recursively in places: it fails on thousands of nested lists itself, at the limit of the call
    // stack.
    return PLAIN;
  }
  // A character at the start that only marks the byte order (U+FEFF) is skipped by the parser and not counted.
  const skipped = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const code: [number, number][] = [];
  // Without recursion: the text determines how deep the tree goes.
  const open: { node: SyntaxNode; depth: number }[] = [{ node: root, depth: 0 }];
  for (let next = open.pop(); next !== undefined; next = open.pop()) {
    const { node, depth } = next;
    if (depth > MARKDOWN_DEPTH_MAX) {
      return PLAIN;
    }
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (CODE.has(node.type) && start !== undefined && end !== undefined) {
      code.push([start + skipped, end + skipped]);
    }
    for (const child of node.children ?? []) {
      open.push({ node: child, depth: depth + 1 });
    }
  }
  return { markdown: true, code: code.sort((left, right) => left[0] - right[0]) };
}

// The tree the parser reads from a text, for the rich-text composer (src/lib/rich-text/): null where the rendering
// would show the text as typed (parseReading). Like readMarkdown only for the person's own texts. Its offsets count in
// the text as given, a skipped mark of the byte order included (read).
export function syntaxTree(text: string): SyntaxNode | null {
  if (text.length > MARKDOWN_LENGTH_MAX) {
    return null;
  }
  let root: SyntaxNode;
  try {
    root = parser.parse(text);
  } catch {
    return null;
  }
  const skipped = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const open: { node: SyntaxNode; depth: number }[] = [{ node: root, depth: 0 }];
  for (let next = open.pop(); next !== undefined; next = open.pop()) {
    if (next.depth > MARKDOWN_DEPTH_MAX) {
      return null;
    }
    const position = next.node.position;
    if (skipped > 0 && position !== undefined) {
      position.start.offset = position.start.offset === undefined ? undefined : position.start.offset + skipped;
      position.end.offset = position.end.offset === undefined ? undefined : position.end.offset + skipped;
    }
    for (const child of next.node.children ?? []) {
      open.push({ node: child, depth: next.depth + 1 });
    }
  }
  return root;
}

// What the page last read itself (src/lib/markdown-reader.ts remembers what the worker says): the history draws the
// same texts again and again while scrolling, and the rendering then reads each one again itself.
const readings = new Map<string, Reading>();

// Reads a text as the rendering would read it and says whether the rendering may show it. A text does not count as
// Markdown if its tree goes deeper than allowed (nested quotes, lists, emphasis), if the parser fails on it, or if it
// is far longer than a message may be: the rendering behind it works recursively, and a single such message would
// otherwise take the history away from everyone who opens the conversation. Without memory: the worker reads the same
// way (src/lib/markdown-worker.ts).
export function parseReading(text: string): Reading {
  return text.length > MARKDOWN_LENGTH_MAX ? PLAIN : read(text);
}

// What has already been read for a text; undefined if nothing yet.
export function knownReading(text: string): Reading | undefined {
  return text.length > MARKDOWN_LENGTH_MAX ? PLAIN : readings.get(text);
}

// Remembers in `store` what has been read for a text; the oldest entry goes when there are too many.
export function remember(store: Map<string, Reading>, text: string, reading: Reading): void {
  if (store.size >= MARKDOWN_READINGS_MAX && !store.has(text)) {
    for (const oldest of store.keys()) {
      store.delete(oldest);
      break;
    }
  }
  store.set(text, reading);
}

// Forgets a text that must not be kept once it is no longer shown.
export function forgetReading(text: string): void {
  readings.delete(text);
}

// Remembers what the page has read for a text (readMarkdown).
export function rememberReading(text: string, reading: Reading): void {
  remember(readings, text, reading);
}

// Reads a text right away, on the page, and remembers the result (parseReading). For texts that the person types; what
// others wrote is read by the worker with a time limit above MARKDOWN_SYNC_LENGTH characters
// (src/lib/markdown-reader.ts).
export function readMarkdown(text: string): Reading {
  const known = knownReading(text);
  if (known !== undefined) {
    return known;
  }
  const reading = parseReading(text);
  rememberReading(text, reading);
  return reading;
}

// Without one of these there is no code: backticks, a fence of tildes, an indentation of four spaces, two dollar signs.
// Most texts have none of them and are not read for this at all.
const MAY_HOLD_CODE = /[`\t]|~~~| {4}|\$\$/u;

// Where code is in the text (Reading.code).
export function codeRanges(text: string): readonly CodeRange[] {
  return MAY_HOLD_CODE.test(text) ? readMarkdown(text).code : [];
}

// Where code is in the text, as far as that is known without waiting: of a long text that nobody has read yet, only its
// beginning is read. For summaries of other people's texts that send nothing back to the server.
export function knownCodeRanges(text: string): readonly CodeRange[] {
  if (!MAY_HOLD_CODE.test(text)) {
    return [];
  }
  return (knownReading(text) ?? readMarkdown(text.slice(0, MARKDOWN_SYNC_LENGTH))).code;
}
