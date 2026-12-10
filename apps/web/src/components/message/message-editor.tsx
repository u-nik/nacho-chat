import { useEffect, useEffectEvent, useId, useRef } from "react";
import { CharacterCounter } from "@/components/composer/character-counter";
import { useAutosize } from "@/components/composer/use-autosize";
import { EditableAttachments } from "@/components/files/editable-attachments";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { bodyProblem, isComposing, isSubmitKey, remainingNearLimit } from "@/lib/composer";
import { useMessages } from "@/messages";
import type { FileAttachment } from "@/types";

interface MessageEditorProps {
  // What is in the field. The draft belongs to the history: if the row scrolls out of the visible range and comes back,
  // the draft is still there.
  text: string;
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
  onChange: (text: string) => void;
  onSave: (body: string) => void;
  onCancel: () => void;
}

// Editing in place: Enter saves, Escape cancels. While saving, the field stays as it is.
export function MessageEditor({
  text,
  body,
  canBeEmpty,
  attachments,
  onRemoveFile,
  saving,
  error,
  takeFocus,
  onChange,
  onSave,
  onCancel,
}: MessageEditorProps) {
  const messages = useMessages();
  const texts = messages.message;
  const id = useId();
  const hintId = `${id}-hint`;
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const remaining = remainingNearLimit(body);
  const canSave = bodyProblem(body, canBeEmpty) === null && !saving;
  useAutosize(inputRef);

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
      <Textarea
        ref={inputRef}
        id={id}
        rows={1}
        value={text}
        readOnly={saving}
        aria-describedby={hintId}
        aria-invalid={remaining !== null && remaining < 0 ? true : undefined}
        className="max-h-60 min-h-10 resize-none"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          // During a composition (IME), Escape discards only its selection, not the editing.
          if (isComposing(event.nativeEvent)) {
            return;
          }
          if (event.key === "Escape") {
            event.preventDefault();
            // The change is on its way: cancelling would not take it back.
            if (!saving) {
              onCancel();
            }
          } else if (isSubmitKey(event.nativeEvent)) {
            event.preventDefault();
            save();
          }
        }}
        data-testid="message-editor-input"
      />
      {remaining !== null && <CharacterCounter remaining={remaining} testId="message-editor-counter" />}
      <EditableAttachments attachments={attachments} locked={saving} onRemove={onRemoveFile} />
      {error != null && <ErrorNote error={error} testId="message-editor-error" />}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={!canSave} data-testid="message-editor-save">
          {saving ? messages.common.saving : messages.common.save}
        </Button>
        <Button variant="ghost" size="sm" disabled={saving} onClick={onCancel} data-testid="message-editor-cancel">
          {messages.common.cancel}
        </Button>
        <p id={hintId} className="text-caption text-muted">
          {texts.editHint}
        </p>
      </div>
    </form>
  );
}
