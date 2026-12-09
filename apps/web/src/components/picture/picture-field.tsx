import { ImageMinus, ImagePlus } from "lucide-react";
import { type ReactNode, useId, useRef } from "react";
import { ErrorNote } from "@/components/layout/error-note";
import { useFocusFallback } from "@/components/layout/use-focus-fallback";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";
import type { PictureControl } from "./use-picture-control";

interface PictureFieldProps {
  label: string;
  hint: string;
  // The picture as it appears elsewhere, in the large variant.
  preview: ReactNode;
  hasPicture: boolean;
  control: PictureControl;
  // Another action next to the field is saving: until then, the field waits.
  disabled?: boolean;
  // ID for browser tests; input, buttons and error append `-input`, `-choose`, `-remove` and `-error`.
  testId: string;
}

// Choose, change or remove a picture. Every action takes effect immediately, without "Save"; a confirmation prompt
// comes before removing. The file input is invisible and takes no focus: the buttons are what gets operated.
export function PictureField({
  label,
  hint,
  preview,
  hasPicture,
  control,
  disabled = false,
  testId,
}: PictureFieldProps) {
  const messages = useMessages();
  const texts = messages.picture;
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const chooseRef = useRef<HTMLButtonElement>(null);
  // With the picture, "Remove picture" disappears, which the dialog returned focus to: focus then goes to "Choose
  // picture".
  const keepFocus = useFocusFallback(hasPicture, control.busy, chooseRef);
  const blocked = control.busy || disabled;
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
          disabled={blocked}
          onChange={(event) => {
            const file = event.target.files?.[0];
            // The same file can then be chosen once more.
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
            disabled={blocked}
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
              disabled={blocked}
              onClick={() =>
                void control.remove().then((confirmed) => {
                  if (confirmed) {
                    keepFocus();
                  }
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
