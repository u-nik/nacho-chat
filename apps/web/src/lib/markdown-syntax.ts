import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { MARKDOWN_NESTING_MAX } from "../constants/chat.ts";

// Welche Syntax von Markdown eine Nachricht kennt (Spezifikation 3.7), und was der Parser der Darstellung darin als Code liest. Wer wissen muss, wo Code steht, fragt hier denselben Parser, statt Zäune und Backticks ein zweites Mal zu deuten.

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

// Was ineinander stecken kann: Zitate und Listen.
const NESTING_CONSTRUCTS = ["blockQuote", "list"] as const;

interface SyntaxSettings {
  micromarkExtensions?: unknown[];
}

function disable(processor: { data: () => object }, constructs: readonly string[]): void {
  const settings: SyntaxSettings = processor.data();
  const extensions = settings.micromarkExtensions ?? [];
  settings.micromarkExtensions = extensions;
  extensions.push({ disable: { null: [...constructs] } });
}

// remark-Plugin: schaltet die Syntax ab, die nicht zur Teilmenge gehört. Der Parser liest seine Erweiterungen aus `micromarkExtensions`, wie remark-gfm sie dort einträgt.
export function restrictSyntax(this: { data: () => object }): void {
  disable(this, DISABLED_CONSTRUCTS);
}

// remark-Plugin: liest zusätzlich keine Zitate und Listen. Für einen Text, der tiefer verschachtelt, als sich darstellen lässt (nestsTooDeep).
export function flattenSyntax(this: { data: () => object }): void {
  disable(this, NESTING_CONSTRUCTS);
}

const LIST_MARKER = /(?:[-*+]|\d{1,9}[.)])(?=[ \t]|$)/uy;

// Ob die Zeile mehr Zitate und Listenpunkte öffnet als erlaubt. Gezählt wird großzügig, auch wo der Parser Einrückung als Code läse: Zu früh flach dargestellt schadet nicht, zu spät schon.
function opensTooMany(line: string): boolean {
  let count = 0;
  let at = 0;
  while (count <= MARKDOWN_NESTING_MAX) {
    while (line[at] === " " || line[at] === "\t") {
      at += 1;
    }
    if (line[at] === ">") {
      at += 1;
    } else {
      LIST_MARKER.lastIndex = at;
      const marker = LIST_MARKER.exec(line);
      if (marker === null) {
        return false;
      }
      at += marker[0].length;
    }
    count += 1;
  }
  return true;
}

// Ob ein Text in einer Zeile tiefer verschachtelt, als die Darstellung mitgeht. Der Parser braucht für Tausende Listenzeichen in einer Zeile Sekunden und läuft dann in die Grenze des Aufrufstapels: Eine einzige solche Nachricht nähme jedem, der die Konversation öffnet, den Verlauf. So ein Text wird ohne Zitate und Listen gelesen.
export function nestsTooDeep(text: string): boolean {
  return text.split("\n").some(opensTooMany);
}

const nested = unified().use(remarkParse).use(remarkGfm).use(restrictSyntax);
const flat = unified().use(remarkParse).use(remarkGfm).use(restrictSyntax).use(flattenSyntax);

// Ein Knoten des gelesenen Textes (mdast); hier zählt nur, was Code ist und wo es steht.
interface SyntaxNode {
  type: string;
  position?: { start: { offset?: number | undefined }; end: { offset?: number | undefined } } | undefined;
  children?: SyntaxNode[];
}

// Ohne eines davon gibt es keinen Code: Backticks, ein Zaun aus Tilden, eine Einrückung um vier Stellen. Die meisten Texte haben nichts davon und werden hier gar nicht erst gelesen.
const MAY_HOLD_CODE = /[`\t]|~~~| {4}/u;

// Wo im Text Code steht, von vorn nach hinten, je mit Anfang und Ende (ausschließlich): Codeblöcke samt ihren Zäunen, Code in der Zeile samt seinen Backticks, und was nur seine Einrückung zu Code macht.
export function codeRanges(text: string): [start: number, end: number][] {
  if (!MAY_HOLD_CODE.test(text)) {
    return [];
  }
  const ranges: [number, number][] = [];
  const root: SyntaxNode = (nestsTooDeep(text) ? flat : nested).parse(text);
  // Ohne Rekursion: Wie tief der Baum reicht, bestimmt der Text.
  const open = [root];
  for (let node = open.pop(); node !== undefined; node = open.pop()) {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if ((node.type === "code" || node.type === "inlineCode") && start !== undefined && end !== undefined) {
      ranges.push([start, end]);
    }
    for (const child of node.children ?? []) {
      open.push(child);
    }
  }
  return ranges.sort((left, right) => left[0] - right[0]);
}
