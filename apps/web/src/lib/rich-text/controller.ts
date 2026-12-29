import {
  $createRangeSelection,
  $getRoot,
  $getSelection,
  $isParagraphNode,
  $isRangeSelection,
  $setSelection,
  BEFORE_INPUT_COMMAND,
  CLEAR_HISTORY_COMMAND,
  COMMAND_PRIORITY_CRITICAL,
  COMMAND_PRIORITY_HIGH,
  CONTROLLED_TEXT_INSERTION_COMMAND,
  HISTORIC_TAG,
  INSERT_PARAGRAPH_COMMAND,
  KEY_DOWN_COMMAND,
  KEY_ENTER_COMMAND,
  type LexicalEditor,
  PASTE_COMMAND,
  type RangeSelection,
  SKIP_DOM_SELECTION_TAG,
} from "lexical";
import type { EmojiNamed } from "../custom-emoji.ts";
import type { MentionPick, MentionRange, Trigger } from "../mentions.ts";
import {
  $caretText,
  $formatState,
  $insertAtCaret,
  $insertMention,
  $insertText,
  $insertWithNames,
  $setLink,
  $settleEmoji,
  createComposerEditor,
  EMOJI_ONLY,
  fieldOf,
  LOAD_TAG,
  loadField,
  setKnownNames,
  setSending,
  toggleBlock,
  toggleFormat,
} from "./editor.ts";
import type { Source } from "./read.ts";
import type { BlockKind, EmojiElement, Format, FormatState, RichView } from "./view.ts";
import type { Field } from "./write.ts";

// The rich-text field as the composer and the edit field drive it, without React. The components load this module on
// demand (import()): Lexical is not part of the first bundle. What they need of it beforehand is in view.ts.

export interface RichCallbacks {
  // The text changed in the editor (typing, pasting, a format, undo): the field's text and the names in it.
  change: (field: Field) => void;
  view: (view: RichView) => void;
  // The emoji the field shows changed, or their elements: whoever drives the field draws their pictures.
  emoji: (emoji: readonly EmojiElement[]) => void;
  // A key before the editor acts on it. Whatever prevents its default takes it from the editor.
  key: (event: KeyboardEvent) => void;
  // Pasting; true: taken (files for the message).
  paste: (event: ClipboardEvent) => boolean;
}

export interface RichController {
  // The element the editor writes into; null: none any longer.
  attach: (root: HTMLElement | null) => void;
  // Whom the field has named so far (`FieldMentions.known`): a name that comes back in one piece means them again.
  setKnown: (picks: readonly MentionPick[]) => void;
  // The emoji whose names go out as emoji, and whether `@channel` and `@here` go out as IDs: the names show as pictures
  // exactly where sending turns them into emoji. Returns the field's text where that changed it: a name that lost its
  // picture may need an escape to stay text. Called while a change is reported (it made the text a command, say) or an
  // input method writes, it takes effect right after that, and reports such a text as a change.
  setEmoji: (emoji: readonly EmojiNamed[], broadcast: boolean) => Field | null;
  // What the field shows, line by line, without Markdown: the text of a command whose arguments are no Markdown, as the
  // text field sends it as typed.
  typedText: () => string;
  // Shows this text unless the field holds it already; whatever was before cannot be undone then.
  load: (text: string, ranges: readonly MentionRange[]) => void;
  setEditable: (editable: boolean) => void;
  // At once, so that whoever asks sees where focus is. `end`: the caret goes to the end of the text, otherwise it stays
  // where it was.
  focus: (end?: boolean) => void;
  // What a suggestion list put in place of what was typed at the caret (coordinates of `RichView.caret`); false: the
  // text at the caret is no longer what was typed.
  insert: (range: Pick<Trigger, "start" | "end">, inserted: string, pick: MentionPick | null) => boolean;
  // An emoji from the picker at the caret; `spaced`: whether it needs a space before it, given the line up to the caret.
  insertText: (text: string, spaced: (before: string) => boolean) => void;
  // A name chosen elsewhere (on a profile card) at the caret, or at the end of a field nobody has been in yet.
  insertMention: (pick: MentionPick) => void;
  // Each returns the formats at the caret afterwards.
  toggleFormat: (format: Format) => FormatState;
  toggleBlock: (kind: BlockKind) => FormatState;
  // Keeps the selection while focus is elsewhere (in the dialog for a link's address).
  keepSelection: () => void;
  // The kept selection becomes a link to `url`, or the link there is removed (`url` null).
  link: (url: string | null) => FormatState;
  dispose: () => void;
}

// Marks the update that shows the emoji anew: whoever asked for it learns of the text from `setEmoji`.
const EMOJI_TAG = "nacho-emoji";

function sameField(left: Field, text: string, ranges: readonly MentionRange[]): boolean {
  return (
    left.text === text &&
    left.ranges.length === ranges.length &&
    left.ranges.every((range, index) => {
      const other = ranges[index];
      return (
        other !== undefined &&
        range.at === other.at &&
        range.kind === other.kind &&
        range.id === other.id &&
        range.name === other.name
      );
    })
  );
}

function $isEmpty(): boolean {
  const root = $getRoot();
  const first = root.getFirstChild();
  return root.getChildrenSize() === 1 && $isParagraphNode(first) && first.getChildrenSize() === 0;
}

function $view(): RichView {
  return { caret: $caretText(), formats: $formatState(), empty: $isEmpty() };
}

// Ctrl or Command with B, I or U: what the editor would make bold, italic or underlined on its own. The bindings of
// the shortcuts list decide (src/constants/hotkeys.ts): their listener prevents the browser's default and formats.
function isBuiltInFormatKey(event: KeyboardEvent): boolean {
  return (event.ctrlKey || event.metaKey) && !event.altKey && /^[biu]$/i.test(event.key);
}

// What the browser formats on its own (a key that is not bound, its menu): underlining and the like are not in the
// subset, and bold and italic come only through the toolbar and the shortcuts list.
const BROWSER_FORMATS = /^format/;

export function createRichController(callbacks: RichCallbacks): RichController {
  const editor: LexicalEditor & { dispose: () => void } = createComposerEditor((error) => reportError(error));
  let source: Source | null = null;
  let last: Field = { text: "", ranges: [] };
  let kept: RangeSelection | null = null;
  let reporting = false;
  let waiting: { emoji: readonly EmojiNamed[]; broadcast: boolean } | null = null;

  const read = <T>(fn: () => T): T => editor.read(fn);
  const discrete = (fn: () => void) => editor.update(fn, { discrete: true });

  // Lexical would put its caret into a new text and take focus with it: from a button that sent the text, on a phone with
  // the on-screen keyboard.
  const withoutFocus = (): string[] => {
    const root = editor.getRootElement();
    return root !== null && !root.contains(document.activeElement) ? [SKIP_DOM_SELECTION_TAG] : [];
  };

  const showEmoji = (emoji: readonly EmojiNamed[], broadcast: boolean): Field | null => {
    source = setSending(editor, { emoji, broadcast }, last, [EMOJI_TAG, ...withoutFocus()]);
    const field = source === null ? last : fieldOf(editor, source);
    if (sameField(last, field.text, field.ranges)) {
      return null;
    }
    last = field;
    return field;
  };

  // An update made while the editor tells of the one before waits for its end: what is read here would be old.
  const showWaiting = () => {
    if (waiting === null || editor.isComposing()) {
      return;
    }
    const { emoji, broadcast } = waiting;
    waiting = null;
    const field = showEmoji(emoji, broadcast);
    if (field !== null) {
      callbacks.change(field);
    }
  };

  const unregister = [
    editor.registerDecoratorListener<{ name: string }>((decorators) =>
      callbacks.emoji(
        Object.entries(decorators).flatMap(([key, { name }]) => {
          const element = editor.getElementByKey(key);
          return element === null ? [] : [{ key, name, element }];
        }),
      ),
    ),
    editor.registerUpdateListener(({ dirtyElements, dirtyLeaves, tags }) => {
      callbacks.view(read($view));
      if (waiting !== null) {
        queueMicrotask(showWaiting);
      }
      if (tags.has(HISTORIC_TAG)) {
        // What undo and redo bring back is as it was then: an emoji may be gone from the Space since.
        editor.update($settleEmoji, { discrete: true, tag: EMOJI_ONLY });
      }
      if (tags.has(LOAD_TAG) || tags.has(EMOJI_TAG) || (dirtyElements.size === 0 && dirtyLeaves.size === 0)) {
        return;
      }
      const field = fieldOf(editor, source);
      if (!sameField(last, field.text, field.ranges)) {
        last = field;
        reporting = true;
        try {
          callbacks.change(field);
        } finally {
          reporting = false;
        }
      }
    }),
    editor.registerCommand(
      KEY_DOWN_COMMAND,
      (event) => {
        callbacks.key(event);
        // A key of an input method's composition belongs to it, also where the editor has not seen it begin.
        return event.defaultPrevented || event.isComposing || event.keyCode === 229 || isBuiltInFormatKey(event);
      },
      COMMAND_PRIORITY_CRITICAL,
    ),
    editor.registerCommand(
      BEFORE_INPUT_COMMAND,
      (event) => {
        if (!BROWSER_FORMATS.test(event.inputType)) {
          return false;
        }
        event.preventDefault();
        return true;
      },
      COMMAND_PRIORITY_CRITICAL,
    ),
    // Shift+Enter, and Enter where it does not send: a new line, in a list a new item, in a quote a new line of it.
    editor.registerCommand(
      KEY_ENTER_COMMAND,
      (event) => {
        if (event?.shiftKey !== true) {
          return false;
        }
        event.preventDefault();
        return editor.dispatchCommand(INSERT_PARAGRAPH_COMMAND, undefined);
      },
      COMMAND_PRIORITY_HIGH,
    ),
    // Text that arrives in one piece (inserted at once, dropped, an input method's word): a known name in it is a mention
    // again, as in the text field.
    editor.registerCommand(
      CONTROLLED_TEXT_INSERTION_COMMAND,
      (payload) =>
        $insertWithNames(
          typeof payload === "string" ? payload : payload.dataTransfer?.getData("text/plain") || payload.data || "",
          $getSelection(),
        ),
      COMMAND_PRIORITY_HIGH,
    ),
    editor.registerCommand(
      PASTE_COMMAND,
      (event) => {
        if (!(event instanceof ClipboardEvent) || !callbacks.paste(event)) {
          return false;
        }
        // Taken (files): the browser does not paste their names as text either.
        event.preventDefault();
        return true;
      },
      COMMAND_PRIORITY_CRITICAL,
    ),
  ];

  const formats = () => read($formatState);

  return {
    attach: (root) => editor.setRootElement(root),
    setKnown: (picks) => setKnownNames(editor, picks),
    setEmoji: (emoji, broadcast) => {
      waiting = null;
      if (!reporting && !editor.isComposing()) {
        return showEmoji(emoji, broadcast);
      }
      waiting = { emoji, broadcast };
      queueMicrotask(showWaiting);
      return null;
    },
    typedText: () =>
      read(() =>
        $getRoot()
          .getChildren()
          .map((block) => block.getTextContent())
          .join("\n"),
      ),
    load: (text, ranges) => {
      if (sameField(last, text, ranges)) {
        return;
      }
      last = { text, ranges: [...ranges] };
      source = loadField(editor, text, ranges, withoutFocus());
      editor.dispatchCommand(CLEAR_HISTORY_COMMAND, undefined);
    },
    setEditable: (editable) => editor.setEditable(editable),
    focus: (end = false) => {
      if (end) {
        discrete(() => $getRoot().selectEnd());
      }
      editor.getRootElement()?.focus({ preventScroll: true });
      editor.focus(undefined, { defaultSelection: "rootEnd" });
    },
    insert: (range, inserted, pick) => {
      let done = false;
      discrete(() => {
        done = $insertAtCaret(range, inserted, pick);
      });
      if (done) {
        editor.focus();
      }
      return done;
    },
    insertText: (text, spaced) => {
      discrete(() => {
        if ($getSelection() === null) {
          $getRoot().selectEnd();
        }
        $insertText(text, spaced);
      });
      editor.focus();
    },
    insertMention: (pick) => {
      discrete(() => {
        if ($getSelection() === null) {
          $getRoot().selectEnd();
        }
        $insertMention(pick);
      });
      editor.focus();
    },
    toggleFormat: (format) => {
      discrete(() => toggleFormat(editor, format));
      return formats();
    },
    toggleBlock: (kind) => {
      const state = formats();
      discrete(() => toggleBlock(editor, kind, state));
      return formats();
    },
    keepSelection: () => {
      kept = read(() => {
        const selection = $getSelection();
        return $isRangeSelection(selection) ? selection.clone() : null;
      });
    },
    link: (url) => {
      discrete(() => {
        const selection = kept ?? $getSelection();
        if ($isRangeSelection(selection)) {
          const restored = $createRangeSelection();
          restored.anchor.set(selection.anchor.key, selection.anchor.offset, selection.anchor.type);
          restored.focus.set(selection.focus.key, selection.focus.offset, selection.focus.type);
          $setSelection(restored);
        }
        $setLink(url);
      });
      kept = null;
      return formats();
    },
    dispose: () => {
      waiting = null;
      for (const stop of unregister) {
        stop();
      }
      editor.setRootElement(null);
      editor.dispose();
    },
  };
}
