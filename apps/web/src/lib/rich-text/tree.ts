import { $isQuoteContainerNode } from "@lexical/rich-text";
import { $isRootNode, type LexicalNode } from "lexical";

// The nearest of a node and what holds it that is of a kind.
export function $ancestor<T extends LexicalNode>(
  node: LexicalNode,
  is: (candidate: LexicalNode) => candidate is T,
): T | null {
  for (let current: LexicalNode | null = node; current !== null; current = current.getParent()) {
    if (is(current)) {
      return current;
    }
  }
  return null;
}

// Whether a node holds blocks of every kind: the text itself or a quote, but no cell of a table.
export function $isBlockHolder(node: LexicalNode | null): boolean {
  return $isRootNode(node) || $isQuoteContainerNode(node);
}
