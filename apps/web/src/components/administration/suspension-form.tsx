import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { LIMITS } from "@/constants/limits";
import { useMessages } from "@/messages";
import type { PlatformSpace } from "@/types";
import { useSuspensionForm } from "./use-suspension-form";

// The content of the dialog that suspends a Space or changes the reason.
export function SuspensionForm({ space }: { space: PlatformSpace }) {
  const messages = useMessages();
  const texts = messages.administration.suspension;
  const { reason, setReason, submit, busy, fieldError, error } = useSuspensionForm(space);
  const changes = space.suspension !== null;
  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-6" data-testid="suspension-form">
      <FormField
        label={texts.reason}
        hint={texts.reasonHint}
        error={
          fieldError === null
            ? null
            : fieldError === "too_long"
              ? texts.reasonTooLong({ max: LIMITS.suspensionReasonLength })
              : messages.fieldErrors[fieldError]
        }
        errorCode={fieldError}
        testId="suspension-reason"
      >
        {(control) => (
          // No length limit on the field: the server counts the text without the whitespace it removes.
          <Textarea
            {...control}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            rows={4}
            disabled={busy}
            data-testid="suspension-reason"
          />
        )}
      </FormField>
      {error !== null && <ErrorNote error={error} testId="suspension-error" />}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary" disabled={busy}>
            {messages.common.cancel}
          </Button>
        </DialogClose>
        <SubmitButton
          busy={busy}
          label={changes ? messages.common.save : texts.dialog.confirm}
          busyLabel={changes ? messages.common.saving : texts.dialog.suspending}
          data-testid="suspension-submit"
        />
      </DialogFooter>
    </form>
  );
}
