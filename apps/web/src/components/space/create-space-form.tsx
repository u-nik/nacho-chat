import { useRouter } from "@tanstack/react-router";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  ICON_INPUT_MAX_LENGTH,
  LIMITS,
  NAME_INPUT_MAX_LENGTH,
  SLUG_MAX_LENGTH,
  SLUG_MIN_LENGTH,
} from "@/constants/limits";
import { SPACE_ICON_SUGGESTIONS } from "@/constants/space";
import { textWith } from "@/lib/texts";
import { useMessages } from "@/messages";
import { SpaceIcon } from "./space-icon";
import { useCreateSpaceForm } from "./use-create-space-form";

// The content of the "Create space" dialog; it lives only while the dialog is open.
export function CreateSpaceForm() {
  const messages = useMessages();
  const router = useRouter();
  const form = useCreateSpaceForm();
  const texts = messages.createSpace;
  // The router builds the URL; the placeholder for the empty slug would otherwise come back encoded.
  const path = decodeURI(
    router.buildLocation({ to: "/s/$slug", params: { slug: form.slug === "" ? "…" : form.slug } }).pathname,
  );
  return (
    <form onSubmit={form.submit} noValidate className="flex flex-col gap-6">
      <fieldset disabled={form.busy} className="flex flex-col gap-4">
        <FormField
          label={texts.name}
          error={form.nameError === null ? null : messages.fieldErrors[form.nameError]}
          errorCode={form.nameError}
          testId="space-name-input"
        >
          {(control) => (
            <Input
              {...control}
              value={form.name}
              onChange={(event) => form.setName(event.target.value)}
              placeholder={texts.namePlaceholder}
              maxLength={NAME_INPUT_MAX_LENGTH}
              autoComplete="off"
              data-testid="space-name-input"
            />
          )}
        </FormField>
        <FormField
          label={texts.slug}
          hint={texts.slugHint({ path })}
          error={
            form.slugError === null
              ? null
              : textWith(texts.slugErrors[form.slugError], { min: SLUG_MIN_LENGTH, max: SLUG_MAX_LENGTH })
          }
          errorCode={form.slugError}
          testId="space-slug-input"
        >
          {(control) => (
            <Input
              {...control}
              value={form.slug}
              onChange={(event) => form.setSlug(event.target.value)}
              maxLength={SLUG_MAX_LENGTH}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              className="font-mono"
              data-testid="space-slug-input"
            />
          )}
        </FormField>
        <FormField
          label={texts.icon}
          note={messages.common.optional}
          hint={texts.iconHint}
          error={form.iconError === null ? null : texts.iconInvalid}
          errorCode={form.iconError}
          testId="space-icon-input"
        >
          {(control) => (
            <div className="flex flex-wrap items-center gap-2">
              <SpaceIcon id={null} name={form.name} icon={form.previewIcon} />
              <Input
                {...control}
                value={form.icon}
                onChange={(event) => form.setIcon(event.target.value)}
                maxLength={ICON_INPUT_MAX_LENGTH}
                autoComplete="off"
                className="w-24"
                data-testid="space-icon-input"
              />
              {SPACE_ICON_SUGGESTIONS.map((emoji) => (
                <Button
                  key={emoji}
                  variant="ghost"
                  size="icon"
                  aria-label={texts.pickIcon({ emoji })}
                  aria-pressed={form.icon === emoji}
                  className="text-title aria-pressed:bg-surface-raised"
                  onClick={() => form.setIcon(emoji)}
                  data-testid="space-icon-suggestion"
                  data-icon={emoji}
                >
                  {emoji}
                </Button>
              ))}
            </div>
          )}
        </FormField>
      </fieldset>
      {form.error !== null && (
        <ErrorNote
          error={form.error}
          testId="create-space-error"
          overrides={{
            limit_reached: texts.limitReached({
              perAccount: LIMITS.spacesPerAccount,
              perDay: LIMITS.spacesCreatedPerDay,
            }),
          }}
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
          data-testid="create-space-submit"
        />
      </DialogFooter>
    </form>
  );
}
