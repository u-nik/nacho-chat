import { useEffect, useEffectEvent, useId, useRef } from "react";
import { CharacterCounter } from "@/components/composer/character-counter";
import { useAutosize } from "@/components/composer/use-autosize";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { bodyProblem, isComposing, isSubmitKey, remainingNearLimit } from "@/lib/composer";
import { useMessages } from "@/messages";

interface MessageEditorProps {
  // Was im Feld steht. Der Entwurf gehört dem Verlauf: Rollt die Zeile aus dem sichtbaren Ausschnitt und kommt wieder, steht er noch da.
  text: string;
  // Derselbe Text, wie der Server ihn speichern würde (Kennungen statt Namen): Daran misst sich die Länge, und er geht hinaus.
  body: string;
  // Eine Nachricht mit Datei darf ohne Text sein.
  canBeEmpty: boolean;
  saving: boolean;
  error: unknown;
  // Ob das Feld den Fokus nehmen soll: einmal, wenn die Bearbeitung beginnt, nicht wenn die Zeile nur wieder ins Bild rollt.
  takeFocus: () => boolean;
  onChange: (text: string) => void;
  onSave: (body: string) => void;
  onCancel: () => void;
}

// Bearbeiten an Ort und Stelle: Enter speichert, Escape bricht ab. Solange gespeichert wird, bleibt das Feld stehen, wie es ist.
export function MessageEditor({
  text,
  body,
  canBeEmpty,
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

  // Die Schreibmarke steht am Ende des Textes, wo weitergeschrieben wird.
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
          // Escape verwirft während einer Komposition (IME) nur deren Auswahl, nicht die Bearbeitung.
          if (isComposing(event.nativeEvent)) {
            return;
          }
          if (event.key === "Escape") {
            event.preventDefault();
            // Die Änderung ist unterwegs: Abbrechen nähme sie nicht zurück.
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
