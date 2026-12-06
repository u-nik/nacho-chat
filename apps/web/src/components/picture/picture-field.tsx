import { ImageMinus, ImagePlus } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef } from "react";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";
import type { PictureControl } from "./use-picture-control";

interface PictureFieldProps {
  label: string;
  hint: string;
  // Das Bild, wie es an anderen Stellen erscheint, in der großen Variante.
  preview: ReactNode;
  hasPicture: boolean;
  control: PictureControl;
  // Kennung für Browser-Tests; Auswahl, Schaltflächen und Fehler hängen `-input`, `-choose`, `-remove` und `-error` an.
  testId: string;
}

// Ein Bild wählen, ändern oder entfernen. Jede Aktion gilt sofort, ohne „Speichern“; vor dem Entfernen steht eine Rückfrage. Das Feld für die Datei ist unsichtbar und nimmt keinen Fokus: Bedient werden die Schaltflächen.
export function PictureField({ label, hint, preview, hasPicture, control, testId }: PictureFieldProps) {
  const messages = useMessages();
  const texts = messages.picture;
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const chooseRef = useRef<HTMLButtonElement>(null);
  // Die Person hat das Entfernen bestätigt; mit dem Bild verschwindet die Schaltfläche dazu.
  const removing = useRef(false);
  useEffect(() => {
    if (!removing.current || control.busy) {
      return;
    }
    removing.current = false;
    // Der Fokus, der an „Entfernen“ zurückging, wäre sonst am Anfang des Dokuments.
    if (!hasPicture && (document.activeElement === null || document.activeElement === document.body)) {
      chooseRef.current?.focus();
    }
  }, [hasPicture, control.busy]);
  return (
    <fieldset
      aria-describedby={`${id}-hint`}
      aria-busy={control.busy}
      className="flex flex-col gap-2"
      data-testid={testId}
      data-picture={hasPicture ? "" : undefined}
    >
      <legend className="pb-1 text-label">{label}</legend>
      <div className="flex flex-wrap items-center gap-4">
        {preview}
        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          hidden
          tabIndex={-1}
          aria-hidden="true"
          disabled={control.busy}
          onChange={(event) => {
            const file = event.target.files?.[0];
            // Dieselbe Datei lässt sich danach noch einmal wählen.
            event.target.value = "";
            if (file !== undefined) {
              control.choose(file);
            }
          }}
          data-testid={`${testId}-input`}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            ref={chooseRef}
            variant="secondary"
            size="sm"
            disabled={control.busy}
            onClick={() => inputRef.current?.click()}
            data-testid={`${testId}-choose`}
          >
            <ImagePlus aria-hidden="true" />
            {control.busy ? messages.common.saving : hasPicture ? texts.change : texts.choose}
          </Button>
          {hasPicture && (
            <Button
              variant="dangerGhost"
              size="sm"
              disabled={control.busy}
              onClick={() =>
                void control.remove().then((confirmed) => {
                  removing.current = confirmed;
                })
              }
              data-testid={`${testId}-remove`}
            >
              <ImageMinus aria-hidden="true" />
              {texts.remove}
            </Button>
          )}
        </div>
      </div>
      <p id={`${id}-hint`} className="text-caption text-muted">
        {hint}
      </p>
      {control.problem !== null && (
        <p
          role="alert"
          className="text-caption text-danger"
          data-testid={`${testId}-error`}
          data-code={control.problem}
        >
          {texts.unreadable}
        </p>
      )}
      {control.error !== null && (
        <ErrorNote error={control.error} testId={`${testId}-error`} overrides={{ invalid_request: texts.refused }} />
      )}
    </fieldset>
  );
}
