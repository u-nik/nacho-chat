import { useEffect, useEffectEvent, useId, useRef } from "react";
import { CharacterCounter } from "@/components/composer/character-counter";
import { SuggestionPopover } from "@/components/composer/suggestion-popover";
import { useAutosize } from "@/components/composer/use-autosize";
import { useEnterSends } from "@/components/composer/use-enter-sends";
import { useSuggestionField } from "@/components/composer/use-suggestion-field";
import { EditableAttachments } from "@/components/files/editable-attachments";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { PopoverAnchor } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { bodyProblem, isComposing, isSubmitKey, remainingNearLimit } from "@/lib/composer";
import { insertAt, type MentionPick, type MentionRange, type Trigger } from "@/lib/mentions";
import { useMessages } from "@/messages";
import type { Conversation, FileAttachment, Space } from "@/types";

interface MessageEditorProps {
  space: Space;
  conversation: Conversation;
  // What is in the field. The draft belongs to the history: if the row scrolls out of the visible range and comes back,
  // the draft is still there.
  text: string;
  // The names in the text that stand for someone.
  ranges: readonly MentionRange[];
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
  // Whether the field should take focus: once, when editing begins, not when the row merely scrolls back into view.
  takeFocus: () => boolean;
  // The text changed; the caret is here now.
  onChange: (text: string, caret: number | null) => void;
  // What was picked from a suggestion list goes in place of what was typed.
  onInsert: (range: Pick<Trigger, "start" | "end">, inserted: string, pick: MentionPick | null) => void;
  // Part of the text was copied or cut.
  onCopy: (start: number, end: number) => void;
  onSave: (body: string) => void;
  onCancel: () => void;
}

// Editing in place, in one box with the message's files: Enter saves (on a touch screen without a keyboard, the button
// does), Escape cancels. `@`, `#` and `:` open the composer's suggestion lists; an edit is never a command, so `/` opens
// nothing. While saving, the field stays as it is.
export function MessageEditor({
  space,
  conversation,
  text,
  ranges,
  body,
  canBeEmpty,
  attachments,
  onRemoveFile,
  saving,
  error,
  takeFocus,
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
  const hintId = `${id}-hint`;
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const remaining = remainingNearLimit(body);
  const canSave = bodyProblem(body, canBeEmpty) === null && !saving;
  useAutosize(inputRef);
  const field = useSuggestionField({
    space,
    conversation,
    inputRef,
    text,
    ranges,
    commands: false,
    insert: (range, inserted, pick) => {
      // The change is on its way: the field stays as it is.
      if (saving) {
        return null;
      }
      onInsert(range, inserted, pick);
      return insertAt(text, range, inserted).caret;
    },
  });

  // The caret sits at the end of the text, where writing continues.
  const focusAtStart = useEffectEvent(() => {
    const input = inputRef.current;
    if (input !== null && takeFocus()) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  });
  useEffect(() => {
    focusAtStart();
  }, []);

  const save = () => {
    if (canSave) {
      onSave(body);
    }
  };

  return (
    <form
      className="flex flex-col gap-2 py-1"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
      data-testid="message-editor"
      data-saving={saving}
    >
      <label htmlFor={id} className="sr-only">
        {texts.editLabel}
      </label>
      {/* Focus in the field rings the whole box; a too-long text marks it (the field has no border). */}
      <div className="focus-box flex flex-col gap-2 rounded-surface border border-control bg-surface px-3 py-2 shadow-raised has-aria-invalid:border-danger has-[textarea:read-only]:bg-surface-raised">
        <SuggestionPopover suggestions={field.suggestions} inputRef={inputRef} onIds={field.onIds} side="bottom">
          <PopoverAnchor asChild>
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
              onKeyDown={(event) => {
                // During a composition (IME), Escape discards only its selection, not the editing; the list waits too.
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
              }}
              data-testid="message-editor-input"
            />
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
        <Button variant="outline" size="sm" disabled={saving} onClick={onCancel} data-testid="message-editor-cancel">
          {messages.common.cancel}
        </Button>
        <Button type="submit" size="sm" disabled={!canSave} data-testid="message-editor-save">
          {saving ? messages.common.saving : messages.common.save}
        </Button>
      </div>
    </form>
  );
}
