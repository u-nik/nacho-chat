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
