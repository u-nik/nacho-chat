// What the rich-text field shows of itself to the components around it, without Lexical: the components import this
// module directly, the editor only through `import()` of controller.ts (specification 5.12).

export type Format = "bold" | "italic" | "strikethrough" | "code";
export type BlockKind = "bullet" | "number" | "quote" | "code";
// The size of a line: text, or a heading of one of three sizes.
export const LINE_SIZES = [0, 1, 2, 3] as const;
export type LineSize = (typeof LINE_SIZES)[number];
export type ColumnAlignment = "left" | "center" | "right" | null;

// The table the caret is in. The header is row 0; `rows` counts those below it.
export interface TableState {
  row: number;
  column: number;
  rows: number;
  columns: number;
  // Of the column the caret is in.
  align: ColumnAlignment;
  // Whether a message shows a table with one more.
  moreRows: boolean;
  moreColumns: boolean;
}

// What the table's menu does to the row or column the caret is in, or to the whole table.
export type TableChange =
  | { kind: "addRow" | "addColumn"; before: boolean }
  | { kind: "removeRow" | "removeColumn" | "remove" }
  | { kind: "align"; align: ColumnAlignment };

// A formula in the field: its LaTeX, and whether it stands on its own lines.
export interface FormulaState {
  source: string;
  display: boolean;
}

// The formula that is selected: `key` names its element (`FormulaPlace`).
export interface SelectedFormula extends FormulaState {
  key: string;
}

// What the toolbar shows as on for the selection.
export interface FormatState {
  formats: Record<Format, boolean>;
  link: string | null;
  list: "bullet" | "number" | null;
  quote: boolean;
  codeBlock: boolean;
  // null: no line here can become a heading (in a list, a table, code).
  size: LineSize | null;
  table: TableState | null;
  // Several cells of it are selected: a link or a formula has no one place in them.
  cells: boolean;
  formula: SelectedFormula | null;
  // Whether a formula here can stand on lines of its own.
  ownLines: boolean;
}

export const NO_FORMATS: FormatState = {
  formats: { bold: false, italic: false, strikethrough: false, code: false },
  link: null,
  list: null,
  quote: false,
  codeBlock: false,
  size: 0,
  table: null,
  cells: false,
  formula: null,
  ownLines: true,
};

// An emoji of the Space in the field: its name, and the element its picture goes into.
export interface EmojiElement {
  key: string;
  name: string;
  element: HTMLElement;
}

// A formula in the field, and the element it is drawn into. `drawn`: whether the message would draw it.
export interface FormulaPlace extends FormulaState {
  key: string;
  element: HTMLElement;
  drawn: boolean;
}

// What is typed at the caret, as the suggestion lists read it (triggerAt in mentions.ts): the line up to the caret, a
// mention or an emoji in it as one character that starts nothing. `commands`: a `/` here opens the commands, at the start of the
// first line only.
export interface CaretText {
  text: string;
  caret: number;
  commands: boolean;
}

// What the field shows around the caret: what is typed there for the suggestion lists, which formats apply there for
// the toolbar, and whether the field is empty for the placeholder.
export interface RichView {
  caret: CaretText | null;
  formats: FormatState;
  empty: boolean;
}

export const EMPTY_VIEW: RichView = { caret: null, formats: NO_FORMATS, empty: true };

// A key as the composer's handlers read it, from the text area or from the editor.
export interface FieldKey {
  key: string;
  shiftKey: boolean;
  nativeEvent: KeyboardEvent;
  preventDefault: () => void;
}

function sameTable(left: TableState | null, right: TableState | null): boolean {
  return (
    left?.row === right?.row &&
    left?.column === right?.column &&
    left?.rows === right?.rows &&
    left?.columns === right?.columns &&
    left?.align === right?.align &&
    left?.moreRows === right?.moreRows &&
    left?.moreColumns === right?.moreColumns
  );
}

function sameFormats(left: FormatState, right: FormatState): boolean {
  return (
    left.formats.bold === right.formats.bold &&
    left.formats.italic === right.formats.italic &&
    left.formats.strikethrough === right.formats.strikethrough &&
    left.formats.code === right.formats.code &&
    left.link === right.link &&
    left.list === right.list &&
    left.quote === right.quote &&
    left.codeBlock === right.codeBlock &&
    left.size === right.size &&
    left.cells === right.cells &&
    left.ownLines === right.ownLines &&
    left.formula?.key === right.formula?.key &&
    left.formula?.source === right.formula?.source &&
    left.formula?.display === right.formula?.display &&
    sameTable(left.table, right.table)
  );
}

// Whether two views show the same: the field reports one after every update, the components render only a new one.
export function sameView(left: RichView, right: RichView): boolean {
  return (
    left.empty === right.empty &&
    sameFormats(left.formats, right.formats) &&
    left.caret?.text === right.caret?.text &&
    left.caret?.caret === right.caret?.caret &&
    left.caret?.commands === right.caret?.commands
  );
}
