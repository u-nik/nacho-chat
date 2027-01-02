import { MARKDOWN_SYNC_LENGTH } from "../constants/chat.ts";
import { type EmojiNamed, type EmojiTextPart, summaryOf } from "./custom-emoji.ts";
import { type SyntaxNode, syntaxTree } from "./markdown-syntax.ts";
import { splitMentions } from "./mentions.ts";

// What the IDs in a text stand for (docs/specification.md 3.9): each function answers for one nobody knows as well.
export interface TextNames<T extends EmojiNamed> {
  member: (id: string) => string;
  group: (id: string) => string;
  channel: (id: string) => string;
  // The emoji of the Space the text shows. A token of any other stays text, as in the message (3.28).
  emoji: readonly T[];
}

interface TextNode extends SyntaxNode {
  value?: string;
  url?: string;
  children?: TextNode[];
}

// The rows of a table with the cells a message shows of them: no more than the header has.
function shownCells<T extends { align?: SyntaxNode["align"]; children?: T[] }>(table: T): T[][] {
  const columns = table.align?.length ?? 0;
  return (table.children ?? []).map((row) => (row.children ?? []).slice(0, columns));
}

// What stands on lines of its own: in one line, a space separates it from what comes before.
const BLOCKS = new Set([
  "paragraph",
  "heading",
  "code",
  "math",
  "blockquote",
  "list",
  "listItem",
  "table",
  "tableRow",
  "tableCell",
]);

// The text of a message as one line of plain text: names instead of IDs, the emoji of the Space as such, none of the
// formatting and no line breaks, at most `limit` characters. It asks the parser of the rendering what is formatting; a
// long text is read only as far as the page may read one itself (MARKDOWN_SYNC_LENGTH), and one that cannot be rendered
// stays as it was typed. `formulas` is whether the Space has them (markdown-syntax.ts).
export function plainLine<T extends EmojiNamed>(
  body: string,
  names: TextNames<T>,
  limit: number,
  formulas: boolean,
): EmojiTextPart<T>[] {
  const parts: EmojiTextPart<T>[] = [];
  const add = (text: string) => {
    const last = parts.at(-1);
    if (last?.kind === "text") {
      last.text += text;
    } else {
      parts.push({ kind: "text", text });
    }
  };
  const addText = (text: string) => {
    for (const part of splitMentions(text)) {
      switch (part.kind) {
        case "text":
          add(part.text);
          break;
        case "all":
          add(`@${part.scope}`);
          break;
        case "member":
          add(`@${names.member(part.id)}`);
          break;
        case "group":
          add(`@${names.group(part.id)}`);
          break;
        case "conversation":
          add(`#${names.channel(part.id)}`);
          break;
        case "emoji": {
          const emoji = names.emoji.find((entry) => entry.id === part.id);
          if (emoji === undefined) {
            add(`<:${part.id}>`);
          } else {
            parts.push({ kind: "emoji", emoji });
          }
          break;
        }
      }
    }
  };
  // The tree reaches no deeper than MARKDOWN_DEPTH_MAX (syntaxTree).
  const walk = (node: TextNode) => {
    if (BLOCKS.has(node.type) || node.type === "break") {
      add(" ");
    }
    if (node.type === "text") {
      addText(node.value ?? "");
    } else if (node.children === undefined) {
      // Code or a formula: whatever is in it stays as it is.
      add(node.value ?? "");
    } else if (node.type === "link" && node.children.length === 0) {
      add(node.url ?? "");
    }
    const shown = node.type === "table" ? shownCells(node).flat() : node.children;
    shown?.forEach(walk);
  };
  const read = body.slice(0, MARKDOWN_SYNC_LENGTH);
  const tree: TextNode | null = syntaxTree(read, formulas);
  if (tree === null) {
    addText(read);
  } else {
    walk(tree);
  }
  return summaryOf(parts, limit);
}

// Without one of these there is neither a heading nor a table. Most texts are not read for this at all.
const MAY_HOLD_STRUCTURE = /#|-/u;

// A stored text as it reads in one line, such as in the list of pins or of threads: the text of a heading without its
// signs, and the cells of a table one after the other. Everything else stays as it was typed, code and formulas with
// their signs, so that whoever reads on finds them again. The server does the same for notifications
// (internal/linkpreview/structure.go).
export function unstructured(body: string, formulas: boolean): string {
  // Longer than any summary; the rest of a long text stays as it is.
  const read = body.slice(0, MARKDOWN_SYNC_LENGTH);
  const tree = MAY_HOLD_STRUCTURE.test(read) ? syntaxTree(read, formulas) : null;
  if (tree === null) {
    return body;
  }
  let text = "";
  let at = 0;
  const from = (node: SyntaxNode) => node.position?.start.offset ?? 0;
  const to = (node: SyntaxNode) => node.position?.end.offset ?? 0;
  // What the children of a heading or a cell say, without the signs around them.
  const inside = ({ children = [] }: SyntaxNode) => {
    const [first] = children;
    const last = children.at(-1);
    return first === undefined || last === undefined ? "" : read.slice(from(first), to(last));
  };
  const walk = (node: SyntaxNode) => {
    if (node.type === "heading") {
      text += read.slice(at, from(node)) + inside(node);
      at = to(node);
    } else if (node.type === "table") {
      const cells = shownCells(node).flat().map(inside);
      text += read.slice(at, from(node)) + cells.join(" ");
      at = to(node);
    } else {
      node.children?.forEach(walk);
    }
  };
  walk(tree);
  return text + body.slice(at);
}
