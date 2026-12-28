import { $insertGeneratedNodes, ClipboardImportExtension, type ImportMimeTypeFunction } from "@lexical/clipboard";
import { $createCodeNode, $isCodeNode, CodeExtension } from "@lexical/code-core";
import { buildEditorFromExtensions, defineExtension } from "@lexical/extension";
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
  INLINE_CODE,
  ITALIC_STAR,
  ITALIC_UNDERSCORE,
  LINK as LINK_SHORTCUT,
  ORDERED_LIST,
  QUOTE,
  registerMarkdownShortcuts,
  STRIKETHROUGH as STRIKETHROUGH_SHORTCUT,
  UNORDERED_LIST,
} from "@lexical/markdown";
import {
  $createQuoteContainerNode,
  $isQuoteContainerNode,
  HeadingAnnounceExtension,
  HeadingNode,
  QuoteContainerReplacementExtension,
  RichTextExtension,
} from "@lexical/rich-text";
import { mergeRegister } from "@lexical/utils";
import {
  $applyNodeReplacement,
  $createLineBreakNode,
  $createParagraphNode,
  $createRangeSelection,
  $createTabNode,
  $createTextNode,
  $getEditor,
  $getRoot,
  $getSelection,
  $getState,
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
  createState,
  type EditorConfig,
  type ElementNode,
  FORMAT_TEXT_COMMAND,
  type LexicalEditor,
  type LexicalNode,
  ParagraphNode,
  type PointType,
  type RangeSelection,
  type SerializedTextNode,
  type TextFormatType,
  TextNode,
} from "lexical";
import { safeLinkTarget } from "../markdown.ts";
import { type MentionPick, type MentionRange, pickText, placePicks, type Trigger } from "../mentions.ts";
import {
  type Block,
  CODE,
  FORMATS,
  fingerprint,
  type Inline,
  type ListBlock,
  type ListItem,
  type TextRun,
  withoutMarks,
} from "./document.ts";
import { readField, type Source } from "./read.ts";
import { type BlockKind, type CaretText, type Format, type FormatState, NO_FORMATS } from "./view.ts";
import { type Field, writeField } from "./write.ts";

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

// The classes of the editor's elements: as close to the rendered message (message-body.tsx) as the editor allows.
export const THEME = {
  paragraph: "m-0",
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

// What typing Markdown still does in the editor: the signs of the subset become formats and blocks as they are typed.
const SHORTCUTS = [
  QUOTE,
  UNORDERED_LIST,
  ORDERED_LIST,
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

// What the editor takes in only as the subset knows it, whatever pasting or a shortcut of the browser brings: formats
// beyond it, styles, alignment and indentation go, a heading becomes a line, and a link only stays one if the message
// would show it as one.
const SubsetExtension = defineExtension({
  name: "@nacho/composer-subset",
  nodes: () => [MentionNode],
  register: (editor) =>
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
      editor.registerNodeTransform(ParagraphNode, (node) => {
        if (node.getFormatType() !== "" || node.getIndent() !== 0) {
          node.setFormat("");
          node.setIndent(0);
        }
      }),
      editor.registerNodeTransform(HeadingNode, (node) => {
        node.replace($createParagraphNode(), true);
      }),
      editor.registerNodeTransform(LinkNode, (node) => {
        if (!$isAutoLinkNode(node) && safeLinkTarget(node.getURL()) === null) {
          for (const child of node.getChildren()) {
            node.insertBefore(child);
          }
          node.remove();
        }
      }),
      registerMarkdownShortcuts(editor, SHORTCUTS),
    ),
});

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

// What stands before a point in its line.
function $lineBefore(point: PointType): string {
  const node = point.getNode();
  const line = $lineOf(node) ?? ($isElementNode(node) ? node : null);
  if (line === null) {
    return "";
  }
  if (point.type === "text") {
    return $textBefore(line, node, point.offset);
  }
  const children = $isElementNode(node) ? node.getChildren().slice(0, point.offset) : [];
  const before = children.map((child) => ($isLineBreakNode(child) ? "\n" : child.getTextContent())).join("");
  return node.is(line) ? before : $textBefore(line, node, 0) + before;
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
  if ($isTextNode(node)) {
    if (!node.hasFormat("code")) {
      node.setFormat(node.getFormat() | format);
    }
  } else if ($isElementNode(node)) {
    for (const child of node.getChildren()) {
      $addFormat(child, format);
    }
  }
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
  const opening = standIn($lineBefore(start));
  const read = opening + text;
  const { blocks } = readField(read, placePicks(read, $known()));
  const nodes = blocks.map($blockNode);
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
  if (nodes.length === 1 && $isParagraphNode(first) && ($inLink(start) || $plainAs(first, text))) {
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
  $insertGeneratedNodes($getEditor(), nodes, selection);
  return true;
};

const $htmlWithNames: ImportMimeTypeFunction = (data, selection, $next) => {
  const known = $known();
  if (known.length === 0) {
    return $next();
  }
  const editor = $getEditor();
  const nodes = $generateNodesFromDOM(editor, new DOMParser().parseFromString(data, "text/html"));
  $insertGeneratedNodes(
    editor,
    nodes.flatMap((node) => $withNames(node, known)),
    selection,
  );
  return true;
};

// A new editor for a composer field. `onError`: what goes wrong in an update.
export function createComposerEditor(onError: (error: Error) => void): LexicalEditor & { dispose: () => void } {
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
      HistoryExtension,
      SubsetExtension,
    ],
  });
}

// --- Blocks into the editor --------------------------------------------------------------------------------------

function $textNode(run: TextRun): LexicalNode {
  return $createTextNode(run.text).setFormat(run.format & FORMATS);
}

function $inlineNode(inline: Inline): LexicalNode {
  switch (inline.type) {
    case "text":
      return $textNode(inline);
    case "mention":
      return $createMentionNode(inline.pick, inline.format);
    case "break":
      return $createLineBreakNode();
    case "link": {
      const link = new LinkNode(inline.url);
      link.append(...inline.children.map($textNode));
      return link;
    }
  }
}

// An address written as itself is its text, with its formats: it becomes a link again as the editor recognizes it.
function $inlineNodes(inlines: readonly Inline[]): LexicalNode[] {
  return inlines.flatMap((inline) =>
    inline.type === "link" && inline.auto ? inline.children.map($textNode) : [$inlineNode(inline)],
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

function $runs(nodes: readonly LexicalNode[], into: TextRun[]): void {
  for (const node of nodes) {
    if ($isMentionNode(node) || $isTextNode(node)) {
      into.push({ type: "text", text: withoutMarks(node.getTextContent()), format: node.getFormat() & FORMATS });
    } else if ($isElementNode(node)) {
      $runs(node.getChildren(), into);
    }
  }
}

function $inlines(nodes: readonly LexicalNode[]): Inline[] {
  const inlines: Inline[] = [];
  for (const node of nodes) {
    if ($isMentionNode(node)) {
      const pick = node.pick();
      inlines.push(
        pick === null
          ? { type: "text", text: withoutMarks(node.getTextContent()), format: node.getFormat() & FORMATS }
          : { type: "mention", pick, format: node.getFormat() & FORMATS },
      );
    } else if ($isLineBreakNode(node)) {
      inlines.push({ type: "break" });
    } else if ($isTabNode(node)) {
      inlines.push({ type: "text", text: "\t", format: node.getFormat() & FORMATS });
    } else if ($isTextNode(node)) {
      inlines.push({ type: "text", text: withoutMarks(node.getTextContent()), format: node.getFormat() & FORMATS });
    } else if ($isLinkNode(node)) {
      const children: TextRun[] = [];
      $runs(node.getChildren(), children);
      inlines.push({ type: "link", url: withoutMarks(node.getURL()), auto: $isAutoLinkNode(node), children });
    } else if ($isElementNode(node)) {
      inlines.push(...$inlines(node.getChildren()));
    }
  }
  return inlines;
}

function $list(node: ListNode): ListBlock {
  const items: ListItem[] = [];
  for (const child of node.getChildren()) {
    if (!$isListItemNode(child)) {
      continue;
    }
    const [only] = child.getChildren();
    if (child.getChildrenSize() === 1 && $isListNode(only)) {
      const nested = $list(only);
      const previous = items[items.length - 1];
      if (previous !== undefined && previous.list === null) {
        previous.list = nested;
      } else {
        items.push({ children: [], list: nested });
      }
      continue;
    }
    items.push({ children: $inlines(child.getChildren().filter((inner) => !$isListNode(inner))), list: null });
  }
  return {
    type: "list",
    ordered: node.getListType() === "number",
    start: node.getStart(),
    spread: $getState(node, spreadState),
    items,
  };
}

function $block(node: LexicalNode): Block[] {
  if ($isListNode(node)) {
    return [$list(node)];
  }
  if ($isQuoteContainerNode(node)) {
    return [{ type: "quote", children: node.getChildren().flatMap($block) }];
  }
  if ($isCodeNode(node)) {
    return [
      { type: "code", language: withoutMarks(node.getLanguage() ?? ""), text: withoutMarks(node.getTextContent()) },
    ];
  }
  if ($isElementNode(node)) {
    return [{ type: "line", children: $inlines(node.getChildren()) }];
  }
  return [{ type: "line", children: $inlines([node]) }];
}

// What the editor holds, as blocks.
export function $readBlocks(): Block[] {
  return $getRoot().getChildren().flatMap($block);
}

// --- The field ---------------------------------------------------------------------------------------------------

// Puts the field's text into the editor and returns what it was then: written back unchanged, it is the same text. What
// the editor makes of the blocks on its own (two lists of a kind in a row become one) counts as unchanged.
export function loadField(
  editor: LexicalEditor,
  text: string,
  ranges: readonly MentionRange[],
  tags: readonly string[] = [],
): Source {
  const reading = readField(text, ranges);
  editor.update(() => $writeBlocks(reading.blocks), {
    discrete: true,
    tag: ["history-merge", ...tags],
  });
  return { ...reading.source, whole: fingerprint(editor.read($readBlocks)) };
}

// The field's text and ranges for what the editor holds now.
export function fieldOf(editor: LexicalEditor, source: Source | null): Field {
  return writeField(editor.read($readBlocks), source);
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

function $textBefore(line: ElementNode, anchor: LexicalNode, offset: number): string {
  let text = "";
  const visit = (node: LexicalNode): boolean => {
    if (node.is(anchor)) {
      text += $isMentionNode(node) ? "\uFFFC" : node.getTextContent().slice(0, offset);
      return true;
    }
    if ($isMentionNode(node)) {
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
export function $caretText(): CaretText | null {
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
  const text = $textBefore(line, anchor, selection.anchor.offset);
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
    if ($isMentionNode(node) || $isLineBreakNode(node)) {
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
  const context = $caretText();
  selection.insertText(`${context !== null && spaced(context.text) ? " " : ""}${text}`);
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

function $ancestor<T extends LexicalNode>(node: LexicalNode, is: (candidate: LexicalNode) => candidate is T): T | null {
  for (let current: LexicalNode | null = node; current !== null; current = current.getParent()) {
    if (is(current)) {
      return current;
    }
  }
  return null;
}

export function $formatState(): FormatState {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) {
    return NO_FORMATS;
  }
  const anchor = selection.anchor.getNode();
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
  };
}

export function toggleFormat(editor: LexicalEditor, format: Format): void {
  editor.dispatchCommand(FORMAT_TEXT_COMMAND, format satisfies TextFormatType);
}

// The blocks of the root (or of the quote the selection is in) that the selection touches.
function $selectedBlocks(): ElementNode[] {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) {
    return [];
  }
  const top = (node: LexicalNode): ElementNode | null => {
    let current: LexicalNode | null = node;
    while (current !== null) {
      const parent: ElementNode | null = current.getParent();
      if (parent !== null && $isRootOrShadowRoot(parent)) {
        return $isElementNode(current) ? current : null;
      }
      current = parent;
    }
    return null;
  };
  const [first, last] = selection.isBackward()
    ? [top(selection.focus.getNode()), top(selection.anchor.getNode())]
    : [top(selection.anchor.getNode()), top(selection.focus.getNode())];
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
