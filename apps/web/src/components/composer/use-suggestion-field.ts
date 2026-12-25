import { type RefObject, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { isSubmitKey } from "@/lib/composer";
import { isSettled, type MentionPick, type MentionRange, type Trigger, triggerAt } from "@/lib/mentions";
import type { CaretText, FieldKey } from "@/lib/rich-text/view";
import { insertOf, type Suggestion, steppedKey, suggestionKey } from "@/lib/suggestions";
import type { Conversation, Space } from "@/types";
import { useSuggestions } from "./use-suggestions";

// The suggestion list above or below a field, as long as something at the caret opens it.
export interface OpenSuggestions {
  kind: Trigger["kind"];
  // What was typed after the trigger: the list sets it in bold where it occurs.
  query: string;
  // The Space the list's members belong to, for their presence.
  spaceId: string;
  items: Suggestion[];
  activeKey: string | null;
  setActiveKey: (key: string) => void;
  pick: (suggestion: Suggestion) => void;
  dismiss: () => void;
}

// Puts something in place of a part of the text; returns where the caret goes afterwards in the text area, or null if
// nothing changed there (the rich-text field puts it in and places the caret itself).
export type FieldInsert = (
  range: Pick<Trigger, "start" | "end">,
  inserted: string,
  pick: MentionPick | null,
) => number | null;

interface SuggestionFieldOptions {
  space: Space;
  conversation: Conversation;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  text: string;
  // The names in the text that stand for someone already: a name chosen opens no list (nor do `@channel` and `@here`
  // written out, which need no range).
  ranges: readonly MentionRange[];
  // Whether a `/` at the start opens the commands: not when editing, an edit is never a command.
  commands: boolean;
  // In the rich-text field: the line up to the caret as the editor reports it, null where no list opens. A range of
  // `insert` is then in its coordinates. Undefined: the text area, whose caret the field follows itself.
  caretText?: CaretText | null | undefined;
  insert: FieldInsert;
}

export interface ListProps {
  "aria-autocomplete": "list";
  "aria-controls": string | undefined;
  "aria-activedescendant": string | undefined;
  onFocus: () => void;
  onBlur: () => void;
}

interface SuggestionField {
  suggestions: OpenSuggestions | null;
  // What the field passes on to its text area.
  fieldProps: ListProps & { onSelect: (event: { currentTarget: HTMLTextAreaElement }) => void };
  // The same for the rich-text field, which reports its caret itself.
  listProps: ListProps;
  // The list reports the IDs of its elements: the field refers to them.
  onIds: (list: string | null, active: string | null) => void;
  // The text has changed; the caret is here now.
  changed: (caret: number | null) => void;
  // Puts something in place of a part of the text and moves the caret behind it.
  place: (range: Pick<Trigger, "start" | "end">, inserted: string, pick: MentionPick | null) => void;
  // Handles a key for the open list and reports whether it was the list's. The caller has asked `isComposing`.
  listKey: (event: FieldKey) => boolean;
}

function caretOf(input: HTMLTextAreaElement): number | null {
  return input.selectionStart === input.selectionEnd ? input.selectionStart : null;
}

// The suggestion lists of a text field (`@`, `#`, `:`, and `/` where commands go, with what a command offers behind
// it): what is typed at the caret opens them, arrow keys move through them, Enter and Tab insert, Escape closes them
// until the text changes.
export function useSuggestionField(options: SuggestionFieldOptions): SuggestionField {
  const { space, conversation, inputRef, text, ranges, commands, caretText, insert } = options;
  // Where the caret is; null while something is selected or the field does not have focus.
  const [caret, setCaret] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);
  // The text at which the person closed the list with Escape: it stays closed until the text changes.
  const [dismissedText, setDismissedText] = useState<string | null>(null);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [listIds, setListIds] = useState<{ list: string | null; active: string | null }>({ list: null, active: null });
  // After inserting, the caret sits behind what was inserted; it can be set only once the new text is in the field.
  const pendingCaret = useRef<number | null>(null);

  const trigger = useMemo(() => {
    if (!focused || text === dismissedText) {
      return null;
    }
    // In the rich-text field a name that was picked is one unit: the caret is never inside it. `@channel` and `@here`
    // written out are text there too, and open nothing either.
    if (caretText !== undefined) {
      const typed =
        caretText === null ? null : triggerAt(caretText.text, caretText.caret, commands && caretText.commands);
      return typed !== null && caretText !== null && isSettled(caretText.text, [], typed) ? null : typed;
    }
    const typed = caret !== null ? triggerAt(text, caret, commands) : null;
    return typed !== null && isSettled(text, ranges, typed) ? null : typed;
  }, [focused, caret, caretText, text, dismissedText, ranges, commands]);
  const items = useSuggestions(space, conversation, trigger);
  const keys = items.map(suggestionKey);
  const active = activeKey !== null && keys.includes(activeKey) ? activeKey : (keys[0] ?? null);
  const open = trigger !== null && items.length > 0;

  useLayoutEffect(() => {
    const input = inputRef.current;
    if (input !== null && pendingCaret.current !== null) {
      input.setSelectionRange(pendingCaret.current, pendingCaret.current);
      pendingCaret.current = null;
    }
  });

  const onIds = useCallback(
    (list: string | null, activeId: string | null) =>
      setListIds((ids) => (ids.list === list && ids.active === activeId ? ids : { list, active: activeId })),
    [],
  );

  const place = (range: Pick<Trigger, "start" | "end">, inserted: string, pick: MentionPick | null) => {
    const next = insert(range, inserted, pick);
    if (next === null) {
      return;
    }
    pendingCaret.current = next;
    setCaret(next);
    inputRef.current?.focus();
  };

  const pick = (suggestion: Suggestion) => {
    if (trigger !== null) {
      const chosen = insertOf(suggestion);
      place(trigger, chosen.text, chosen.pick);
    }
  };

  const listProps: ListProps = {
    "aria-autocomplete": "list",
    "aria-controls": open ? (listIds.list ?? undefined) : undefined,
    "aria-activedescendant": open ? (listIds.active ?? undefined) : undefined,
    onFocus: () => setFocused(true),
    onBlur: () => setFocused(false),
  };

  return {
    suggestions:
      open && trigger !== null
        ? {
            kind: trigger.kind,
            query: trigger.query,
            spaceId: space.id,
            items,
            activeKey: active,
            setActiveKey,
            pick,
            dismiss: () => setDismissedText(text),
          }
        : null,
    fieldProps: { ...listProps, onSelect: (event) => setCaret(caretOf(event.currentTarget)) },
    listProps,
    onIds,
    changed: setCaret,
    place,
    listKey: (event) => {
      if (!open) {
        return false;
      }
      const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : null;
      if (step !== null) {
        event.preventDefault();
        setActiveKey(steppedKey(keys, active, step));
        return true;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setDismissedText(text);
        return true;
      }
      // Enter picks from the list even where it does not send: the list is open, the person is choosing.
      const enter = isSubmitKey(event.nativeEvent);
      if ((event.key === "Tab" && !event.shiftKey) || enter) {
        const chosen = items.find((entry) => suggestionKey(entry) === active);
        // A command that is already complete runs with Enter instead of being inserted once more, and so does one with
        // its argument. A command that offers arguments is not complete by its name: the list goes on with them.
        const complete =
          chosen?.kind === "command" && !chosen.choices ? chosen.name : chosen?.kind === "choice" ? chosen.value : null;
        const typed = complete !== null && trigger?.query.toLowerCase() === complete.toLowerCase();
        if (chosen !== undefined && !(enter && typed)) {
          event.preventDefault();
          pick(chosen);
          return true;
        }
      }
      return false;
    },
  };
}
