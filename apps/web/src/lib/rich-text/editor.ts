import { $insertGeneratedNodes, ClipboardImportExtension, type ImportMimeTypeFunction } from "@lexical/clipboard";
import { $createCodeNode, $isCodeNode, CodeExtension } from "@lexical/code-core";
import {
  buildEditorFromExtensions,
  DecoratorTextNode,
  defineExtension,
  getExtensionDependencyFromEditor,
} from "@lexical/extension";
import { HistoryExtension } from "@lexical/history";
import { $generateNodesFromDOM } from "@lexical/html";
import {
  $isAutoLinkNode,
  $isLinkNode,
  $toggleLink,
  AutoLinkAnnounceExtension,
  AutoLinkExtension,
  createLinkMatcherWithRegExp,
  LinkExtension,
  LinkNode,
} from "@lexical/link";
import {
  $createListItemNode,
  $createListNode,
  $isListItemNode,
  $isListNode,
  INSERT_ORDERED_LIST_COMMAND,
  INSERT_UNORDERED_LIST_COMMAND,
  ListExtension,
  type ListNode,
  REMOVE_LIST_COMMAND,
} from "@lexical/list";
import {
  BOLD_ITALIC_STAR,
  BOLD_ITALIC_UNDERSCORE,
  BOLD_STAR,
  BOLD_UNDERSCORE,
  CODE as CODE_SHORTCUT,
  type ElementTransformer,
  HEADING,
  INLINE_CODE,
  ITALIC_STAR,
  ITALIC_UNDERSCORE,
  LINK as LINK_SHORTCUT,
  ORDERED_LIST,
  QUOTE,
  registerMarkdownShortcuts,
  STRIKETHROUGH as STRIKETHROUGH_SHORTCUT,
  type TextMatchTransformer,
  UNORDERED_LIST,
} from "@lexical/markdown";
import {
  $createHeadingNode,
  $createQuoteContainerNode,
  $isHeadingNode,
  $isQuoteContainerNode,
  HeadingAnnounceExtension,
  HeadingNode,
  QuoteContainerReplacementExtension,
  RichTextExtension,
} from "@lexical/rich-text";
import { $isTableNode, $isTableSelection, TableExtension } from "@lexical/table";
import { mergeRegister } from "@lexical/utils";
import {
  $addUpdateTag,
  $applyNodeReplacement,
  $createLineBreakNode,
  $createParagraphNode,
  $createRangeSelection,
  $createTabNode,
  $createTextNode,
  $getEditor,
  $getNearestNodeFromDOMNode,
  $getRoot,
  $getSelection,
  $getState,
  $hasUpdateTag,
  $isElementNode,
  $isLineBreakNode,
  $isParagraphNode,
  $isRangeSelection,
  $isRootNode,
  $isRootOrShadowRoot,
  $isTabNode,
  $isTextNode,
  $setSelection,
  $setState,
  type BaseSelection,
  BEFORE_INPUT_COMMAND,
  CLICK_COMMAND,
  COLLABORATION_TAG,
  COMMAND_PRIORITY_CRITICAL,
  COMMAND_PRIORITY_LOW,
  CONTROLLED_TEXT_INSERTION_COMMAND,
  createState,
  type DOMExportOutput,
  type EditorConfig,
  type ElementNode,
  FORMAT_TEXT_COMMAND,
  HISTORIC_TAG,
  HISTORY_PUSH_TAG,
  type LexicalEditor,
  type LexicalNode,
  PASTE_COMMAND,
  ParagraphNode,
  type PointType,
  type RangeSelection,
  RootNode,
  SELECTION_CHANGE_COMMAND,
  type SerializedTextNode,
  type TextFormatType,
  TextNode,
} from "lexical";
import { colonNames, type EmojiAt, type EmojiNamed, emojiText } from "../custom-emoji.ts";
import { safeLinkTarget } from "../markdown.ts";
import { codeReader } from "../markdown-syntax.ts";
import { emojiPlaces, type MentionPick, type MentionRange, pickText, placePicks, type Trigger } from "../mentions.ts";
import {
  type Block,
  CODE,
  FORMATS,
  fingerprint,
  formulaInLine,
  formulaText,
  headingLevel,
  type Inline,
  type LinkInline,
  type ListBlock,
  type ListItem,
  withoutMarks,
} from "./document.ts";
import {
  $createFormulaNode,
  $displayedIn,
  $isFormulaNode,
  $selectedFormula,
  $settleFormulas,
  FormulaNode,
} from "./formula-node.ts";
import { readPastedHtml } from "./pasted-html.ts";
import { readField, type Source } from "./read.ts";
import {
  $createTable,
  $endsTypedTable,
  $forCell,
  $insertTable,
  $isInCell,
  $makeTypedTable,
  $tableContent,
  $tableState,
  registerTables,
  TABLE_AS_TEXT_TAG,
} from "./table.ts";
import { $ancestor, $isBlockHolder } from "./tree.ts";
import {
  type BlockKind,
  type CaretText,
  type Format,
  type FormatState,
  type FormulaState,
  type LineSize,
  NO_FORMATS,
} from "./view.ts";
import { type Field, unchangedBlocks, writeField } from "./write.ts";

// The editor of the rich-text composer (specification 3.7, 5.12), built with Lexical: which nodes it knows, how the
// blocks of document.ts go into it and come out of it, and what the composer does in it (suggestions, formats, lists,
// quotes, code). No React here: the component in src/components/composer/ mounts it.

const KINDS: ReadonlySet<string> = new Set(["member", "channel", "group"]);

// Whom a mention stands for, kept on its node (and so in the editor's clipboard).
const pickState = createState("pick", {
  parse: (value): MentionPick | null => {
    if (typeof value !== "object" || value === null) {
      return null;
    }
    const { kind, id, name } = value as Record<string, unknown>;
    return typeof kind === "string" && KINDS.has(kind) && typeof id === "string" && typeof name === "string"
      ? { kind: kind as MentionPick["kind"], id, name }
      : null;
  },
});

// Whether a list is spread (document.ts): the editor shows it as any list, the text keeps the blank lines.
const spreadState = createState("spread", { parse: (value) => value === true });

// A member, group or channel picked from a suggestion list: one unit with its name, which the caret steps over and
// Backspace removes whole.
export class MentionNode extends TextNode {
  static override getType(): string {
    return "mention";
  }

  static override clone(node: MentionNode): MentionNode {
    return new MentionNode(node.__text, node.__key);
  }

  static override importJSON(json: SerializedTextNode): MentionNode {
    return new MentionNode().updateFromJSON(json);
  }

  override createDOM(config: EditorConfig, editor?: LexicalEditor): HTMLElement {
    const dom = super.createDOM(config, editor);
    const pick = $getState(this, pickState);
    dom.className = `${dom.className} ${THEME.mention}`.trim();
    dom.dataset.mention = pick?.kind ?? "";
    dom.dataset.testid = "composer-mention";
    return dom;
  }

  override isTextEntity(): true {
    return true;
  }

  override canInsertTextBefore(): boolean {
    return false;
  }

  override canInsertTextAfter(): boolean {
    return false;
  }

  pick(): MentionPick | null {
    return $getState(this, pickState);
  }
}

export function $createMentionNode(pick: MentionPick, format = 0): MentionNode {
  const node = $applyNodeReplacement(new MentionNode(pickText(pick)));
  $setState(node, pickState, { kind: pick.kind, id: pick.id, name: pick.name });
  node.setMode("token");
  node.setFormat(format & FORMATS);
  return node;
}

export function $isMentionNode(node: LexicalNode | null | undefined): node is MentionNode {
  return node instanceof MentionNode;
}

const nameState = createState("name", { parse: (value) => (typeof value === "string" ? value : "") });

// An emoji of the Space where its name goes out as one (`$settleEmoji`): one unit with its name as its text, like a
// mention. The components draw its picture into the element (rich-text-field.tsx).
export class EmojiNode extends DecoratorTextNode {
  override $config() {
    return this.config("emoji", {
      extends: DecoratorTextNode,
      stateConfigs: [{ flat: true, stateConfig: nameState }],
    });
  }

  override createDOM(config: EditorConfig, editor: LexicalEditor): HTMLElement {
    const dom = super.createDOM(config, editor);
    dom.dataset.testid = "composer-emoji-unit";
    return dom;
  }

  override updateDOM(): boolean {
    return false;
  }

  // Other programs get the name, as the text of the field has it.
  override exportDOM(): DOMExportOutput {
    return { element: document.createTextNode(this.getTextContent()) };
  }

  override getTextContent(): string {
    return emojiText(this.name());
  }

  // The caret passes it and Backspace removes it in one step, without selecting it first.
  override isKeyboardSelectable(): boolean {
    return false;
  }

  // A new value each time the element is built: whoever draws the pictures learns of the new element.
  override decorate(): { name: string } {
    return { name: this.name() };
  }

  name(): string {
    return $getState(this, nameState);
  }
}

export function $createEmojiNode(name: string, format = 0): EmojiNode {
  const node = $applyNodeReplacement(new EmojiNode());
  $setState(node, nameState, name);
  node.setFormat(format & FORMATS);
  return node;
}

export function $isEmojiNode(node: LexicalNode | null | undefined): node is EmojiNode {
  return node instanceof EmojiNode;
}

// What stands in the text as one unit that is drawn: an emoji, a formula.
function $isUnit(node: LexicalNode | null | undefined): node is EmojiNode | FormulaNode {
  return $isEmojiNode(node) || $isFormulaNode(node);
}

// The classes of the editor's elements: as close to the rendered message (message-body.tsx) as the editor allows.
export const THEME = {
  paragraph: "m-0",
  heading: { h1: "m-0 text-headline", h2: "m-0 text-heading", h3: "m-0 font-semibold" },
  table: "break-words",
  tableRow: "border-b border-border last:border-b-0",
  tableCell: "min-w-16 border-r border-border px-3 py-1.5 align-top last:border-r-0",
  tableCellHeader: "bg-surface-raised text-start font-semibold",
  tableCellSelected: "bg-accent-subtle",
  tableScrollableWrapper: "my-1 w-fit max-w-full overflow-x-auto rounded-control border border-border",
  quote: "my-0 border-l-4 border-border pl-3 text-muted",
  list: {
    ul: "my-0 list-disc pl-6",
    ol: "my-0 list-decimal pl-6",
    listitem: "my-0",
    nested: { listitem: "list-none" },
  },
  code: "my-0 block overflow-x-auto whitespace-pre rounded-control border border-border bg-surface-raised px-3 py-2 font-mono text-code",
  link: "underline underline-offset-2",
  text: {
    bold: "font-semibold",
    italic: "italic",
    strikethrough: "line-through",
    code: "rounded-control border border-border bg-surface-raised px-1 font-mono text-code",
  },
  mention: "rounded-control border border-border bg-surface-raised px-1 font-medium",
};

// A cell holds one line of text: there, signs at its start begin no block.
function outsideCells<T extends Pick<ElementTransformer, "replace">>(shortcut: T): T {
  return {
    ...shortcut,
    replace: (parent, ...rest) => ($isInCell(parent) ? false : shortcut.replace(parent, ...rest)),
  };
}

// `$$…$$`, closed: no more and no fewer signs on either side.
const FORMULA: TextMatchTransformer = {
  dependencies: [FormulaNode],
  regExp: /(?<![\\$])\$\$(?!\$)((?:[^$]|\$(?!\$))+)\$\$$/u,
  trigger: "$",
  type: "text-match",
  replace: (node, match) => {
    const source = (match[1] ?? "").trim();
    // Code stays as it is typed, and the signs in an address belong to it.
    const inAddress = /(?:https?:\/\/|www\.)[^\s<]*$/iu.test(match.input?.slice(0, match.index) ?? "");
    if (source !== "" && !inAddress && !node.hasFormat("code") && $ancestor(node, $isCodeNode) === null) {
      node.replace($createFormulaNode(source, false, node.getFormat()));
    }
  },
};

// What typing Markdown still does in the editor: the signs of the subset become formats and blocks as they are typed.
const SHORTCUTS = [
  outsideCells(HEADING),
  outsideCells(QUOTE),
  outsideCells(UNORDERED_LIST),
  outsideCells(ORDERED_LIST),
  CODE_SHORTCUT,
  INLINE_CODE,
  BOLD_ITALIC_STAR,
  BOLD_ITALIC_UNDERSCORE,
  BOLD_STAR,
  BOLD_UNDERSCORE,
  ITALIC_STAR,
  ITALIC_UNDERSCORE,
  STRIKETHROUGH_SHORTCUT,
  LINK_SHORTCUT,
];

const URL_MATCHER = createLinkMatcherWithRegExp(/(?:https?:\/\/|www\.)[^\s<]+[^\s<.,:;"')\]!?]/u, (text) =>
  text.startsWith("www.") ? `https://${text}` : text,
);

interface SubsetConfig {
  // Whether the Space has formulas (specification 3.7). Otherwise two dollar signs are text, however they come in.
  formulas: boolean;
}

// What the editor takes in only as the subset knows it, whatever pasting or a shortcut of the browser brings: formats
// beyond it, styles, alignment and indentation go, a heading has one of three sizes and stands on its own, and a link
// only stays one if the message would show it as one. An emoji or a formula that came into code is its text again, and
// so is every formula in a Space without them. At the end of every update, the emoji are settled.
const SubsetExtension = defineExtension({
  name: "@nacho/composer-subset",
  config: { formulas: false } as SubsetConfig,
  nodes: () => [MentionNode, EmojiNode, FormulaNode],
  register: (editor, { formulas }) =>
    mergeRegister(
      editor.registerNodeTransform(TextNode, (node) => {
        if ((node.getFormat() & ~FORMATS) !== 0) {
          node.setFormat(node.getFormat() & FORMATS);
        }
        if (node.getStyle() !== "") {
          node.setStyle("");
        }
        if (
          $isMentionNode(node) &&
          node.getTextContent() !== pickText(node.pick() ?? { kind: "member", id: "", name: "" })
        ) {
          // A name that no longer reads as it was picked (an input method wrote into it) is text.
          node.replace($createTextNode(node.getTextContent()).setFormat(node.getFormat()));
        }
      }),
      editor.registerNodeTransform(EmojiNode, (node) => {
        if ((node.getFormat() & ~FORMATS) !== 0) {
          node.setFormat(node.getFormat() & FORMATS);
        }
        if (node.hasFormat("code") || $ancestor(node, $isCodeNode) !== null) {
          $showText(node, node.getTextContent());
        }
      }),
      editor.registerNodeTransform(FormulaNode, (node) => {
        if ((node.getFormat() & ~FORMATS) !== 0) {
          node.setFormat(node.getFormat() & FORMATS);
        }
        if (!formulas || node.hasFormat("code") || $ancestor(node, $isCodeNode) !== null) {
          $showText(node, formulaText(formulaInLine(node.source())));
        } else if (node.display()) {
          const line = node.getParent();
          if ($isParagraphNode(line)) {
            $settleFormulas(line);
          } else {
            node.setFormula(node.source(), false);
          }
        }
      }),
      // The root's transform runs last in an update.
      editor.registerNodeTransform(RootNode, () => {
        if (!$hasUpdateTag(LOAD_TAG)) {
          $settleEmoji();
        }
      }),
      editor.registerNodeTransform(ParagraphNode, (node) => {
        if (node.getFormatType() !== "" || node.getIndent() !== 0) {
          node.setFormat("");
          node.setIndent(0);
        }
        $settleFormulas(node);
      }),
      editor.registerNodeTransform(HeadingNode, (node) => {
        const tag = `h${headingLevel(Number(node.getTag().slice(1)))}` as const;
        if (!$isBlockHolder(node.getParent()) && !$isInCell(node)) {
          node.replace($createParagraphNode(), true);
        } else if (node.getTag() !== tag) {
          node.setTag(tag);
        } else if (node.getFormatType() !== "" || node.getIndent() !== 0) {
          node.setFormat("");
          node.setIndent(0);
        }
      }),
      editor.registerNodeTransform(LinkNode, (node) => {
        if (!$isAutoLinkNode(node) && safeLinkTarget(node.getURL()) === null) {
          for (const child of node.getChildren()) {
            node.insertBefore(child);
          }
          node.remove();
        }
      }),
      editor.registerCommand(CLICK_COMMAND, $clickAtEmoji, COMMAND_PRIORITY_LOW),
      editor.registerCommand(SELECTION_CHANGE_COMMAND, $selectToItsEnd, COMMAND_PRIORITY_LOW),
      // Before input, the editor asks the browser for the selection again.
      editor.registerCommand(BEFORE_INPUT_COMMAND, $selectToItsEnd, COMMAND_PRIORITY_LOW),
      editor.registerCommand(CONTROLLED_TEXT_INSERTION_COMMAND, $leaveLink, COMMAND_PRIORITY_CRITICAL),
      editor.registerCommand(PASTE_COMMAND, $leaveLink, COMMAND_PRIORITY_CRITICAL),
      registerTables(editor),
      registerMarkdownShortcuts(editor, formulas ? [FORMULA, ...SHORTCUTS] : SHORTCUTS),
      // A table and a formula on its own lines take more than one line of Markdown: the last sign of it makes them.
      editor.registerUpdateListener(({ tags, dirtyLeaves }) => {
        if (
          dirtyLeaves.size > 0 &&
          !editor.isComposing() &&
          !tags.has(HISTORIC_TAG) &&
          !tags.has(LOAD_TAG) &&
          editor.read(() => $endsTypedTable() || (formulas && $typedFormula() !== null))
        ) {
          editor.update(
            () => {
              if (!$makeTypedTable()) {
                $makeTypedFormula();
              }
            },
            { tag: HISTORY_PUSH_TAG },
          );
        }
      }),
    ),
});

function hasFormulas(editor: LexicalEditor): boolean {
  return getExtensionDependencyFromEditor(editor, SubsetExtension).config.formulas;
}

// --- Names that come back ---------------------------------------------------------------------------------------

// Whom the field has named so far (`FieldMentions.known`, mentions.ts): a name that comes back in one piece, pasted or
// inserted at once, means the first of them with that name again, as in the text field. A name typed by hand, letter by
// letter, stays text: names are not unique.
const knownNames = new WeakMap<LexicalEditor, readonly MentionPick[]>();

export function setKnownNames(editor: LexicalEditor, picks: readonly MentionPick[]): void {
  knownNames.set(editor, picks);
}

function $known(): readonly MentionPick[] {
  return knownNames.get($getEditor()) ?? [];
}

// A line of text as nodes with the known names in it as mentions; null: no name in it.
function $namesIn(text: string, known: readonly MentionPick[], format: number): LexicalNode[] | null {
  const ranges = placePicks(text, known);
  if (ranges.length === 0) {
    return null;
  }
  const nodes: LexicalNode[] = [];
  let at = 0;
  for (const range of ranges) {
    if (range.at > at) {
      nodes.push($createTextNode(text.slice(at, range.at)).setFormat(format));
    }
    nodes.push($createMentionNode(range, format));
    at = range.at + pickText(range).length;
  }
  if (at < text.length) {
    nodes.push($createTextNode(text.slice(at)).setFormat(format));
  }
  return nodes;
}

// Whether what is inserted at the selection becomes code: there Markdown and names are text.
function $inCode(selection: RangeSelection): boolean {
  return selection.hasFormat("code") || $ancestor(selection.anchor.getNode(), $isCodeNode) !== null;
}

// Inserts text that arrives in one piece at the selection, with the known names in it as mentions; false: it brings no
// name back (or goes into code, where names stay text), and the editor inserts it as it would.
export function $insertWithNames(text: string, selection: BaseSelection | null): boolean {
  const known = $known();
  if ([...text].length < 2 || known.length === 0 || !$isRangeSelection(selection)) {
    return false;
  }
  if ($inCode(selection) || placePicks(text, known).length === 0) {
    return false;
  }
  if ($getSelection() !== selection) {
    $setSelection(selection);
  }
  if (!selection.isCollapsed()) {
    selection.removeText();
  }
  text.split(/\r?\n/u).forEach((line, index) => {
    const current = $getSelection();
    if (!$isRangeSelection(current)) {
      return;
    }
    if (index > 0) {
      current.insertParagraph();
    }
    const here = $getSelection();
    if ($isRangeSelection(here) && line !== "") {
      here.insertNodes($namesIn(line, known, here.format & ~CODE) ?? [$createTextNode(line).setFormat(here.format)]);
    }
  });
  return true;
}

// The known names in pasted nodes become mentions, outside code and links.
function $withNames(node: LexicalNode, known: readonly MentionPick[]): LexicalNode[] {
  if ($isMentionNode(node) || $isCodeNode(node) || $isLinkNode(node) || $isTabNode(node)) {
    return [node];
  }
  if ($isTextNode(node)) {
    return node.hasFormat("code") ? [node] : ($namesIn(node.getTextContent(), known, node.getFormat()) ?? [node]);
  }
  if ($isElementNode(node)) {
    for (const child of node.getChildren()) {
      const parts = $withNames(child, known);
      if (parts.length !== 1 || parts[0] !== child) {
        for (const part of parts) {
          child.insertBefore(part);
        }
        child.remove();
      }
    }
  }
  return [node];
}

// --- Emoji of the Space -------------------------------------------------------------------------------------------

// What decides which names go out as emoji (`emojiPlaces` in mentions.ts): the emoji the field knows, and whether
// `@channel` and `@here` become IDs. `source`: what the editor read, for the text that is sent.
interface Sending {
  emoji: readonly EmojiNamed[];
  broadcast: boolean;
  source: Source | null;
}

const sending = new WeakMap<LexicalEditor, Sending>();

function sendingOf(editor: LexicalEditor): Sending {
  return sending.get(editor) ?? { emoji: [], broadcast: false, source: null };
}

// A name between colons that could be an emoji: in a run of text, or shown as one already.
interface Candidate {
  node: TextNode | EmojiNode;
  at: number;
  name: string;
}

// Looks for the names of `known` in the text while the blocks are read, except for `ruledOut`; what it finds, the
// blocks have as emoji.
interface Search {
  known: ReadonlySet<string>;
  ruledOut: ReadonlySet<string>;
  found: Candidate[];
}

function placeOf({ node, at }: Pick<Candidate, "node" | "at">): string {
  return `${node.getKey()}:${at}`;
}

// A click on a picture puts the caret on the side of it that is nearer: the browser finds no place for it there. The
// second click selects the picture, as it would a word, and the third the line: the browser stops at a picture.
function $clickAtEmoji(event: MouseEvent): boolean {
  if (event.detail === 3) {
    const selection = $getSelection();
    const line = $isRangeSelection(selection) ? $lineOf(selection.anchor.getNode()) : null;
    const units = line?.getChildren().flatMap((child) => ($isLinkNode(child) ? child.getChildren() : [child])) ?? [];
    if (line === null || !units.some($isUnit)) {
      return false;
    }
    line.select(0, line.getChildrenSize());
    return true;
  }
  const target = event.target instanceof Element ? event.target : null;
  const node = target === null ? null : $getNearestNodeFromDOMNode(target);
  if (target === null || !$isEmojiNode(node) || event.shiftKey) {
    return false;
  }
  if (event.detail === 2) {
    const at = node.getIndexWithinParent();
    node.getParent()?.select(at, at + 1);
    return true;
  }
  const { left, width } = target.getBoundingClientRect();
  if (event.clientX < left + width / 2) {
    node.selectPrevious();
  } else {
    node.selectNext(0, 0);
  }
  return true;
}

// Where a selection reaches the end of an element, not of its text ("Select all" of some browsers), and a picture is the
// last thing in it, the editor would take the place behind the first child for that end.
function $selectToItsEnd(): boolean {
  const selection = $getSelection();
  const dom = $getEditor().getRootElement()?.ownerDocument.getSelection() ?? null;
  if (!$isRangeSelection(selection) || dom === null) {
    return false;
  }
  const $correct = (point: PointType, container: Node | null, offset: number) => {
    const element = container instanceof HTMLElement ? $getNearestNodeFromDOMNode(container) : null;
    const last = $isElementNode(element) ? element.getLastDescendant() : null;
    const parent = $isUnit(last) ? last.getParent() : null;
    if (parent !== null && offset === container?.childNodes.length && point.key === parent.getKey()) {
      point.set(parent.getKey(), parent.getChildrenSize(), "element");
    }
  };
  $correct(selection.anchor, dom.anchorNode, dom.anchorOffset);
  $correct(selection.focus, dom.focusNode, dom.focusOffset);
  return false;
}

// Behind a link that ends with a picture, what is typed or pasted goes on behind the link, as it does where the link
// ends with text: the editor would put it in front of the link.
function $leaveLink(): boolean {
  const selection = $getSelection();
  if ($isRangeSelection(selection) && selection.isCollapsed() && selection.anchor.type === "element") {
    const link = selection.anchor.getNode();
    if ($isLinkNode(link) && selection.anchor.offset === link.getChildrenSize() && $isUnit(link.getLastDescendant())) {
      const behind = link.getIndexWithinParent() + 1;
      link.getParent()?.select(behind, behind);
    }
  }
  return false;
}

// Makes a unit the text it stands for.
function $showText(node: EmojiNode | FormulaNode, text: string): void {
  const behind = { key: node.getParent()?.getKey(), offset: node.getIndexWithinParent() + 1 };
  const name = $createTextNode(text).setFormat(node.getFormat());
  node.replace(name);
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) {
    return;
  }
  // A caret right behind it stands in the text now, and keeps the format it goes on with.
  for (const point of [selection.anchor, selection.focus]) {
    if (point.type === "element" && point.key === behind.key && point.offset === behind.offset) {
      point.set(name.getKey(), name.getTextContentSize(), "text");
    }
  }
}

function $showPicture({ node, at, name }: Candidate): void {
  if ($isTextNode(node)) {
    const text = node.splitText(at, at + emojiText(name).length)[at === 0 ? 0 : 1];
    const picture = $createEmojiNode(name, node.getFormat());
    const inFront = (point: PointType) => point.key === text?.getKey() && point.offset === 0;
    const before = $getSelection();
    const [anchor, focus] = $isRangeSelection(before) ? [inFront(before.anchor), inFront(before.focus)] : [];
    text?.replace(picture);
    const selection = $getSelection();
    if ($isRangeSelection(selection)) {
      // A caret in front of the name stays there: the editor would take it behind the picture.
      const place = [picture.getParentOrThrow().getKey(), picture.getIndexWithinParent(), "element"] as const;
      if (anchor) {
        selection.anchor.set(...place);
      }
      if (focus) {
        selection.focus.set(...place);
      }
    }
  }
}

// Shows every name as its picture exactly where it goes out as the emoji, and every other one as text. Which these are
// is up to the text that is sent: it is written with every candidate as an emoji, and the ones that do not go out as
// one there are ruled out, until all of them do. A name in a part of the text that is as it was read stays text: it is
// spelled so that it does not go out as the emoji (`:taco\:`).
export function $settleEmoji(): void {
  const editor = $getEditor();
  // The text of an input method stays its own until it is done.
  if (editor.isComposing()) {
    return;
  }
  const { emoji, broadcast, source } = sendingOf(editor);
  const formulas = hasFormulas(editor);
  const known = new Set(emoji.map((entry) => entry.name));
  $keepTypedName(emoji);
  if (formulas) {
    $keepTypedFormula();
  }
  const spelled = $spelledAsText(known, source);
  const ruledOut = new Set<string>(spelled);
  for (;;) {
    const search: Search = { known, ruledOut, found: [] };
    const blocks = $readBlocks(search);
    if (search.found.length === 0 && spelled.size === 0) {
      return;
    }
    const field = writeField(blocks, source, formulas);
    const places = new Set(
      emojiPlaces(field.text, field.ranges, broadcast, emoji, codeReader(formulas)).map((place) => place.at),
    );
    // The writer keeps the order.
    const staying = search.found.filter((_, index) => !places.has(field.emoji[index]?.at ?? -1));
    if (staying.length === 0 && places.size > search.found.length && spelled.size > 0) {
      // Next to a new neighbour, such a part may be written anew after all (write.ts, `PASSES`).
      for (const place of spelled) {
        ruledOut.delete(place);
      }
      spelled.clear();
      continue;
    }
    if (staying.length === 0) {
      // From the back, so that the places before stay where they are.
      search.found.reverse().forEach($showPicture);
      return;
    }
    const shown = staying.map(({ node }) => node).filter($isEmojiNode);
    if (shown.length > 0) {
      // Their text joins the text around them: it is settled anew right after this.
      for (const node of shown) {
        $showText(node, node.getTextContent());
      }
      return;
    }
    for (const candidate of staying) {
      ruledOut.add(placeOf(candidate));
    }
  }
}

// The names in the parts of the text that are as they were read (`placeOf`), also those that share a colon with the name
// before them (`:_x_:_x_:`).
function $spelledAsText(known: ReadonlySet<string>, source: Source | null): Set<string> {
  const spelled = new Set<string>();
  let unchanged: ReadonlySet<number> | null = null;
  for (;;) {
    const search: Search = { known, ruledOut: spelled, found: [] };
    $readBlocks(search);
    const names = search.found.filter(({ node }) => $isTextNode(node));
    if (names.length === 0) {
      return spelled;
    }
    // One block for each child of the root.
    unchanged ??= unchangedBlocks($readBlocks(), source);
    const before = spelled.size;
    for (const name of names) {
      if (unchanged.has(name.node.getTopLevelElement()?.getIndexWithinParent() ?? -1)) {
        spelled.add(placeOf(name));
      }
    }
    if (spelled.size === before) {
      return spelled;
    }
  }
}

// The name of an emoji that begins with `_`, typed by hand: at its next `_` the signs around it would become italics
// before its last colon is there. The shortcuts leave updates of others alone.
function $keepTypedName(emoji: readonly EmojiNamed[]): void {
  const names = emoji.filter((entry) => entry.name.startsWith("_"));
  const typed = names.length === 0 ? undefined : /:(_[a-z0-9_-]*_)$/u.exec($caretText()?.text ?? "")?.[1];
  if (typed !== undefined && names.some((entry) => entry.name.startsWith(typed))) {
    $addUpdateTag(COLLABORATION_TAG);
  }
}

// What a formula may hold and a format would take: a single `*`, one of two behind `^` or `{` (`f^{**}`), `_`, and what
// ends a link.
const OF_FORMULA = /(?:(?<!\*)\*|[{^]\*\*|_|\))$/u;

// In a formula that is not closed yet, such signs are its own: the shortcuts leave updates of others alone. Behind `$$` in
// a line, any other format still counts, for these signs may just as well be text.
function $keepTypedFormula(): void {
  const text = $caretText($isVerbatim)?.text;
  if (text === undefined) {
    return;
  }
  if ((text.match(/(?<![\\$])\$\$(?!\$)/gu)?.length ?? 0) % 2 === 1) {
    if (OF_FORMULA.test(text)) {
      $addUpdateTag(COLLABORATION_TAG);
    }
    return;
  }
  // Below a line of nothing else.
  const line = $ancestor($getSelection()?.getNodes()[0] ?? $getRoot(), $isParagraphNode);
  for (let above = line?.getPreviousSibling(); $isParagraphNode(above); above = above.getPreviousSibling()) {
    if ($isFormulaFence(above)) {
      $addUpdateTag(COLLABORATION_TAG);
      return;
    }
    if (above.getTextContent().trim() === "") {
      return;
    }
  }
}

// Code and links, whose dollar signs are none of a formula's.
function $isVerbatim(node: LexicalNode): boolean {
  return $isLinkNode(node) || ($isTextNode(node) && node.hasFormat("code"));
}

// A line of nothing but the signs of a formula.
function $isFormulaFence(line: ParagraphNode): boolean {
  return line.getTextContent().trim() === "$$" && !line.getChildren().some($isVerbatim);
}

// The lines from `$$` alone on a line to the one the caret ends with the same: a formula on its own lines.
function $typedFormula(): { source: string; lines: ParagraphNode[] } | null {
  const selection = $getSelection();
  const last =
    $isRangeSelection(selection) && selection.isCollapsed()
      ? $ancestor(selection.anchor.getNode(), $isParagraphNode)
      : null;
  if (last === null || last.getTextContent() !== "$$" || !$isFormulaFence(last) || !$isBlockHolder(last.getParent())) {
    return null;
  }
  const lines: ParagraphNode[] = [last];
  for (let above = last.getPreviousSibling(); $isParagraphNode(above); above = above.getPreviousSibling()) {
    lines.unshift(above);
    if ($isFormulaFence(above)) {
      const source = lines
        .slice(1, -1)
        .map((line) => line.getTextContent())
        .join("\n");
      // A line between them that holds a formula already is none of its source.
      return source.trim() === "" || source.includes("$$") ? null : { source, lines };
    }
  }
  return null;
}

function $makeTypedFormula(): void {
  const typed = $typedFormula();
  const [first, ...more] = typed?.lines ?? [];
  if (typed === null || first === undefined) {
    return;
  }
  const formula = $createParagraphNode().append($createFormulaNode(typed.source, true));
  const next = $createParagraphNode();
  first.replace(formula);
  for (const line of more) {
    line.remove();
  }
  formula.insertAfter(next);
  next.select();
}

function sameEmoji(left: readonly EmojiAt[], right: readonly EmojiAt[]): boolean {
  return (
    left.length === right.length &&
    left.every(({ at, name }, index) => at === right[index]?.at && name === right[index]?.name)
  );
}

// Marks an update that only shows the emoji anew: nothing to undo, and nothing typed that the Markdown shortcuts look at.
export const EMOJI_ONLY = ["history-merge", COLLABORATION_TAG];

// What decides which names go out as emoji changed: the names in the field show anew. `field`: its text, which stays as
// it is, with everything in it spelled as before, unless a name loses its picture: that one may need an escape to stay
// text. Not while an input method writes. Returns what the field was read from (`loadField`); null: nothing is loaded or
// written yet.
export function setSending(
  editor: LexicalEditor,
  { emoji, broadcast }: Pick<Sending, "emoji" | "broadcast">,
  field: Field,
  tags: readonly string[] = [],
): Source | null {
  const { source: before } = sendingOf(editor);
  if (before === null && field.text === "") {
    sending.set(editor, { emoji, broadcast, source: null });
    return null;
  }
  const formulas = hasFormulas(editor);
  const codeOf = codeReader(formulas);
  const places = emojiPlaces(field.text, field.ranges, broadcast, emoji, codeOf);
  const { source } = readField(field.text, field.ranges, places, formulas);
  if (before?.text === field.text && sameEmoji(before.emoji, source.emoji)) {
    // The same names as before.
    sending.set(editor, { emoji, broadcast, source: before });
    return before;
  }
  const $written = (known: Source | null) => writeField($readBlocks(), known, formulas);
  const lost = editor
    .read(() => $written(before))
    .emoji.some(({ at }) => !source.emoji.some((other) => other.at === at));
  sending.set(editor, { emoji, broadcast, source });
  editor.update($settleEmoji, { discrete: true, tag: [...EMOJI_ONLY, ...tags] });
  const now = editor.read(() => $written(source));
  const wanted = lost ? emojiPlaces(now.text, now.ranges, broadcast, emoji, codeOf) : source.emoji;
  if (!sameEmoji(now.emoji, wanted)) {
    // Not every name can turn into its picture where it stands: one was read as Markdown until now (`:_x_:`), or one
    // spelled as text stands next to it.
    const { text, ranges } = lost ? now : field;
    return loadField(editor, text, ranges, [...EMOJI_ONLY, ...tags], true);
  }
  if (!lost) {
    // As in loadField, what the editor made of the blocks on its own counts as unchanged.
    source.whole = fingerprint(editor.read(() => $readBlocks()));
  }
  return source;
}

// --- Pasting -----------------------------------------------------------------------------------------------------

// What the text has before a point in its line: an emoji as its name, a link with its address, a mention as one
// character.
function $lineBefore(point: PointType): string {
  const node = point.getNode();
  const line = $lineOf(node) ?? ($isElementNode(node) ? node : null);
  let before = "";
  // Whether the point is in the node: nothing behind it counts.
  const visit = (current: LexicalNode): boolean => {
    const here = current.is(node);
    if (!$isElementNode(current)) {
      const text = $isMentionNode(current) ? "\uFFFC" : current.getTextContent();
      before += here ? text.slice(0, point.offset) : text;
      return here;
    }
    const link = $isLinkNode(current) && !$isAutoLinkNode(current) ? current : null;
    before += link === null ? "" : "[";
    const children = current.getChildren();
    if ((here ? children.slice(0, point.offset) : children).some(visit) || here) {
      return true;
    }
    before += link === null ? "" : `](${link.getURL()})`;
    return false;
  };
  if (line !== null) {
    visit(line);
  }
  return before;
}

// Pasted in the middle of a line, the text goes on with that line: its first line starts no block there (`2. Mai` after
// "am "), as in the text field. While reading, a stand-in of the same kind as the character before the caret (a word, a
// space, a punctuation mark) opens the line, so that emphasis and links next to it read as in the text field.
function standIn(before: string): string {
  if (before === "" || before.endsWith("\n")) {
    return "";
  }
  if (/\s$/u.test(before)) {
    return "a ";
  }
  return /[\p{P}\p{S}]$/u.test(before) && !before.endsWith("\uFFFC") ? "." : "a";
}

// Removes the first `count` characters of a paragraph's text: the stand-in.
function $dropLeading(paragraph: ElementNode, count: number): void {
  let rest = count;
  while (rest > 0) {
    const head = paragraph.getFirstDescendant();
    if (!$isTextNode(head) || $isMentionNode(head)) {
      return;
    }
    const content = head.getTextContent();
    if (content.length > rest) {
      head.setTextContent(content.slice(rest));
      return;
    }
    rest -= content.length;
    head.remove();
  }
}

function $inLink(point: PointType): boolean {
  const node = point.getNode();
  return $isLinkNode(node) || $isLinkNode(node.getParent());
}

// Text as it is, without a format, a link or a name.
function $plainAs(paragraph: ElementNode, text: string): boolean {
  return (
    paragraph.getTextContent() === text &&
    paragraph.getChildren().every((child) => $isTextNode(child) && !$isMentionNode(child) && child.getFormat() === 0)
  );
}

// Adds a format to the text of a node, except to code.
function $addFormat(node: LexicalNode, format: number): void {
  if ($isTextNode(node) || $isUnit(node)) {
    if (!node.hasFormat("code")) {
      node.setFormat(node.getFormat() | format);
    }
  } else if ($isElementNode(node)) {
    for (const child of node.getChildren()) {
      $addFormat(child, format);
    }
  }
}

// Puts pasted nodes in at the selection. `refused`: a table among them is text because it is too large.
function $insertPasted(pasted: LexicalNode[], selection: BaseSelection, refused: boolean): void {
  const { nodes, refused: grown } = $forCell(pasted);
  if (refused || grown) {
    $addUpdateTag(TABLE_AS_TEXT_TAG);
  }
  $insertGeneratedNodes($getEditor(), nodes, selection);
}

// Pasted plain text is Markdown, as the text field would send it: what it formats becomes formats, and the names the
// field knows become mentions again. Into code it goes as it is.
const $plainTextAsMarkdown: ImportMimeTypeFunction = (data, selection, $next) => {
  if (!$isRangeSelection(selection) || $inCode(selection)) {
    return $next();
  }
  const text = data.replace(/\r\n?/gu, "\n");
  if (text.trim() === "") {
    return $next();
  }
  const start = selection.isBackward() ? selection.focus : selection.anchor;
  const { emoji, broadcast } = sendingOf($getEditor());
  const formulas = hasFormulas($getEditor());
  const $read = (read: string) => {
    const ranges = placePicks(read, $known());
    const places = emojiPlaces(read, ranges, broadcast, emoji, codeReader(formulas));
    return readField(read, ranges, places, formulas);
  };
  // A line in a cell begins no block.
  const inCell = $isInCell(start.getNode()) && !text.includes("\n");
  const before = standIn($lineBefore(start)) || (inCell ? "a " : "");
  // A table stands below the line, or goes into the cells from there on, and a formula on its own lines stands below it
  // too; anything else goes on with the line.
  const alone = before === "" || text.includes("|") || /^\s*\$\$/u.test(text) ? $read(text) : null;
  const begins = alone?.blocks[0]?.type;
  const opening = begins === "table" || begins === "formula" ? "" : before;
  const reading = opening === "" && alone !== null ? alone : $read(opening + text);
  const nodes = reading.blocks.map($blockNode);
  const first = nodes[0];
  if (first === undefined || (opening !== "" && !$isParagraphNode(first))) {
    return $next();
  }
  $dropLeading(first, opening.length);
  // Markdown drops the spaces at the edges of a line; pasted next to a word, they keep it apart.
  const lead = opening === "" ? (/^[ \t]*/u.exec(text)?.[0] ?? "") : "";
  const trail = /[ \t]*$/u.exec(text)?.[0] ?? "";
  const last = nodes[nodes.length - 1];
  if (lead !== "" && $isParagraphNode(first)) {
    const head = first.getFirstChild();
    if (head === null) {
      first.append($createTextNode(lead));
    } else {
      head.insertBefore($createTextNode(lead));
    }
  }
  if (trail !== "" && trail !== text && $isParagraphNode(last)) {
    last.append($createTextNode(trail));
  }
  // One line goes on in the link at the caret, or is plain text: inserted as typed there, it keeps the link and the
  // format of the text around it.
  if (
    nodes.length === 1 &&
    begins !== "formula" &&
    $isParagraphNode(first) &&
    ($inLink(start) || $plainAs(first, text))
  ) {
    return $next();
  }
  // Pasted into bold or italic text, its lines keep that format, as typed there.
  const format = selection.format & ~CODE;
  if (format !== 0) {
    for (const node of nodes) {
      if ($isParagraphNode(node)) {
        $addFormat(node, format);
      }
    }
  }
  $insertPasted(nodes, selection, (alone ?? reading).tableRefused);
  return true;
};

const $htmlWithNames: ImportMimeTypeFunction = (data, selection) => {
  const known = $known();
  const { dom, refused } = readPastedHtml(data);
  const nodes = $generateNodesFromDOM($getEditor(), dom);
  $insertPasted(known.length === 0 ? nodes : nodes.flatMap((node) => $withNames(node, known)), selection, refused);
  return true;
};

// A new editor for a composer field. `onError`: what goes wrong in an update. `formulas`: whether the Space has them.
export function createComposerEditor(
  onError: (error: Error) => void,
  formulas: boolean,
): LexicalEditor & { dispose: () => void } {
  return buildEditorFromExtensions({
    name: "@nacho/composer",
    namespace: "nacho-composer",
    theme: THEME,
    onError,
    dependencies: [
      RichTextExtension,
      // Lexical's own announcements are English and outside the catalogs; the toolbar announces what changes.
      [HeadingAnnounceExtension, { disabled: true }],
      [AutoLinkAnnounceExtension, { disabled: true }],
      [
        ClipboardImportExtension,
        { $importMimeType: { "text/plain": [$plainTextAsMarkdown], "text/html": [$htmlWithNames] } },
      ],
      QuoteContainerReplacementExtension,
      ListExtension,
      LinkExtension,
      [AutoLinkExtension, { matchers: [URL_MATCHER] }],
      CodeExtension,
      // No merged cells, no colors and no table in a table; the Tab key is in table.ts.
      [TableExtension, { hasCellBackgroundColor: false, hasCellMerge: false, hasTabHandler: false }],
      HistoryExtension,
      [SubsetExtension, { formulas }],
    ],
  });
}

// --- Blocks into the editor --------------------------------------------------------------------------------------

function $inlineNode(inline: Inline): LexicalNode {
  switch (inline.type) {
    case "text":
      return $createTextNode(inline.text).setFormat(inline.format & FORMATS);
    case "emoji":
      return $createEmojiNode(inline.name, inline.format);
    case "formula":
      return $createFormulaNode(formulaInLine(inline.source), false, inline.format);
    case "mention":
      return $createMentionNode(inline.pick, inline.format);
    case "break":
      return $createLineBreakNode();
    case "link": {
      const link = new LinkNode(inline.url);
      link.append(...inline.children.map($inlineNode));
      return link;
    }
  }
}

// An address written as itself is its text, with its formats: it becomes a link again as the editor recognizes it.
function $inlineNodes(inlines: readonly Inline[]): LexicalNode[] {
  return inlines.flatMap((inline) =>
    inline.type === "link" && inline.auto ? inline.children.map($inlineNode) : [$inlineNode(inline)],
  );
}

function $listNode(list: ListBlock): ListNode {
  const node = $createListNode(list.ordered ? "number" : "bullet", list.start);
  $setState(node, spreadState, list.spread);
  for (const item of list.items) {
    const own = $createListItemNode();
    own.append(...$inlineNodes(item.children));
    node.append(own);
    if (item.list !== null) {
      // The editor nests a list in an item of its own right after the item it belongs to.
      const nested = $createListItemNode();
      nested.append($listNode(item.list));
      node.append(nested);
    }
  }
  return node;
}

function $codeNode(language: string, text: string): ElementNode {
  const node = $createCodeNode(language === "" ? undefined : language);
  text.split("\n").forEach((line, index) => {
    if (index > 0) {
      node.append($createLineBreakNode());
    }
    line.split("\t").forEach((part, tab) => {
      if (tab > 0) {
        node.append($createTabNode());
      }
      if (part !== "") {
        node.append($createTextNode(part));
      }
    });
  });
  return node;
}

function $blockNode(block: Block): ElementNode {
  switch (block.type) {
    case "line": {
      const paragraph = $createParagraphNode();
      paragraph.append(...$inlineNodes(block.children));
      return paragraph;
    }
    case "list":
      return $listNode(block);
    case "quote": {
      const quote = $createQuoteContainerNode();
      quote.append(...block.children.map($blockNode));
      if (quote.getChildrenSize() === 0) {
        quote.append($createParagraphNode());
      }
      return quote;
    }
    case "code":
      return $codeNode(block.language, block.text);
    case "heading":
      return $createHeadingNode(`h${block.level}`).append(...$inlineNodes(block.children));
    case "table":
      return $createTable(
        block.align,
        // As many cells in each row as the header has: a message shows no more.
        block.rows.map((row) => (block.rows[0] ?? []).map((_, column) => $inlineNodes(row[column] ?? []))),
      );
    case "formula":
      return $createParagraphNode().append($createFormulaNode(block.source, true));
  }
}

// Replaces what the editor holds with these blocks.
export function $writeBlocks(blocks: readonly Block[]): void {
  const root = $getRoot();
  root.clear();
  root.append(...blocks.map($blockNode));
  if (root.getChildrenSize() === 0) {
    root.append($createParagraphNode());
  }
}

// --- Blocks out of the editor ------------------------------------------------------------------------------------

// A run of text; with a search, the names it looks for in it as emoji.
function $textInlines(node: TextNode, search: Search | null): LinkInline[] {
  const text = withoutMarks(node.getTextContent());
  const format = node.getFormat() & FORMATS;
  const inlines: LinkInline[] = [];
  let end = 0;
  if (search !== null && (format & CODE) === 0) {
    const looked = (name: string, at: number) => search.known.has(name) && !search.ruledOut.has(placeOf({ node, at }));
    for (const { at, name } of colonNames(text, looked)) {
      search.found.push({ node, at, name });
      inlines.push({ type: "text", text: text.slice(end, at), format }, { type: "emoji", name, format });
      end = at + emojiText(name).length;
    }
  }
  inlines.push({ type: "text", text: text.slice(end), format });
  return inlines;
}

function $emojiInline(node: EmojiNode, search: Search | null): LinkInline {
  search?.found.push({ node, at: 0, name: node.name() });
  return { type: "emoji", name: node.name(), format: node.getFormat() & FORMATS };
}

function $formulaInline(node: FormulaNode): LinkInline {
  return { type: "formula", source: withoutMarks(node.source()), format: node.getFormat() & FORMATS };
}

function $linkInlines(nodes: readonly LexicalNode[], search: Search | null): LinkInline[] {
  return nodes.flatMap((node) => {
    if ($isEmojiNode(node)) {
      return [$emojiInline(node, search)];
    }
    if ($isFormulaNode(node)) {
      return [$formulaInline(node)];
    }
    if ($isTextNode(node)) {
      return $textInlines(node, $isMentionNode(node) ? null : search);
    }
    return $isElementNode(node) ? $linkInlines(node.getChildren(), search) : [];
  });
}

function $inlines(nodes: readonly LexicalNode[], search: Search | null): Inline[] {
  const inlines: Inline[] = [];
  for (const node of nodes) {
    if ($isMentionNode(node)) {
      const pick = node.pick();
      inlines.push(
        ...(pick === null
          ? $textInlines(node, null)
          : [{ type: "mention" as const, pick, format: node.getFormat() & FORMATS }]),
      );
    } else if ($isEmojiNode(node)) {
      inlines.push($emojiInline(node, search));
    } else if ($isFormulaNode(node)) {
      inlines.push($formulaInline(node));
    } else if ($isLineBreakNode(node)) {
      inlines.push({ type: "break" });
    } else if ($isTextNode(node)) {
      inlines.push(...$textInlines(node, search));
    } else if ($isLinkNode(node)) {
      const children = $linkInlines(node.getChildren(), search);
      inlines.push({ type: "link", url: withoutMarks(node.getURL()), auto: $isAutoLinkNode(node), children });
    } else if ($isElementNode(node)) {
      inlines.push(...$inlines(node.getChildren(), search));
    }
  }
  return inlines;
}

function $list(node: ListNode, search: Search | null): ListBlock {
  const items: ListItem[] = [];
  for (const child of node.getChildren()) {
    if (!$isListItemNode(child)) {
      continue;
    }
    const [only] = child.getChildren();
    if (child.getChildrenSize() === 1 && $isListNode(only)) {
      const nested = $list(only, search);
      const previous = items[items.length - 1];
      if (previous !== undefined && previous.list === null) {
        previous.list = nested;
      } else {
        items.push({ children: [], list: nested });
      }
      continue;
    }
    const inner = child.getChildren().filter((entry) => !$isListNode(entry));
    items.push({ children: $inlines(inner, search), list: null });
  }
  return {
    type: "list",
    ordered: node.getListType() === "number",
    start: node.getStart(),
    spread: $getState(node, spreadState),
    items,
  };
}

function $block(node: LexicalNode, search: Search | null): Block[] {
  if ($isListNode(node)) {
    return [$list(node, search)];
  }
  if ($isQuoteContainerNode(node)) {
    return [{ type: "quote", children: node.getChildren().flatMap((child) => $block(child, search)) }];
  }
  if ($isCodeNode(node)) {
    return [
      { type: "code", language: withoutMarks(node.getLanguage() ?? ""), text: withoutMarks(node.getTextContent()) },
    ];
  }
  if ($isHeadingNode(node)) {
    const level = headingLevel(Number(node.getTag().slice(1)));
    return [{ type: "heading", level, children: $inlines(node.getChildren(), search) }];
  }
  if ($isTableNode(node)) {
    const { align, rows } = $tableContent(node);
    return [{ type: "table", align, rows: rows.map((row) => row.map((cell) => $inlines(cell, search))) }];
  }
  const formula = $displayedIn(node);
  if (formula !== null) {
    return [{ type: "formula", source: withoutMarks(formula.source()) }];
  }
  return [{ type: "line", children: $inlines($isElementNode(node) ? node.getChildren() : [node], search) }];
}

// What the editor holds, as blocks; with a search, the names it looks for as emoji.
export function $readBlocks(search: Search | null = null): Block[] {
  const nodes = $getRoot().getChildren();
  const last = nodes[nodes.length - 1];
  // The empty line below a table at the end is the editor's own (table.ts).
  const own = $isParagraphNode(last) && last.isEmpty() && $isTableNode(last.getPreviousSibling());
  return nodes.slice(0, own ? -1 : undefined).flatMap((node) => $block(node, search));
}

// --- The field ---------------------------------------------------------------------------------------------------

// Marks the update that loads a text from outside: it is not a change of the field, and its emoji are read from it.
export const LOAD_TAG = "nacho-load";

// What the editor shows, line by line, and where each node stands in it.
interface Shown {
  text: string;
  nodes: { node: LexicalNode; start: number; end: number }[];
}

function $shown(): Shown {
  const shown: Shown = { text: "", nodes: [] };
  const visit = (node: LexicalNode): void => {
    const place = { node, start: shown.text.length, end: 0 };
    shown.nodes.push(place);
    if ($isElementNode(node)) {
      node.getChildren().forEach(visit);
    } else {
      shown.text += node.getTextContent();
    }
    place.end = shown.text.length;
    if ($isElementNode(node) && !node.isInline()) {
      shown.text += "\n";
    }
  };
  visit($getRoot());
  return shown;
}

function $offsetIn({ nodes }: Shown, point: PointType): number {
  const node = point.getNode();
  const child = $isElementNode(node) ? node.getChildAtIndex(point.offset) : null;
  const place = nodes.find((entry) => entry.node.is(child ?? node));
  if (point.type === "text") {
    return (place?.start ?? 0) + point.offset;
  }
  return (child === null ? place?.end : place?.start) ?? 0;
}

function $goTo({ nodes }: Shown, point: PointType, offset: number): void {
  const leaves = nodes.filter(({ node }) => !$isElementNode(node) || node.isEmpty());
  // Between two lines (of two lists that the editor makes one right after this), the next one.
  const place = leaves.find(({ end }) => offset <= end) ?? leaves[leaves.length - 1];
  if (place === undefined) {
    return;
  }
  const { node, start, end } = place;
  if ($isElementNode(node)) {
    point.set(node.getKey(), 0, "element");
  } else if ($isTextNode(node) && !$isMentionNode(node)) {
    point.set(node.getKey(), Math.min(Math.max(offset, start), end) - start, "text");
  } else {
    const index = node.getIndexWithinParent();
    point.set(node.getParentOrThrow().getKey(), offset <= start ? index : index + 1, "element");
  }
}

// Runs what reads the text anew and puts the selection back where it was in it. What was Markdown until now has its signs
// as text then (`:x:` in italics becomes `:_x_:`), and spaces at the end of a line are gone, which the text of the field
// does not have: where the person goes on typing, they stay.
function $keepSelection(replace: () => void): void {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) {
    replace();
    return;
  }
  const { format } = selection;
  const before = $shown();
  const passed = [selection.anchor, selection.focus].map((point) => before.text.slice(0, $offsetIn(before, point)));
  replace();
  const after = $shown();
  const next = $createRangeSelection();
  let gone = "";
  [next.anchor, next.focus].forEach((point, index) => {
    let offset = 0;
    gone = "";
    for (const char of passed[index] ?? "") {
      let at = offset;
      while (!after.text.startsWith(char, at) && /[_\n]/u.test(after.text[at] ?? "")) {
        at += 1;
      }
      if (after.text.startsWith(char, at)) {
        offset = at + char.length;
        gone = "";
      } else {
        gone += char;
      }
    }
    $goTo(after, point, offset);
  });
  next.format = format;
  $setSelection(next);
  if (next.isCollapsed() && /^[ \t]+$/u.test(gone)) {
    next.insertText(gone);
  }
}

// Puts the field's text into the editor and returns what it was then: written back unchanged, it is the same text. What
// the editor makes of the blocks on its own (two lists of a kind in a row become one) counts as unchanged.
// `inPlace`: the text is the one the field holds, and the caret stays where it is.
export function loadField(
  editor: LexicalEditor,
  text: string,
  ranges: readonly MentionRange[],
  tags: readonly string[] = [],
  inPlace = false,
): Source {
  const { emoji, broadcast } = sendingOf(editor);
  const formulas = hasFormulas(editor);
  const places = emojiPlaces(text, ranges, broadcast, emoji, codeReader(formulas));
  const reading = readField(text, ranges, places, formulas);
  const $write = () => $writeBlocks(reading.blocks);
  const $replace = () => {
    $write();
    // The caret was in a line that is gone: beside the lines, it would be in none (`$formatState`).
    const selection = $getSelection();
    if ($isRangeSelection(selection) && $isRootNode(selection.anchor.getNode())) {
      $getRoot().selectEnd();
    }
  };
  editor.update(inPlace ? () => $keepSelection($write) : $replace, {
    discrete: true,
    tag: ["history-merge", LOAD_TAG, ...tags],
  });
  const source = { ...reading.source, whole: fingerprint(editor.read(() => $readBlocks())) };
  sending.set(editor, { emoji, broadcast, source });
  return source;
}

// The field's text and ranges for what the editor holds now.
export function fieldOf(editor: LexicalEditor, source: Source | null): Field {
  const { text, ranges } = writeField(
    editor.read(() => $readBlocks()),
    source,
    hasFormulas(editor),
  );
  return { text, ranges };
}

// --- Suggestions -------------------------------------------------------------------------------------------------

// The line of the editor a node is in: a paragraph, an item, the code block.
function $lineOf(node: LexicalNode): ElementNode | null {
  let current: LexicalNode | null = node;
  while (current !== null) {
    const parent: ElementNode | null = current.getParent();
    if (parent === null) {
      return null;
    }
    if ($isRootOrShadowRoot(parent) || $isListNode(parent)) {
      return $isElementNode(current) ? current : null;
    }
    current = parent;
  }
  return null;
}

// `$isOpaque`: what counts as one character, like a mention, whatever it says.
function $textBefore(
  line: ElementNode,
  anchor: LexicalNode,
  offset: number,
  $isOpaque: (node: LexicalNode) => boolean,
): string {
  let text = "";
  const visit = (node: LexicalNode): boolean => {
    if (node.is(anchor)) {
      text += $isMentionNode(node) ? "\uFFFC" : node.getTextContent().slice(0, offset);
      return true;
    }
    if ($isMentionNode(node) || $isUnit(node) || $isOpaque(node)) {
      text += "\uFFFC";
    } else if ($isLineBreakNode(node)) {
      text += "\n";
    } else if ($isTextNode(node)) {
      text += node.getTextContent();
    } else if ($isElementNode(node)) {
      for (const child of node.getChildren()) {
        if (visit(child)) {
          return true;
        }
      }
    }
    return false;
  };
  for (const child of line.getChildren()) {
    if (visit(child)) {
      break;
    }
  }
  return text;
}

// The text up to the caret, where a list may open there: the caret in plain text, outside code and links.
export function $caretText($isOpaque: (node: LexicalNode) => boolean = () => false): CaretText | null {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) {
    return null;
  }
  const anchor = selection.anchor.getNode();
  if (!$isTextNode(anchor) || $isMentionNode(anchor) || anchor.hasFormat("code") || $isLinkNode(anchor.getParent())) {
    return null;
  }
  const line = $lineOf(anchor);
  if (line === null || $isCodeNode(line)) {
    return null;
  }
  const text = $textBefore(line, anchor, selection.anchor.offset, $isOpaque);
  const first = $getRoot().getFirstChild();
  return { text, caret: text.length, commands: line.is(first) && $isParagraphLike(line) };
}

function $isParagraphLike(node: LexicalNode): boolean {
  return node instanceof ParagraphNode;
}

// The caret goes behind what was put in, after a space: the one that follows already, or a new one.
function $goOnBehind(put: LexicalNode, format: number): void {
  const next = put.getNextSibling();
  if ($isTextNode(next) && !$isMentionNode(next) && next.getTextContent().startsWith(" ")) {
    next.select(1, 1);
    return;
  }
  const gap = $createTextNode(" ").setFormat(format & ~CODE);
  put.insertAfter(gap);
  gap.select(1, 1);
}

// Puts what was picked in place of what was typed (in the coordinates of $caretText), with a space after it, and the
// caret behind that. false: the text at the caret is no longer what was typed.
export function $insertAtCaret(
  range: Pick<Trigger, "start" | "end">,
  inserted: string,
  pick: MentionPick | null,
): boolean {
  const context = $caretText();
  const selection = $getSelection();
  if (context === null || !$isRangeSelection(selection) || range.end !== context.caret) {
    return false;
  }
  const anchor = selection.anchor.getNode();
  if (!$isTextNode(anchor)) {
    return false;
  }
  const end = selection.anchor.offset;
  const start = end - (range.end - range.start);
  if (start < 0) {
    // What was typed began in another run (`**@An**na`): it goes as a whole.
    return $replaceAcross(anchor, end, range.start, inserted, pick);
  }
  const format = anchor.getFormat();
  const put = pick === null ? $createTextNode(inserted).setFormat(format) : $createMentionNode(pick, format);
  if (start === end) {
    // Nothing is typed yet, as right behind the name of a command: it goes in at the caret, and nothing makes way.
    if (end === 0) {
      anchor.insertBefore(put);
    } else {
      (anchor.splitText(end)[0] ?? anchor).insertAfter(put);
    }
  } else {
    const parts = anchor.splitText(start, end);
    const target =
      parts.find((part) => part.getTextContent() === anchor.getTextContent().slice(start, end)) ?? parts[0];
    const replaced = start === 0 ? parts[0] : parts[1];
    const node = replaced ?? target;
    if (node === undefined) {
      return false;
    }
    node.replace(put);
  }
  $goOnBehind(put, format);
  return true;
}

// The text node and offset at a place in a line, counted as $textBefore counts.
function $pointAt(line: ElementNode, offset: number): { node: TextNode; offset: number } | null {
  let rest = offset;
  const visit = (node: LexicalNode): { node: TextNode; offset: number } | null => {
    if ($isMentionNode(node) || $isUnit(node) || $isLineBreakNode(node)) {
      rest -= 1;
      return null;
    }
    if ($isTextNode(node)) {
      const size = node.getTextContentSize();
      if (rest < size) {
        return { node, offset: rest };
      }
      rest -= size;
      return null;
    }
    if ($isElementNode(node)) {
      for (const child of node.getChildren()) {
        const found = visit(child);
        if (found !== null) {
          return found;
        }
      }
    }
    return null;
  };
  return visit(line);
}

// Puts what was picked in place of the text from `start` (in the line) to the caret, across runs of other formats; it
// takes the format of where the text began.
function $replaceAcross(
  anchor: TextNode,
  end: number,
  start: number,
  inserted: string,
  pick: MentionPick | null,
): boolean {
  const line = $lineOf(anchor);
  const from = line === null ? null : $pointAt(line, start);
  if (from === null || $isMentionNode(from.node)) {
    return false;
  }
  const format = from.node.getFormat();
  const replaced = $createRangeSelection();
  replaced.anchor.set(from.node.getKey(), from.offset, "text");
  replaced.focus.set(anchor.getKey(), end, "text");
  $setSelection(replaced);
  replaced.removeText();
  const put = pick === null ? $createTextNode(inserted).setFormat(format) : $createMentionNode(pick, format);
  const after = $getSelection();
  if (!$isRangeSelection(after)) {
    return false;
  }
  after.insertNodes([put]);
  $goOnBehind(put, format);
  return true;
}

function $isAtEnd(link: LinkNode, { key, offset, type }: PointType): boolean {
  const last = type === "text" ? link.getLastDescendant() : link;
  return (
    key === last?.getKey() && offset === ($isElementNode(last) ? last.getChildrenSize() : last.getTextContentSize())
  );
}

// Inserts text at the caret (an emoji from the picker) in place of what is selected, with a space before it where
// `spaced` asks for one, and a space after it as after a suggestion (insertAt in mentions.ts).
export function $insertText(text: string, spaced: (before: string) => boolean): void {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) {
    return;
  }
  if (!selection.isCollapsed()) {
    selection.removeText();
  }
  const link = $ancestor(selection.anchor.getNode(), $isLinkNode);
  if (link !== null && $isAtEnd(link, selection.anchor)) {
    // Written there, it goes on behind the link: that is what the space is asked for.
    link.selectNext(0, 0);
  }
  const glued = !$inCode(selection) && spaced($lineBefore(selection.anchor));
  selection.insertText(`${glued ? " " : ""}${text}`);
  const after = $getSelection();
  if (!$isRangeSelection(after)) {
    return;
  }
  const node = after.anchor.getNode();
  const offset = after.anchor.offset;
  if ($isTextNode(node) && !$isMentionNode(node) && node.getTextContent().slice(offset).startsWith(" ")) {
    node.select(offset + 1, offset + 1);
    return;
  }
  after.insertText(" ");
}

// Puts a name at the caret in place of what is selected, on its own: with a space before it behind anything else, and one
// after it. In code a name is text, and behind a link it does not become part of it.
export function $insertMention(pick: MentionPick): void {
  const caret = $getSelection();
  // Emptied while somebody was writing in it, as when a message goes out, a field holds its caret between the blocks.
  if ($isRangeSelection(caret) && $isRootNode(caret.anchor.getNode())) {
    $getRoot().selectEnd();
  }
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) {
    return;
  }
  if ($inCode(selection)) {
    $insertText(pickText(pick), () => false);
    return;
  }
  if (!selection.isCollapsed()) {
    selection.removeText();
  }
  const link = $ancestor(selection.anchor.getNode(), $isLinkNode);
  link?.selectNext(0, 0);
  const at = $getSelection();
  if (!$isRangeSelection(at)) {
    return;
  }
  const before = $lineBefore(at.anchor);
  if (before !== "" && !/\s$/u.test(before)) {
    at.insertText(" ");
  }
  const put = $createMentionNode(pick, at.format);
  $getSelection()?.insertNodes([put]);
  $goOnBehind(put, at.format);
}

// --- Formats and blocks ------------------------------------------------------------------------------------------

// The size of the lines the selection starts in; null where they cannot be headings.
function $lineSize(anchor: LexicalNode): LineSize | null {
  const line = $lineOf(anchor);
  if (line === null || !$isBlockHolder(line.getParent())) {
    return null;
  }
  if ($isHeadingNode(line)) {
    return headingLevel(Number(line.getTag().slice(1)));
  }
  return $isParagraphNode(line) && $displayedIn(line) === null ? 0 : null;
}

export function $formatState(): FormatState {
  const selection = $getSelection();
  const formula = $selectedFormula();
  if (formula !== null) {
    const line = formula.getParent();
    return {
      ...NO_FORMATS,
      size: null,
      formula: { key: formula.getKey(), source: formula.source(), display: formula.display() },
      ownLines: $isParagraphNode(line) && $isBlockHolder(line.getParent()),
    };
  }
  if ($isTableSelection(selection)) {
    const texts = selection.getNodes().filter($isTextNode);
    const all = (format: Format) => texts.length > 0 && texts.every((text) => text.hasFormat(format));
    return {
      ...NO_FORMATS,
      formats: {
        bold: all("bold"),
        italic: all("italic"),
        strikethrough: all("strikethrough"),
        code: all("code"),
      },
      size: null,
      table: $tableState(),
      cells: true,
      ownLines: false,
    };
  }
  if (!$isRangeSelection(selection)) {
    return NO_FORMATS;
  }
  const anchor = selection.anchor.getNode();
  const block = $lineOf(anchor);
  const list = $ancestor(anchor, $isListNode);
  const link = $ancestor(anchor, $isLinkNode);
  return {
    formats: {
      bold: selection.hasFormat("bold"),
      italic: selection.hasFormat("italic"),
      strikethrough: selection.hasFormat("strikethrough"),
      code: selection.hasFormat("code"),
    },
    link: link === null || $isAutoLinkNode(link) ? null : link.getURL(),
    list: list === null ? null : list.getListType() === "number" ? "number" : "bullet",
    quote: $ancestor(anchor, $isQuoteContainerNode) !== null,
    codeBlock: $ancestor(anchor, $isCodeNode) !== null,
    size: $lineSize(anchor),
    table: $tableState(),
    cells: false,
    formula: null,
    ownLines: $isParagraphNode(block) && $isBlockHolder(block.getParent()),
  };
}

export function toggleFormat(editor: LexicalEditor, format: Format): void {
  editor.dispatchCommand(FORMAT_TEXT_COMMAND, format satisfies TextFormatType);
}

// The block of the text, a quote or a cell that a node is in.
function $blockOf(node: LexicalNode): ElementNode | null {
  let current: LexicalNode | null = node;
  while (current !== null) {
    const parent: ElementNode | null = current.getParent();
    if (parent !== null && $isRootOrShadowRoot(parent)) {
      return $isElementNode(current) ? current : null;
    }
    current = parent;
  }
  return null;
}

// The blocks of the root (or of the quote the selection is in) that the selection touches.
function $selectedBlocks(): ElementNode[] {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) {
    return [];
  }
  const [first, last] = selection.isBackward()
    ? [$blockOf(selection.focus.getNode()), $blockOf(selection.anchor.getNode())]
    : [$blockOf(selection.anchor.getNode()), $blockOf(selection.focus.getNode())];
  if (first === null || last === null || !first.getParent()?.is(last.getParent())) {
    return first === null ? [] : [first];
  }
  const blocks: ElementNode[] = [first];
  for (let node = first.getNextSibling(); node !== null && !blocks.includes(last); node = node.getNextSibling()) {
    if ($isElementNode(node)) {
      blocks.push(node);
    }
  }
  return blocks;
}

function $toggleQuote(): void {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) {
    return;
  }
  const quote = $ancestor(selection.anchor.getNode(), $isQuoteContainerNode);
  if (quote !== null) {
    for (const child of quote.getChildren()) {
      quote.insertBefore(child);
    }
    quote.remove();
    return;
  }
  const blocks = $selectedBlocks();
  const [first] = blocks;
  if (first === undefined) {
    return;
  }
  const container = $createQuoteContainerNode();
  first.insertBefore(container);
  container.append(...blocks);
}

function $toggleCodeBlock(): void {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) {
    return;
  }
  const code = $ancestor(selection.anchor.getNode(), $isCodeNode);
  if (code !== null) {
    const lines = code.getTextContent().split("\n");
    const paragraphs = lines.map((line) => $createParagraphNode().append($createTextNode(line)));
    for (const paragraph of paragraphs) {
      code.insertBefore(paragraph);
    }
    code.remove();
    paragraphs[paragraphs.length - 1]?.selectEnd();
    return;
  }
  const blocks = $selectedBlocks();
  const [first] = blocks;
  if (first === undefined) {
    return;
  }
  const node = $codeNode("", blocks.map((block) => block.getTextContent()).join("\n"));
  first.insertBefore(node);
  for (const block of blocks) {
    block.remove();
  }
  node.selectEnd();
}

export function toggleBlock(editor: LexicalEditor, kind: BlockKind, state: FormatState): void {
  // A cell holds one line of text.
  if (state.table !== null) {
    return;
  }
  switch (kind) {
    case "bullet":
      editor.dispatchCommand(state.list === "bullet" ? REMOVE_LIST_COMMAND : INSERT_UNORDERED_LIST_COMMAND, undefined);
      return;
    case "number":
      editor.dispatchCommand(state.list === "number" ? REMOVE_LIST_COMMAND : INSERT_ORDERED_LIST_COMMAND, undefined);
      return;
    case "quote":
      editor.update($toggleQuote);
      return;
    case "code":
      editor.update($toggleCodeBlock);
      return;
  }
}

// Gives the lines the selection touches a size: text, or a heading.
export function $setLineSize(size: LineSize): void {
  for (const block of $selectedBlocks()) {
    if (($isParagraphNode(block) && $displayedIn(block) === null) || $isHeadingNode(block)) {
      if ($isBlockHolder(block.getParent())) {
        block.replace(size === 0 ? $createParagraphNode() : $createHeadingNode(`h${size}`), true);
      }
    }
  }
}

// Puts a new table where the caret is; false: the text holds as many cells as a message shows, or no table fits here.
export function $addTable(): boolean {
  const selection = $getSelection();
  const caret = $isRangeSelection(selection) ? selection.focus.getNode() : null;
  if (caret === null) {
    return false;
  }
  if ($isRootNode(caret)) {
    caret.selectEnd();
  }
  const at = $getSelection();
  const block = $isRangeSelection(at) ? $blockOf(at.focus.getNode()) : null;
  return block !== null && $isBlockHolder(block.getParent()) && $insertTable(block);
}

// Sets the selected formula, puts a new one in place of the selection, or removes it (null). Behind it the caret goes
// on.
export function $setFormula(formula: FormulaState | null): void {
  const selected = $selectedFormula();
  if (formula === null) {
    if (selected !== null) {
      selected.selectPrevious();
      selected.remove();
    }
    return;
  }
  const { source, display } = formula;
  if (selected !== null) {
    selected.setFormula(display ? source : formulaInLine(source), display);
    selected.selectNext(0, 0);
    return;
  }
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) {
    return;
  }
  const node = $createFormulaNode(display ? source : formulaInLine(source), display, selection.format & ~CODE);
  selection.insertNodes([node]);
  node.selectNext(0, 0);
}

// Sets the address of the link at the selection, makes the selection one, or removes it (`url` null). Without a
// selection the address becomes the link's text.
export function $setLink(url: string | null): void {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) {
    return;
  }
  if (url !== null && selection.isCollapsed() && $ancestor(selection.anchor.getNode(), $isLinkNode) === null) {
    const link = new LinkNode(url);
    const text = $createTextNode(url);
    link.append(text);
    selection.insertNodes([link]);
    link.selectNext(0, 0);
    return;
  }
  $toggleLink(url);
}
