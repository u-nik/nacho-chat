import { type CodeLanguage, codeLanguage } from "./code-language.ts";
import { type MentionPart, splitMentions } from "./mentions.ts";

// Die Teilmenge von Markdown, die eine Nachricht darstellt (Spezifikation 3.7): Alles andere bleibt der Text, der getippt wurde.

// Was der Parser gar nicht erst liest: HTML, Überschriften, Linien, Bilder, Tabellen, Aufgabenlisten, Fußnoten und Verweis-Definitionen (die ohne Darstellung verschwänden).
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
] as const;

interface SyntaxSettings {
  micromarkExtensions?: unknown[];
}

// remark-Plugin: schaltet die Syntax ab, die nicht zur Teilmenge gehört. Der Parser liest seine Erweiterungen aus `micromarkExtensions`, wie remark-gfm sie dort einträgt.
export function restrictSyntax(this: { data: () => object }): void {
  const settings: SyntaxSettings = this.data();
  const extensions = settings.micromarkExtensions ?? [];
  settings.micromarkExtensions = extensions;
  extensions.push({ disable: { null: [...DISABLED_CONSTRUCTS] } });
}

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
