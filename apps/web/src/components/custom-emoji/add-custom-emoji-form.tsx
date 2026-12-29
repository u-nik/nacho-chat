import { ImagePlus } from "lucide-react";
import { useId, useRef } from "react";
import { CustomEmojiImage } from "@/components/emoji/custom-emoji-image";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { LIMITS } from "@/constants/limits";
import { formatList } from "@/lib/format";
import { textWith } from "@/lib/texts";
import { useLocale, useMessages } from "@/messages";
import type { Space } from "@/types";
import { useAddCustomEmojiForm } from "./use-add-custom-emoji-form";

// What an animated GIF may have at most, for the texts.
const ANIMATION_LIMITS = {
  kilobytes: LIMITS.customEmojiBytes / 1024,
  side: LIMITS.customEmojiSide,
  frames: LIMITS.customEmojiFrames,
};

// The content of the "Add emoji" dialog; it lives only while the dialog is open. The file input is invisible and takes
// no focus: the button is what gets operated.
export function AddCustomEmojiForm({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.customEmoji.add;
  const locale = useLocale();
  const form = useAddCustomEmojiForm(space);
  const inputRef = useRef<HTMLInputElement>(null);
  const chooseRef = useRef<HTMLButtonElement>(null);
  const pictureId = useId();
  const blocked = form.busy || form.preparing;
  const imageError =
    form.errors.image !== null
      ? { code: form.errors.image, text: texts.imageErrors[form.errors.image] }
      : form.errors.animation.length > 0
        ? {
            code: form.errors.animation.join(" "),
            text: texts.animationExceeds({
              limits: formatList(
                locale,
                form.errors.animation.map((limit) => texts.animationLimits[limit](ANIMATION_LIMITS)),
              ),
            }),
          }
        : null;
  const nameError =
    form.errors.name === null
      ? null
      : textWith(texts.nameErrors[form.errors.name], { max: LIMITS.customEmojiNameLength });
  return (
    <form onSubmit={form.submit} noValidate className="flex flex-col gap-6" data-testid="add-emoji-form">
      <fieldset disabled={form.busy} className="flex flex-col gap-4">
        <fieldset className="flex flex-col gap-2" aria-describedby={`${pictureId}-hint`}>
          <legend className="pb-1 text-label">{texts.picture}</legend>
          <div className="flex flex-wrap items-center gap-4">
            <span className="flex size-16 shrink-0 items-center justify-center rounded-control border border-border bg-surface-raised">
              {form.preview !== null && (
                <span role="img" aria-label={texts.previewAlt} className="flex" data-testid="add-emoji-preview">
                  {/* Its tooltip would show a name that is still being typed. */}
                  <CustomEmojiImage
                    emoji={{ ...form.preview, id: "", name: form.name }}
                    size="preview"
                    decorative
                    className="pointer-events-none"
                  />
                </span>
              )}
            </span>
            <input
              ref={inputRef}
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              hidden
              tabIndex={-1}
              aria-hidden="true"
              disabled={blocked}
              onChange={(event) => {
                const file = event.target.files?.[0];
                // The same file can then be chosen once more.
                event.target.value = "";
                if (file !== undefined) {
                  form.choose(file);
                }
              }}
              data-testid="add-emoji-file"
            />
            <Button
              ref={chooseRef}
              variant="secondary"
              size="sm"
              disabled={blocked}
              onClick={() => inputRef.current?.click()}
              data-testid="add-emoji-choose"
            >
              <ImagePlus aria-hidden="true" />
              {form.preparing ? texts.preparing : form.preview === null ? texts.choose : texts.change}
            </Button>
          </div>
          <p id={`${pictureId}-hint`} className="text-caption text-muted">
            {texts.pictureHint(ANIMATION_LIMITS)}
          </p>
          {imageError !== null && (
            <p
              role="alert"
              className="text-caption text-danger"
              data-testid="add-emoji-image-error"
              data-code={imageError.code}
            >
              {imageError.text}
            </p>
          )}
          {form.offersStill && (
            <Button
              variant="secondary"
              size="sm"
              disabled={blocked}
              className="self-start"
              onClick={() => {
                form.takeStill();
                // This button goes with the message above it.
                chooseRef.current?.focus();
              }}
              data-testid="add-emoji-still"
            >
              {texts.useStill}
            </Button>
          )}
          {form.tookStill && (
            <p role="status" className="text-caption text-muted" data-testid="add-emoji-still-note">
              {texts.stillNote}
            </p>
          )}
        </fieldset>
        <FormField
          label={texts.name}
          hint={texts.nameHint({ max: LIMITS.customEmojiNameLength })}
          error={nameError}
          errorCode={form.errors.name}
          testId="add-emoji-name"
        >
          {(control) => (
            <Input
              {...control}
              value={form.name}
              onChange={(event) => form.setName(event.target.value)}
              placeholder={texts.namePlaceholder}
              maxLength={LIMITS.customEmojiNameLength * 2}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              data-testid="add-emoji-name"
            />
          )}
        </FormField>
      </fieldset>
      {form.error !== null && (
        <ErrorNote
          error={form.error}
          testId="add-emoji-error"
          overrides={{ limit_reached: texts.limitReached({ max: LIMITS.customEmojiPerSpace }) }}
        />
      )}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary" disabled={form.busy}>
            {messages.common.cancel}
          </Button>
        </DialogClose>
        <SubmitButton
          busy={form.busy}
          label={texts.submit}
          busyLabel={texts.submitting}
          data-testid="add-emoji-submit"
        />
      </DialogFooter>
    </form>
  );
}
