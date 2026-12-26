import { type CodeLanguage, codeLanguage } from "./code-language.ts";
import { type MentionPart, splitMentions } from "./mentions.ts";
import { matchPattern, splitMatches } from "./search.ts";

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
  "a",
  // Only for mentions (markMentions): the parser does not read HTML, so no `span` arises from the text of a message.
  "span",
  // Only for search matches (matchMarker), for the same reason.
  "mark",
] as const;

interface MarkdownNode {
  type: string;
  value?: string;
  children?: MarkdownNode[];
  // How the node appears as an element (mdast-util-to-hast).
  data?: { hName: string; hProperties: Record<string, string> };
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
