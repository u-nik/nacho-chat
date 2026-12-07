import { type CodeLanguage, codeLanguage } from "./code-language.ts";
import { type MentionPart, splitMentions } from "./mentions.ts";
import { matchPattern, splitMatches } from "./search.ts";

// Was aus dem gelesenen Markdown einer Nachricht wird (Spezifikation 3.7). Welche Syntax der Parser dafür überhaupt liest, steht in markdown-syntax.ts.

// Die Elemente, die aus einer Nachricht entstehen dürfen; was sonst entstünde, wird zu seinem Inhalt.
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
  // Nur für Mentions (markMentions): HTML liest der Parser nicht, aus dem Text einer Nachricht entsteht also kein `span`.
  "span",
  // Nur für Treffer der Suche (matchMarker), aus demselben Grund.
  "mark",
] as const;

interface MarkdownNode {
  type: string;
  value?: string;
  children?: MarkdownNode[];
  // Wie der Knoten als Element erscheint (mdast-util-to-hast).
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

// remark-Plugin: Ein Zeilenumbruch im Text ist einer in der Darstellung; Markdown allein machte daraus ein Leerzeichen.
export function breakLines(): (tree: MarkdownNode) => void {
  return breakLinesIn;
}

function mentionProperties(part: Exclude<MentionPart, { kind: "text" }>): Record<string, string> {
  switch (part.kind) {
    case "member":
      return { dataMention: "member", dataId: part.id };
    case "conversation":
      return { dataMention: "conversation", dataId: part.id };
    case "all":
      return { dataMention: part.scope };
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
    // Die Kennung selbst bleibt als Inhalt stehen: Sie erscheint, wo niemand einen Namen dafür kennt.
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

// remark-Plugin: Kennungen von Mentions und Channels im Text (src/lib/mentions.ts) werden zu eigenen Elementen, die die Darstellung durch Namen ersetzt. In Code bleibt eine Kennung, was getippt wurde: Dort steht der Text als Wert des Knotens, nicht als Textknoten.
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
    // Eine Kennung ist kein Text, den jemand geschrieben hat; ein Treffer ist schon markiert.
    if (child.type !== "mention" && child.type !== "match") {
      markMatchesIn(child, pattern);
    }
  }
}

// remark-Plugin zu den Wörtern, die zur Suche gepasst haben: Wo sie im Text stehen, werden sie zu eigenen Elementen, die die Darstellung hervorhebt. Code bleibt, wie er ist: Dort steht der Text als Wert des Knotens. Läuft nach markMentions.
export function matchMarker(words: readonly string[]): () => (tree: MarkdownNode) => void {
  const pattern = matchPattern(words);
  return () => (tree) => {
    if (pattern !== null) {
      markMatchesIn(tree, pattern);
    }
  };
}

const SAFE_LINK = /^(?:https?:\/\/|mailto:)/i;

// Nur Adressen, die im Web oder im Mailprogramm landen; alles andere (javascript:, data:, relative Pfade) ist kein Link.
export function safeLinkTarget(url: string): string | null {
  const target = url.trim();
  return SAFE_LINK.test(target) ? target : null;
}

// Für `urlTransform` von react-markdown: Eine leere Adresse zeigt die Darstellung als Text.
export function linkTarget(url: string): string {
  return safeLinkTarget(url) ?? "";
}

// Ein Knoten des Dokuments, wie die Darstellung ihn einer Komponente mitgibt (hast); hier zählt nur, was ein Codeblock davon braucht.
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

// Text und Sprache eines Codeblocks aus seinem `pre`: Der Code steht in einem `code` darin, die Sprache als dessen Klasse `language-…`. Der Zeilenvorschub am Ende gehört zur Schreibweise, nicht zum Code.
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
