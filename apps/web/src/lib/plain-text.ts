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

// What stands on lines of its own: in one line, a space separates it from what comes before.
const BLOCKS = new Set(["paragraph", "code", "blockquote", "list", "listItem"]);

// The text of a message as one line of plain text: names instead of IDs, the emoji of the Space as such, none of the
// formatting and no line breaks, at most `limit` characters. It asks the parser of the rendering what is formatting; a
// long text is read only as far as the page may read one itself (MARKDOWN_SYNC_LENGTH), and one that cannot be rendered
// stays as it was typed.
export function plainLine<T extends EmojiNamed>(body: string, names: TextNames<T>, limit: number): EmojiTextPart<T>[] {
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
      // Code: whatever is in it stays as it is.
      add(node.value ?? "");
    } else if (node.type === "link" && node.children.length === 0) {
      add(node.url ?? "");
    }
    for (const child of node.children ?? []) {
      walk(child);
    }
  };
  const read = body.slice(0, MARKDOWN_SYNC_LENGTH);
  const tree: TextNode | null = syntaxTree(read);
  if (tree === null) {
    addText(read);
  } else {
    walk(tree);
  }
  return summaryOf(parts, limit);
}
