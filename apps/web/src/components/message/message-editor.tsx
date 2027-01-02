import { type MouseEvent, useEffect, useEffectEvent, useId, useRef } from "react";
import { CharacterCounter } from "@/components/composer/character-counter";
import { FormatToolbar } from "@/components/composer/format-toolbar";
import { ModeToggle } from "@/components/composer/mode-toggle";
import { RichTextField } from "@/components/composer/rich-text-field";
import { SuggestionPopover } from "@/components/composer/suggestion-popover";
import { useAutosize } from "@/components/composer/use-autosize";
import { useComposerMode } from "@/components/composer/use-composer-mode";
import { useEnterSends } from "@/components/composer/use-enter-sends";
import { useRichField } from "@/components/composer/use-rich-field";
import { useSuggestionField } from "@/components/composer/use-suggestion-field";
import { EditableAttachments } from "@/components/files/editable-attachments";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { PopoverAnchor } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { bodyProblem, isComposing, isSubmitKey, remainingNearLimit } from "@/lib/composer";
import type { EmojiPicture } from "@/lib/custom-emoji";
import { insertAt, type MentionPick, type MentionRange, type Trigger } from "@/lib/mentions";
import { canMentionChannel } from "@/lib/permissions";
import type { FieldKey } from "@/lib/rich-text/view";
import { hasFormulas } from "@/lib/spaces";
import { useMessages } from "@/messages";
import type { Conversation, FileAttachment, Space } from "@/types";
import { useStayInView } from "./use-stay-in-view";

interface MessageEditorProps {
  space: Space;
  conversation: Conversation;
  // What is in the field. The draft belongs to the history: if the row scrolls out of the visible range and comes back,
  // the draft is still there.
  text: string;
  // The names in the text that stand for someone.
  ranges: readonly MentionRange[];
  // Whom the field has named so far: a name that comes back in one piece (pasted) means them again.
  known: readonly MentionPick[];
  // The emoji the names in the text stand for.
  emoji: readonly EmojiPicture[];
  // The same text as the server would store it (IDs instead of names): the length is measured on it, and it is what
  // goes out.
  body: string;
  // A message with a file may be without text.
  canBeEmpty: boolean;
  // The files of the message; the field lists them, with the way to remove each one if the person may.
  attachments: readonly FileAttachment[];
  onRemoveFile: ((file: FileAttachment) => void) | null;
  saving: boolean;
  error: unknown;
  // Whether the field should take focus: once, when editing begins, not when the row merely scrolls back into view. It
  // is asked again whenever `focusTurn` changes.
  takeFocus: () => boolean;
  focusTurn: number;
  // The text changed; the caret is here now. The rich-text field reports where its names are instead.
  onChange: (text: string, caret: number | null, ranges?: readonly MentionRange[]) => void;
  // What was picked from a suggestion list goes in place of what was typed.
  onInsert: (range: Pick<Trigger, "start" | "end">, inserted: string, pick: MentionPick | null) => void;
  // Part of the text was copied or cut.
  onCopy: (start: number, end: number) => void;
  onSave: (body: string) => void;
  onCancel: () => void;
}

// Editing in place, in one box with the message's files: Enter saves (on a touch screen without a keyboard, the button
// does), Escape cancels. `@`, `#` and `:` open the composer's suggestion lists; an edit is never a command, so `/` opens
// nothing. While saving, the field stays as it is. The field is the composer's: rich text or the text field with
// Markdown, as the account chooses (specification 3.7).
export function MessageEditor({
  space,
  conversation,
  text,
  ranges,
  known,
  emoji,
  body,
  canBeEmpty,
  attachments,
  onRemoveFile,
  saving,
  error,
  takeFocus,
  focusTurn,
  onChange,
  onInsert,
  onCopy,
  onSave,
  onCancel,
}: MessageEditorProps) {
  const enterSaves = useEnterSends();
  const messages = useMessages();
  const texts = messages.message;
  const id = useId();
  const labelId = `${id}-label`;
  const hintId = `${id}-hint`;
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const remaining = remainingNearLimit(body);
  const canSave = bodyProblem(body, canBeEmpty) === null && !saving;
  useAutosize(inputRef);
  // With its buttons.
  useStayInView(formRef);
  const mode = useComposerMode();
  const rich = useRichField({
    wanted: mode.mode === "rich",
    text,
    ranges,
    known,
    emoji,
    broadcast: canMentionChannel(space, conversation.kind),
    formulas: hasFormulas(space),
    locked: saving,
    inputRef,
    change: (next, nextRanges) => onChange(next, null, nextRanges),
    key: (event) => onKey(event),
  });
  const controller = rich.controller;
  const field = useSuggestionField({
    space,
    conversation,
    inputRef,
    text,
    ranges,
    commands: false,
    caretText: controller === null ? undefined : rich.view.caret,
    insert: (range, inserted, pick) => {
      // The change is on its way: the field stays as it is.
      if (saving) {
        return null;
      }
      if (controller !== null) {
        controller.insert(range, inserted, pick);
        return null;
      }
      onInsert(range, inserted, pick);
      return insertAt(text, range, inserted).caret;
    },
  });

  // The caret sits at the end of the text, where writing continues; in the rich-text field as soon as it is there.
  const wantsFocus = useRef(false);
  const focusAtEnd = useEffectEvent(() => {
    if (controller !== null) {
      if (takeFocus()) {
        controller.focus(true);
        formRef.current?.scrollIntoView({ block: "nearest" });
      }
      return;
    }
    wantsFocus.current = takeFocus();
    const input = inputRef.current;
    if (input !== null && wantsFocus.current) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
      formRef.current?.scrollIntoView({ block: "nearest" });
    }
  });
  const askedTurn = useRef<number | null>(null);
  useEffect(() => {
    if (askedTurn.current !== focusTurn) {
      askedTurn.current = focusTurn;
      focusAtEnd();
    }
  }, [focusTurn]);
  // Once the person has moved elsewhere while the editor loaded, it takes nothing over.
  useEffect(() => {
    if (controller === null || !wantsFocus.current) {
      return;
    }
    wantsFocus.current = false;
    const active = document.activeElement;
    if (active === null || active === document.body || active === inputRef.current) {
      controller.focus(true);
    }
  }, [controller]);

  const save = () => {
    if (canSave) {
      onSave(body);
    }
  };

  // During a composition (IME), Escape discards only its selection, not the editing; the list waits too.
  const onKey = (event: FieldKey) => {
    if (isComposing(event.nativeEvent) || field.listKey(event)) {
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      // The change is on its way: cancelling would not take it back.
      if (!saving) {
        onCancel();
      }
    } else if (isSubmitKey(event.nativeEvent, enterSaves)) {
      event.preventDefault();
      save();
    }
  };
  // Safari gives a clicked button no focus but the list behind it, which would look as if the person had moved on. The
  // focus stays in the field; if it was elsewhere before, for example in the history to copy something, the button has it.
  const keepFocus = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    if (formRef.current?.contains(document.activeElement) !== true) {
      event.currentTarget.focus();
    }
  };
  const fieldElement = () => (controller !== null ? rich.root.current : inputRef.current);
  const richShown = controller !== null;
  const toggle = <ModeToggle setting={mode} field={rich} size="icon" testId="message-editor-mode" />;

  return (
    <form
      ref={formRef}
      className="flex flex-col gap-2 py-1"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
      data-testid="message-editor"
      data-saving={saving}
    >
      <label id={labelId} htmlFor={id} className="sr-only">
        {texts.editLabel}
      </label>
      {/* Focus in the field rings the whole box; a too-long text marks it (the field has no border). */}
      <div
        className="focus-box flex flex-col gap-2 rounded-surface border border-control bg-surface px-3 py-2 shadow-raised has-aria-invalid:border-danger data-[locked=true]:bg-surface-raised"
        data-locked={saving}
        data-field={richShown ? "rich" : "text"}
      >
        {richShown && <FormatToolbar field={rich} locked={saving} end={toggle} testId="message-editor-toolbar" />}
        <SuggestionPopover
          suggestions={field.suggestions}
          fieldElement={fieldElement}
          onIds={field.onIds}
          side="bottom"
        >
          <PopoverAnchor asChild>
            {richShown ? (
              <RichTextField
                field={rich}
                labelledBy={labelId}
                describedBy={hintId}
                invalid={remaining !== null && remaining < 0}
                placeholder=""
                locked={saving}
                listProps={field.listProps}
                className="max-h-60 min-h-6 text-body pointer-coarse:min-h-touch pointer-coarse:text-entry"
                testId="message-editor-input"
              />
            ) : (
              <Textarea
                ref={inputRef}
                id={id}
                rows={1}
                value={text}
                readOnly={saving}
                aria-describedby={hintId}
                aria-invalid={remaining !== null && remaining < 0 ? true : undefined}
                {...field.fieldProps}
                className="max-h-60 min-h-6 resize-none border-0 bg-transparent p-0 read-only:bg-transparent pointer-coarse:min-h-touch"
                onChange={(event) => {
                  field.changed(event.target.selectionStart);
                  onChange(event.target.value, event.target.selectionStart);
                }}
                onCopy={(event) => onCopy(event.currentTarget.selectionStart, event.currentTarget.selectionEnd)}
                onCut={(event) => onCopy(event.currentTarget.selectionStart, event.currentTarget.selectionEnd)}
                onKeyDown={onKey}
                data-testid="message-editor-input"
                data-field="text"
              />
            )}
          </PopoverAnchor>
        </SuggestionPopover>
        <EditableAttachments attachments={attachments} locked={saving} onRemove={onRemoveFile} />
      </div>
      {remaining !== null && <CharacterCounter remaining={remaining} testId="message-editor-counter" />}
      {error != null && <ErrorNote error={error} testId="message-editor-error" />}
      <div className="flex flex-wrap items-center gap-2">
        <p id={hintId} className="min-w-0 flex-1 text-caption text-muted">
          {enterSaves ? texts.editHint : texts.editHintTouch}
        </p>
        {!richShown && toggle}
        <Button
          variant="outline"
          size="sm"
          disabled={saving}
          onMouseDown={keepFocus}
          onClick={onCancel}
          data-testid="message-editor-cancel"
        >
          {messages.common.cancel}
        </Button>
        <Button type="submit" size="sm" disabled={!canSave} onMouseDown={keepFocus} data-testid="message-editor-save">
          {saving ? messages.common.saving : messages.common.save}
        </Button>
      </div>
    </form>
  );
}
