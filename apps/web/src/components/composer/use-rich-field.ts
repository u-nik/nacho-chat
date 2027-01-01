import {
  type RefCallback,
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { TABLE_COLUMNS_MAX, TABLE_ROWS_MAX } from "@/constants/chat";
import type { EmojiPicture } from "@/lib/custom-emoji";
import type { MentionPick, MentionRange } from "@/lib/mentions";
import type { RichCallbacks, RichController } from "@/lib/rich-text/controller";
import {
  EMPTY_VIEW,
  type EmojiElement,
  type FieldKey,
  type FormulaPlace,
  type FormulaState,
  type RichView,
  sameView,
} from "@/lib/rich-text/view";
import { useMessages } from "@/messages";

type RichTextModule = typeof import("@/lib/rich-text/controller");

let loaded: RichTextModule | null = null;
let loading: Promise<RichTextModule> | null = null;

// The editor's module, loaded once on demand: Lexical is not part of the first bundle. A load that failed is tried again
// the next time.
export function loadRichText(): Promise<RichTextModule> {
  loading ??= import("@/lib/rich-text/controller").then(
    (module) => {
      loaded = module;
      return module;
    },
    (error: unknown) => {
      // Once per attempt, however many fields wait for it; the next field that wants the module tries again.
      reportError(error);
      loading = null;
      throw error;
    },
  );
  return loading;
}

interface RichFieldOptions {
  // Whether the rich-text field is wanted; until its module is there, the text area shows.
  wanted: boolean;
  text: string;
  ranges: readonly MentionRange[];
  // Whom the field has named so far: a name that comes back in one piece (pasted, inserted) means them again.
  known: readonly MentionPick[];
  // The emoji whose names go out as emoji: the field shows their pictures.
  emoji: readonly EmojiPicture[];
  // Whether `@channel` and `@here` go out as IDs.
  broadcast: boolean;
  // Whether the Space has formulas.
  formulas: boolean;
  // What is on its way no longer changes.
  locked: boolean;
  // The text area shown before: whoever writes in it goes on writing in the editor.
  inputRef: RefObject<HTMLTextAreaElement | null>;
  change: (text: string, ranges: MentionRange[]) => void;
  key: (event: FieldKey) => void;
  // Pasting; true: taken (files for the message).
  paste?: (clipboard: DataTransfer) => boolean;
}

export interface RichField {
  // null: the text area shows.
  controller: RichController | null;
  // The editor could not be loaded (offline before the first field needed it): the text area stays until the next
  // attempt, which the next field makes.
  failed: boolean;
  view: RichView;
  // The emoji in the field, each with its element and its pictures. null: it left the Space while an input method writes,
  // and the editor makes it text once that is done.
  emoji: readonly (EmojiElement & { emoji: EmojiPicture | null })[];
  // Whether formulas can be written here.
  hasFormulas: boolean;
  // The formulas in the field, each with its element.
  formulas: readonly FormulaPlace[];
  // Whoever changes formulas (the toolbar) puts here what opens its dialog: Enter on a formula or a click asks for it.
  openFormula: RefObject<((formula: FormulaState) => void) | null>;
  rootRef: RefCallback<HTMLDivElement>;
  root: RefObject<HTMLDivElement | null>;
  // The field that shows after a switch between the two takes focus, the caret at the end: the switch that had it is
  // gone with the toolbar, or stands elsewhere.
  focusAfterSwitch: () => void;
}

// The rich-text field of the composer or of the edit field (specification 3.7): a second view of the same text with
// names. The editor reports every change as the field's text with the names in it; a text from outside (an emptied
// field after sending) replaces what it holds.
export function useRichField(options: RichFieldOptions): RichField {
  const { wanted, text, ranges, known, emoji, broadcast, formulas, locked, inputRef } = options;
  const [module, setModule] = useState<RichTextModule | null>(loaded);
  const [controller, setController] = useState<RichController | null>(null);
  const [failed, setFailed] = useState(false);
  const [view, setView] = useState<RichView>(EMPTY_VIEW);
  const [shown, setShown] = useState<readonly EmojiElement[]>([]);
  const [drawn, setDrawn] = useState<readonly FormulaPlace[]>([]);
  const openFormula = useRef<((formula: FormulaState) => void) | null>(null);
  const texts = useMessages().composer.format;
  const tellTableAsText = useEffectEvent(() => {
    toast.info(texts.tableAsText({ columns: TABLE_COLUMNS_MAX, rows: TABLE_ROWS_MAX }), {
      testId: "toast-table-as-text",
    });
  });
  const latest = useRef(options);
  const root = useRef<HTMLDivElement | null>(null);
  const focusOnAttach = useRef(false);
  const focusShown = useRef(false);

  useLayoutEffect(() => {
    latest.current = options;
  });

  useEffect(() => {
    if (!wanted || module !== null) {
      return;
    }
    let current = true;
    // Without the module the text area stays, and the switch says why.
    loadRichText().then(
      (next) => {
        if (current) {
          setFailed(false);
          setModule(next);
        }
      },
      () => {
        if (current) {
          setFailed(true);
        }
      },
    );
    return () => {
      current = false;
    };
  }, [wanted, module]);

  // Before the browser paints: where the module is there already, the text area does not show for a moment.
  useLayoutEffect(() => {
    if (!wanted || module === null) {
      return;
    }
    const callbacks: RichCallbacks = {
      // At once, as a text area's input: Enter right after the last character sends the text with it.
      change: (field) => flushSync(() => latest.current.change(field.text, field.ranges)),
      view: (next) => setView((current) => (sameView(current, next) ? current : next)),
      emoji: setShown,
      formulas: setDrawn,
      openFormula: (formula) => openFormula.current?.(formula),
      tableAsText: () => tellTableAsText(),
      key: (event) =>
        latest.current.key({
          key: event.key,
          shiftKey: event.shiftKey,
          nativeEvent: event,
          preventDefault: () => event.preventDefault(),
        }),
      paste: (event) => event.clipboardData !== null && (latest.current.paste?.(event.clipboardData) ?? false),
    };
    const created = module.createRichController(callbacks, formulas);
    const active = document.activeElement;
    // Also from the editor before, where the Space switched formulas on or off.
    focusOnAttach.current = active !== null && (active === inputRef.current || active === root.current);
    created.setEmoji(latest.current.emoji, latest.current.broadcast);
    created.load(latest.current.text, latest.current.ranges);
    setController(created);
    return () => {
      created.dispose();
      setController(null);
      setView(EMPTY_VIEW);
      setShown([]);
      setDrawn([]);
    };
  }, [wanted, module, formulas, inputRef]);

  useLayoutEffect(() => {
    controller?.load(text, ranges);
  }, [controller, text, ranges]);

  // After a new text: the one before it is not looked at anew.
  useLayoutEffect(() => {
    const changed = controller?.setEmoji(emoji, broadcast) ?? null;
    if (changed !== null) {
      latest.current.change(changed.text, changed.ranges);
    }
  }, [controller, emoji, broadcast]);

  useLayoutEffect(() => {
    controller?.setKnown(known);
  }, [controller, known]);

  useLayoutEffect(() => {
    controller?.setEditable(!locked);
  }, [controller, locked]);

  useEffect(() => {
    if (!focusShown.current) {
      return;
    }
    if (wanted) {
      if (controller !== null) {
        focusShown.current = false;
        controller.focus(true);
      }
      return;
    }
    const input = inputRef.current;
    if (input !== null) {
      focusShown.current = false;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }, [wanted, controller, inputRef]);

  const rootRef = useCallback<RefCallback<HTMLDivElement>>(
    (element) => {
      root.current = element;
      if (controller === null || element === null) {
        return;
      }
      controller.attach(element);
      if (focusOnAttach.current) {
        focusOnAttach.current = false;
        controller.focus(true);
      }
      return () => {
        controller.attach(null);
        root.current = null;
      };
    },
    [controller],
  );

  const focusAfterSwitch = useCallback(() => {
    focusShown.current = true;
  }, []);

  const pictures = shown.map((place) => ({
    ...place,
    emoji: emoji.find((entry) => entry.name === place.name) ?? null,
  }));
  return {
    controller,
    failed,
    view,
    emoji: pictures,
    hasFormulas: formulas,
    formulas: drawn,
    openFormula,
    rootRef,
    root,
    focusAfterSwitch,
  };
}
