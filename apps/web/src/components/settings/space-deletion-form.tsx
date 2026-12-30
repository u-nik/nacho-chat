import { type FormEvent, useState } from "react";
import { useFormDialogGuard } from "@/components/form/form-dialog-context";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { trimSpace } from "@/lib/text";
import { useMessages } from "@/messages";

interface SpaceDeletionFormProps {
  // The address of the Space: only once it is typed can the Space be deleted.
  slug: string;
  onConfirm: () => void;
  busy: boolean;
  error: unknown;
}

// The content of a dialog that deletes a Space, for its owners and for platform admins.
export function SpaceDeletionForm({ slug, onConfirm, busy, error }: SpaceDeletionFormProps) {
  const messages = useMessages();
  const texts = messages.settings.danger.dialog;
  const [confirmation, setConfirmation] = useState("");
  const confirmed = trimSpace(confirmation) === slug;
  // The confirmation is not input that could be lost: closing does not ask first.
  useFormDialogGuard({ dirty: false, busy });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!busy && confirmed) {
      onConfirm();
    }
  };
  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-6">
      <FormField label={texts.confirmLabel({ slug })}>
        {(control) => (
          <Input
            {...control}
            value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            disabled={busy}
            className="font-mono"
            data-testid="delete-space-confirmation"
          />
        )}
      </FormField>
      {error !== null && <ErrorNote error={error} testId="delete-space-error" />}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary" disabled={busy}>
            {messages.common.cancel}
          </Button>
        </DialogClose>
        <SubmitButton
          variant="danger"
          busy={busy}
          disabled={!confirmed}
          label={texts.confirm}
          busyLabel={texts.deleting}
          data-testid="delete-space-submit"
        />
      </DialogFooter>
    </form>
  );
}
