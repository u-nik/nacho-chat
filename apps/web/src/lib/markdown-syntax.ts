import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { MARKDOWN_DEPTH_MAX, MARKDOWN_LENGTH_MAX, MARKDOWN_READINGS_MAX } from "../constants/chat.ts";

// Welche Syntax von Markdown eine Nachricht kennt (Spezifikation 3.7), ob sich ein Text damit darstellen lässt und was darin Code ist. Wer das wissen muss, fragt hier denselben Parser wie die Darstellung, statt Zäune und Backticks ein zweites Mal zu deuten.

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

// Die Syntax einer Nachricht für jeden, der sie liest: die Darstellung (message-body.tsx) und `readMarkdown`. Eine Liste für beide, damit sie nicht auseinanderlaufen.
export const SYNTAX_PLUGINS = [remarkGfm, restrictSyntax];

const parser = unified().use(remarkParse).use(SYNTAX_PLUGINS);

// Ein Knoten des gelesenen Textes (mdast); hier zählt nur, was Code ist und wo es steht.
interface SyntaxNode {
  type: string;
  position?: { start: { offset?: number | undefined }; end: { offset?: number | undefined } } | undefined;
  children?: SyntaxNode[];
}

export type CodeRange = readonly [start: number, end: number];

// Was der Parser aus einem Text liest.
export interface Reading {
  // Ob sich der Text als Markdown darstellen lässt. Sonst steht er da, wie er getippt wurde, und nichts darin ist Code.
  markdown: boolean;
  // Wo Code steht, von vorn nach hinten, je mit Anfang und Ende (ausschließlich): Codeblöcke samt ihren Zäunen, Code in der Zeile samt seinen Backticks, und was nur seine Einrückung zu Code macht.
  code: readonly CodeRange[];
}

const PLAIN: Reading = { markdown: false, code: [] };

function read(text: string): Reading {
  let root: SyntaxNode;
  try {
    root = parser.parse(text);
  } catch {
    // Der Parser arbeitet stellenweise rekursiv: An Tausenden ineinander gesteckten Listen scheitert er selbst, an der Grenze des Aufrufstapels.
    return PLAIN;
  }
  // Ein Zeichen am Anfang, das nur die Bytefolge markiert (U+FEFF), überspringt der Parser und zählt es nicht mit.
  const skipped = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const code: [number, number][] = [];
  // Ohne Rekursion: Wie tief der Baum reicht, bestimmt der Text.
  const open: { node: SyntaxNode; depth: number }[] = [{ node: root, depth: 0 }];
  for (let next = open.pop(); next !== undefined; next = open.pop()) {
    const { node, depth } = next;
    if (depth > MARKDOWN_DEPTH_MAX) {
      return PLAIN;
    }
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if ((node.type === "code" || node.type === "inlineCode") && start !== undefined && end !== undefined) {
      code.push([start + skipped, end + skipped]);
    }
    for (const child of node.children ?? []) {
      open.push({ node: child, depth: depth + 1 });
    }
  }
  return { markdown: true, code: code.sort((left, right) => left[0] - right[0]) };
}

// Was zuletzt gelesen wurde: Der Verlauf zeichnet beim Rollen dieselben Texte immer wieder, und die Darstellung liest jeden danach noch einmal selbst.
const readings = new Map<string, Reading>();

// Liest einen Text, wie die Darstellung ihn läse, und sagt, ob sie ihn darstellen darf. Nicht als Markdown gilt ein Text, dessen Baum tiefer reicht als erlaubt (ineinander gesteckte Zitate, Listen, Betonungen), an dem der Parser scheitert, oder der weit länger ist, als eine Nachricht sein darf: Die Darstellung dahinter arbeitet rekursiv, und eine einzige solche Nachricht nähme sonst jedem, der die Konversation öffnet, den Verlauf.
export function readMarkdown(text: string): Reading {
  if (text.length > MARKDOWN_LENGTH_MAX) {
    return PLAIN;
  }
  const known = readings.get(text);
  if (known !== undefined) {
    return known;
  }
  const reading = read(text);
  if (readings.size >= MARKDOWN_READINGS_MAX) {
    for (const oldest of readings.keys()) {
      readings.delete(oldest);
      break;
    }
  }
  readings.set(text, reading);
  return reading;
}

// Ohne eines davon gibt es keinen Code: Backticks, ein Zaun aus Tilden, eine Einrückung um vier Stellen. Die meisten Texte haben nichts davon und werden dafür gar nicht erst gelesen.
const MAY_HOLD_CODE = /[`\t]|~~~| {4}/u;

// Wo im Text Code steht (Reading.code).
export function codeRanges(text: string): readonly CodeRange[] {
  return MAY_HOLD_CODE.test(text) ? readMarkdown(text).code : [];
}
