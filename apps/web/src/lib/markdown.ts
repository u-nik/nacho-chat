import { FORMULA_LENGTH_MAX, FORMULAS_LENGTH_MAX, FORMULAS_MAX } from "../constants/chat.ts";
import { type CodeLanguage, codeLanguage } from "./code-language.ts";
import { type KeywordSet, keywordPlaces, type SpokenWord, wordRows } from "./keywords.ts";
import { type MentionPart, splitMentions } from "./mentions.ts";
import { matchPattern, splitMatches } from "./search.ts";
import { lengthOf } from "./text.ts";

// What the parsed Markdown of a message becomes (specification 3.7). Which syntax the parser reads in the first place
// is defined in markdown-syntax.ts.

// The elements that may arise from a message; anything else that would arise becomes its content.
export const MARKDOWN_ELEMENTS = [
  "p",
  "br",
  "strong",
  "em",
  "del",
  "code",
  "pre",
  "blockquote",
  "ul",
  "ol",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "a",
  // Only for mentions (markMentions): the parser does not read HTML, so no `span` arises from the text of a message.
  "span",
  // Only for search matches (matchMarker) and keywords (keywordMarker), for the same reason.
  "mark",
  // Only for formulas (drawFormulas), which the rendering makes of it.
  "var",
] as const;

interface MarkdownNode {
  type: string;
  value?: string;
  children?: MarkdownNode[];
  // How the node appears as an element (mdast-util-to-hast).
  data?: { hName: string; hProperties: Record<string, string>; hChildren?: MarkdownNode[] };
}

function splitLines(node: MarkdownNode): MarkdownNode[] {
  if (node.type !== "text" || node.value === undefined || !node.value.includes("\n")) {
    return [node];
  }
  const nodes: MarkdownNode[] = [];
  node.value.split("\n").forEach((line, index) => {
    if (index > 0) {
      nodes.push({ type: "break" });
    }
    if (line !== "") {
      nodes.push({ type: "text", value: line });
    }
  });
  return nodes;
}

function breakLinesIn(node: MarkdownNode): void {
  if (node.children === undefined) {
    return;
  }
  node.children = node.children.flatMap(splitLines);
  for (const child of node.children) {
    breakLinesIn(child);
  }
}

// remark plugin: a line break in the text is one in the rendering; Markdown alone would turn it into a space.
export function breakLines(): (tree: MarkdownNode) => void {
  return breakLinesIn;
}

function mentionProperties(part: Exclude<MentionPart, { kind: "text" }>): Record<string, string> {
  switch (part.kind) {
    case "member":
      return { dataMention: "member", dataId: part.id };
    case "group":
      return { dataMention: "group", dataId: part.id };
    case "conversation":
      return { dataMention: "conversation", dataId: part.id };
    case "all":
      return { dataMention: part.scope };
    case "emoji":
      return { dataMention: "emoji", dataId: part.id };
  }
}

function splitTokens(node: MarkdownNode): MarkdownNode[] {
  if (node.type !== "text" || node.value === undefined || !node.value.includes("<")) {
    return [node];
  }
  let at = 0;
  const source = node.value;
  return splitMentions(source).map((part): MarkdownNode => {
    if (part.kind === "text") {
      at += part.text.length;
      return { type: "text", value: part.text };
    }
    // The ID itself stays as content: it appears where nobody knows a name for it.
    const end = source.indexOf(">", at) + 1;
    const token = source.slice(at, end);
    at = end;
    return {
      type: "mention",
      data: { hName: "span", hProperties: mentionProperties(part) },
      children: [{ type: "text", value: token }],
    };
  });
}

function markMentionsIn(node: MarkdownNode): void {
  if (node.children === undefined) {
    return;
  }
  node.children = node.children.flatMap(splitTokens);
  for (const child of node.children) {
    if (child.type !== "mention") {
      markMentionsIn(child);
    }
  }
}

// remark plugin: IDs of mentions and channels in the text (src/lib/mentions.ts) become elements of their own, which the
// rendering replaces with names. In code, an ID stays what was typed: there the text is the node's value, not a text
// node.
export function markMentions(): (tree: MarkdownNode) => void {
  return markMentionsIn;
}

function markMatchesIn(node: MarkdownNode, pattern: RegExp): void {
  if (node.children === undefined) {
    return;
  }
  node.children = node.children.flatMap((child): MarkdownNode[] => {
    if (child.type !== "text" || child.value === undefined) {
      return [child];
    }
    return splitMatches(child.value, pattern).map(
      (part): MarkdownNode =>
        part.match
          ? {
              type: "match",
              data: { hName: "mark", hProperties: {} },
              children: [{ type: "text", value: part.text }],
            }
          : { type: "text", value: part.text },
    );
  });
  for (const child of node.children) {
    // An ID is not text that someone wrote; a match is already marked.
    if (child.type !== "mention" && child.type !== "match") {
      markMatchesIn(child, pattern);
    }
  }
}

// remark plugin for the words that matched the search: where they are in the text, they become elements of their own,
// which the rendering highlights. Code stays as it is: there the text is the node's value. Runs after markMentions.
export function matchMarker(words: readonly string[]): () => (tree: MarkdownNode) => void {
  const pattern = matchPattern(words);
  return () => (tree) => {
    if (pattern !== null) {
      markMatchesIn(tree, pattern);
    }
  };
}

interface PlacedWord extends SpokenWord {
  node: MarkdownNode;
}

// The words of a paragraph in rows: code, a formula, a mention and an address end one, markup and line breaks do not.
function rowsOf(paragraph: MarkdownNode): PlacedWord[][] {
  const rows: PlacedWord[][] = [[]];
  const read = (node: MarkdownNode) => {
    if (node.type === "text" && node.value !== undefined) {
      wordRows(node.value).forEach((words, index) => {
        const placed = words.map((word) => ({ ...word, node }));
        if (index === 0) {
          rows.at(-1)?.push(...placed);
        } else {
          rows.push(placed);
        }
      });
    } else if (node.type === "inlineCode" || node.type === "inlineMath" || node.type === "mention") {
      rows.push([]);
    } else {
      node.children?.forEach(read);
    }
  };
  read(paragraph);
  return rows;
}

interface MarkedRange {
  start: number;
  end: number;
}

// Where keywords are in the text nodes of a paragraph: a keyword of several words that markup parts is in several.
function keywordRanges(paragraph: MarkdownNode, keywords: KeywordSet): Map<MarkdownNode, MarkedRange[]> {
  const ranges = new Map<MarkdownNode, MarkedRange[]>();
  for (const row of rowsOf(paragraph)) {
    for (const { from, to } of keywordPlaces(row, keywords)) {
      const places = new Map<MarkdownNode, MarkedRange>();
      for (const { node, start, end } of row.slice(from, to + 1)) {
        places.set(node, { start: places.get(node)?.start ?? start, end });
      }
      for (const [node, place] of places) {
        const known = ranges.get(node) ?? [];
        const last = known.at(-1);
        // Two keywords that share a word are marked as one.
        if (last !== undefined && place.start <= last.end) {
          last.end = Math.max(last.end, place.end);
        } else {
          known.push(place);
        }
        ranges.set(node, known);
      }
    }
  }
  return ranges;
}

function splitRanges(text: string, ranges: readonly MarkedRange[]): MarkdownNode[] {
  const nodes: MarkdownNode[] = [];
  let at = 0;
  for (const { start, end } of ranges) {
    if (start > at) {
      nodes.push({ type: "text", value: text.slice(at, start) });
    }
    nodes.push({
      type: "match",
      data: { hName: "mark", hProperties: { dataKeyword: "true" } },
      children: [{ type: "text", value: text.slice(start, end) }],
    });
    at = end;
  }
  if (at < text.length) {
    nodes.push({ type: "text", value: text.slice(at) });
  }
  return nodes;
}

function markRangesIn(node: MarkdownNode, ranges: ReadonlyMap<MarkdownNode, readonly MarkedRange[]>): void {
  if (node.children === undefined) {
    return;
  }
  node.children = node.children.flatMap((child): MarkdownNode[] => {
    const own = ranges.get(child);
    if (own !== undefined && child.value !== undefined) {
      return splitRanges(child.value, own);
    }
    markRangesIn(child, ranges);
    return [child];
  });
}

// What a keyword of several words does not reach beyond.
const PARAGRAPHS = new Set(["paragraph", "heading", "tableCell"]);

function markKeywordsIn(node: MarkdownNode, keywords: KeywordSet): void {
  if (!PARAGRAPHS.has(node.type)) {
    node.children?.forEach((child) => {
      markKeywordsIn(child, keywords);
    });
    return;
  }
  const ranges = keywordRanges(node, keywords);
  if (ranges.size > 0) {
    markRangesIn(node, ranges);
  }
}

// remark plugin for the person's keywords (src/lib/keywords.ts): what the server notifies them about becomes elements of
// its own, which the rendering highlights. Runs after markMentions and before breakLines: a keyword may continue on the
// next line.
export function keywordMarker(keywords: KeywordSet): () => (tree: MarkdownNode) => void {
  return () => (tree) => {
    if (keywords.size > 0) {
      markKeywordsIn(tree, keywords);
    }
  };
}

// Which formulas of a message are drawn, asked one after the other in their order: the first ones, as long as they are
// not too many or too long together, and none that is too long itself. The others appear as their source.
export function formulasThatFit(): (source: string) => boolean {
  let count = 0;
  let length = 0;
  return (source) => {
    const own = lengthOf(source);
    const fits = own <= FORMULA_LENGTH_MAX && count < FORMULAS_MAX && length + own <= FORMULAS_LENGTH_MAX;
    if (fits) {
      count += 1;
      length += own;
    }
    return fits;
  };
}

// remark plugin: formulas become elements of their own, which the rendering draws where they fit (`data-drawn`).
export function drawFormulas(): (tree: MarkdownNode) => void {
  return (tree) => {
    const fits = formulasThatFit();
    const draw = (node: MarkdownNode) => {
      if (node.type !== "math" && node.type !== "inlineMath") {
        node.children?.forEach(draw);
        return;
      }
      const value = node.value ?? "";
      node.data = {
        hName: "var",
        hProperties: { dataDisplay: node.type === "math" ? "block" : "inline", dataDrawn: String(fits(value)) },
        hChildren: [{ type: "text", value }],
      };
    };
    draw(tree);
  };
}

const SAFE_LINK = /^(?:https?:\/\/|mailto:)/i;

// Only addresses that end up on the web or in the mail client; everything else (javascript:, data:, relative paths) is
// not a link.
export function safeLinkTarget(url: string): string | null {
  const target = url.trim();
  return SAFE_LINK.test(target) ? target : null;
}

// What a person types as an address: without a scheme it is a web address.
export function withScheme(typed: string): string {
  const trimmed = typed.trim();
  if (trimmed === "") {
    return "";
  }
  // After a host, a colon before digits is a port (`example.com:8080`, `localhost:3000`), not a scheme (`tel:030…`).
  const port = /^([a-z0-9-]+\.[a-z0-9.-]+|localhost):\d/i.test(trimmed);
  return /^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !port ? trimmed : `https://${trimmed}`;
}

// For `urlTransform` of react-markdown: the rendering shows an empty address as text.
export function linkTarget(url: string): string {
  return safeLinkTarget(url) ?? "";
}

// A node of the document as the rendering passes it to a component (hast); all that matters here is what a code block
// needs of it.
interface MarkupNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: readonly MarkupNode[];
}

function textOf(node: MarkupNode): string {
  return node.type === "text" ? (node.value ?? "") : (node.children ?? []).map(textOf).join("");
}

// The formula of a `var` element that drawFormulas made.
export function formulaOf(node: MarkupNode | undefined): { source: string; display: boolean; drawn: boolean } {
  return {
    source: node === undefined ? "" : textOf(node),
    display: node?.properties?.dataDisplay === "block",
    drawn: node?.properties?.dataDrawn === "true",
  };
}

// Text and language of a code block from its `pre`: the code is in a `code` inside it, the language is its class
// `language-…`. The line feed at the end belongs to the notation, not to the code.
export function codeBlock(pre: MarkupNode | undefined): { text: string; language: CodeLanguage | null } {
  const code = pre?.children?.find((child) => child.type === "element" && child.tagName === "code");
  if (pre === undefined || code === undefined) {
    return { text: pre === undefined ? "" : textOf(pre).replace(/\n$/, ""), language: null };
  }
  const classes = code.properties?.className;
  const named = Array.isArray(classes)
    ? classes.find((name): name is string => typeof name === "string" && name.startsWith("language-"))
    : undefined;
  return { text: textOf(code).replace(/\n$/, ""), language: codeLanguage(named) };
}
