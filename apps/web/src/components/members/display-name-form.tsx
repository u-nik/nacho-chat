import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NAME_INPUT_MAX_LENGTH } from "@/constants/limits";
import { useMessages } from "@/messages";
import type { DisplayNameForm as DisplayNameFormState } from "./use-display-name-form";

interface DisplayNameFormProps {
  form: DisplayNameFormState;
  // The picture above is saving: until then, neither saving nor cancelling.
  waiting: boolean;
}

// The display name in the dialog "Your profile in this space"; it lives only while the dialog is open.
export function DisplayNameForm({ form, waiting }: DisplayNameFormProps) {
  const messages = useMessages();
  return (
    <form onSubmit={form.submit} noValidate className="flex flex-col gap-6">
      <fieldset disabled={form.busy}>
        <FormField
          label={messages.members.profile.displayName}
          note={messages.common.optional}
          error={form.fieldError === null ? null : messages.fieldErrors[form.fieldError]}
          errorCode={form.fieldError}
          testId="display-name-input"
        >
          {(control) => (
            <Input
              {...control}
              value={form.displayName}
              onChange={(event) => form.setDisplayName(event.target.value)}
              maxLength={NAME_INPUT_MAX_LENGTH}
              autoComplete="off"
              // Whoever opens the dialog usually wants to type; the picture above comes second.
              data-autofocus
              data-testid="display-name-input"
            />
          )}
        </FormField>
      </fieldset>
      {form.error !== null && <ErrorNote error={form.error} testId="display-name-error" />}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary" disabled={form.busy || waiting}>
            {messages.common.cancel}
          </Button>
        </DialogClose>
        <SubmitButton
          busy={form.busy}
          disabled={waiting}
          label={messages.common.save}
          busyLabel={messages.common.saving}
          data-testid="display-name-submit"
        />
      </DialogFooter>
    </form>
  );
}
