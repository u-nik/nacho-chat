import { DecoratorTextNode } from "@lexical/extension";
import {
  $applyNodeReplacement,
  $createParagraphNode,
  $getSelection,
  $getState,
  $isNodeSelection,
  $isParagraphNode,
  $isRangeSelection,
  $setState,
  createState,
  type DOMExportOutput,
  type EditorConfig,
  type LexicalEditor,
  type LexicalNode,
  type ParagraphNode,
} from "lexical";
import { FORMATS, formulaText } from "./document.ts";
import { $isBlockHolder } from "./tree.ts";

const sourceState = createState("source", { parse: (value) => (typeof value === "string" ? value : "") });
const displayState = createState("display", { parse: (value) => value === true });

// A formula: one unit with its LaTeX, which the arrow keys select and Backspace removes whole. On its own lines
// (`display`), it is all its paragraph holds (`$settleFormulas`). The components draw it into the element
// (rich-text-field.tsx).
export class FormulaNode extends DecoratorTextNode {
  override $config() {
    return this.config("formula", {
      extends: DecoratorTextNode,
      stateConfigs: [
        { flat: true, stateConfig: sourceState },
        { flat: true, stateConfig: displayState },
      ],
      // Copied from a message (src/components/message/formula.tsx).
      importDOM: {
        span: (dom) =>
          dom.dataset.latex === undefined
            ? null
            : {
                conversion: ({ dataset }: HTMLElement) => ({
                  node: $createFormulaNode(dataset.latex ?? "", dataset.display === "block"),
                }),
                priority: 2,
              },
      },
    });
  }

  override createDOM(config: EditorConfig, editor: LexicalEditor): HTMLElement {
    const dom = super.createDOM(config, editor);
    dom.dataset.testid = "composer-formula";
    return dom;
  }

  override updateDOM(): boolean {
    return false;
  }

  // Other programs get the source, as the text of the field has it.
  override exportDOM(): DOMExportOutput {
    return { element: document.createTextNode(this.getTextContent()) };
  }

  override getTextContent(): string {
    return formulaText(this.display() ? `\n${this.source()}\n` : this.source());
  }

  // A new value each time the element is built: whoever draws the formulas learns of the new element.
  override decorate(): { source: string; display: boolean } {
    return { source: this.source(), display: this.display() };
  }

  source(): string {
    return $getState(this, sourceState);
  }

  display(): boolean {
    return $getState(this, displayState);
  }

  setFormula(source: string, display: boolean): this {
    const node = $setState($setState(this, sourceState, source), displayState, display);
    return display ? node.setFormat(0) : node;
  }
}

export function $createFormulaNode(source: string, display: boolean, format = 0): FormulaNode {
  return $applyNodeReplacement(new FormulaNode())
    .setFormat(format & FORMATS)
    .setFormula(source, display);
}

export function $isFormulaNode(node: LexicalNode | null | undefined): node is FormulaNode {
  return node instanceof FormulaNode;
}

function $isDisplayed(node: LexicalNode | null): node is FormulaNode {
  return $isFormulaNode(node) && node.display();
}

// The formula that is all a paragraph holds, on its own lines; null: a line of text.
export function $displayedIn(paragraph: LexicalNode): FormulaNode | null {
  const only = $isParagraphNode(paragraph) && paragraph.getChildrenSize() === 1 ? paragraph.getFirstChild() : null;
  return $isDisplayed(only) ? only : null;
}

// The formula that is selected.
export function $selectedFormula(): FormulaNode | null {
  const selection = $getSelection();
  const [node, ...more] = $isNodeSelection(selection) ? selection.getNodes() : [];
  return more.length === 0 && $isFormulaNode(node) ? node : null;
}

// What stands next to a formula on its own lines gets a paragraph of its own; where there is no line of its own (a
// table, a list), the formula stands within the text.
export function $settleFormulas(paragraph: ParagraphNode): void {
  const children = paragraph.getChildren();
  if (!children.some($isDisplayed)) {
    return;
  }
  if (!$isBlockHolder(paragraph.getParent())) {
    for (const child of children.filter($isDisplayed)) {
      child.setFormula(child.source(), false);
    }
    return;
  }
  const lines = children.reduce<LexicalNode[][]>((all, child) => {
    const last = all[all.length - 1];
    if (last === undefined || $isDisplayed(child) || last.some($isDisplayed)) {
      all.push([child]);
    } else {
      last.push(child);
    }
    return all;
  }, []);
  // A caret between the units of the line goes along with what it stands behind.
  const selection = $getSelection();
  const points = ($isRangeSelection(selection) ? [selection.anchor, selection.focus] : [])
    .filter((point) => point.type === "element" && point.key === paragraph.getKey())
    .map((point) => ({ point, offset: point.offset }));
  let before = paragraph;
  let start = 0;
  for (const line of lines) {
    if (start > 0) {
      const next = $createParagraphNode().append(...line);
      before.insertAfter(next);
      before = next;
    }
    for (const { point, offset } of points) {
      if ((offset > start || start === 0) && offset <= start + line.length) {
        point.set(before.getKey(), offset - start, "element");
      }
    }
    start += line.length;
  }
}
