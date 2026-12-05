import { useEffect, useId, useRef, useState } from "react";
import { useAutosize } from "@/components/composer/use-autosize";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { bodyProblem, isSubmitKey, normalizeBody, remainingNearLimit } from "@/lib/composer";
import { useMessages } from "@/messages";
import type { Message } from "@/types";

interface MessageEditorProps {
  message: Message;
  saving: boolean;
  error: unknown;
  onSave: (body: string) => void;
  onCancel: () => void;
}

// Bearbeiten an Ort und Stelle: Enter speichert, Escape bricht ab. Der Entwurf gehört dieser Nachricht und endet mit dem Schließen.
export function MessageEditor({ message, saving, error, onSave, onCancel }: MessageEditorProps) {
  const messages = useMessages();
  const texts = messages.message;
  const id = useId();
  const hintId = `${id}-hint`;
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(message.body);
  const remaining = remainingNearLimit(text);
  const canSave = bodyProblem(text) === null && !saving;
  useAutosize(inputRef);

  // Die Schreibmarke steht am Ende des Textes, wo weitergeschrieben wird.
  useEffect(() => {
    const input = inputRef.current;
    if (input !== null) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }, []);

  const save = () => {
    if (canSave) {
      onSave(normalizeBody(text));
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
    >
      <label htmlFor={id} className="sr-only">
        {texts.editLabel}
      </label>
      <textarea
        ref={inputRef}
        id={id}
        rows={1}
        value={text}
        readOnly={saving}
        aria-describedby={hintId}
        aria-invalid={remaining !== null && remaining < 0 ? true : undefined}
        className="max-h-60 min-h-10 w-full resize-none rounded-control border border-control bg-surface px-3 py-2 text-body text-foreground read-only:bg-surface-raised aria-invalid:border-danger"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
          } else if (isSubmitKey(event.nativeEvent)) {
            event.preventDefault();
            save();
          }
        }}
        data-testid="message-editor-input"
      />
      {remaining !== null && (
        <p role="status" className={remaining < 0 ? "text-caption text-danger" : "text-caption text-muted"}>
          {remaining < 0 ? messages.composer.tooLong(-remaining) : messages.composer.remaining(remaining)}
        </p>
      )}
      {error != null && <ErrorNote error={error} testId="message-editor-error" />}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={!canSave} data-testid="message-editor-save">
          {saving ? messages.common.saving : messages.common.save}
        </Button>
        <Button variant="ghost" size="sm" onClick={onCancel} data-testid="message-editor-cancel">
          {messages.common.cancel}
        </Button>
        <p id={hintId} className="text-caption text-muted">
          {texts.editHint}
        </p>
      </div>
    </form>
  );
}
