// What the rich-text field shows of itself to the components around it, without Lexical: the components import this
// module directly, the editor only through `import()` of controller.ts (specification 5.12).

export type Format = "bold" | "italic" | "strikethrough" | "code";
export type BlockKind = "bullet" | "number" | "quote" | "code";

// What the toolbar shows as on for the selection.
export interface FormatState {
  formats: Record<Format, boolean>;
  link: string | null;
  list: "bullet" | "number" | null;
  quote: boolean;
  codeBlock: boolean;
}

export const NO_FORMATS: FormatState = {
  formats: { bold: false, italic: false, strikethrough: false, code: false },
  link: null,
  list: null,
  quote: false,
  codeBlock: false,
};

// An emoji of the Space in the field: its name, and the element its picture goes into.
export interface EmojiElement {
  key: string;
  name: string;
  element: HTMLElement;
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

function sameFormats(left: FormatState, right: FormatState): boolean {
  return (
    left.formats.bold === right.formats.bold &&
    left.formats.italic === right.formats.italic &&
    left.formats.strikethrough === right.formats.strikethrough &&
    left.formats.code === right.formats.code &&
    left.link === right.link &&
    left.list === right.list &&
    left.quote === right.quote &&
    left.codeBlock === right.codeBlock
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
