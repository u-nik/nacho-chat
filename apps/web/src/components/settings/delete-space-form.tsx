import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { useDeleteSpace } from "./use-delete-space";

// The content of the "Delete space" dialog: the Space's address must be typed.
export function DeleteSpaceForm({ space }: { space: Space }) {
  const messages = useMessages();
  const form = useDeleteSpace(space);
  const texts = messages.settings.danger.dialog;
  return (
    <form onSubmit={form.submit} noValidate className="flex flex-col gap-6">
      <FormField label={texts.confirmLabel({ slug: space.slug })}>
        {(control) => (
          <Input
            {...control}
            value={form.confirmation}
            onChange={(event) => form.setConfirmation(event.target.value)}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            disabled={form.busy}
            className="font-mono"
            data-testid="delete-space-confirmation"
          />
        )}
      </FormField>
      {form.error !== null && <ErrorNote error={form.error} testId="delete-space-error" />}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary" disabled={form.busy}>
            {messages.common.cancel}
          </Button>
        </DialogClose>
        <SubmitButton
          variant="danger"
          busy={form.busy}
          disabled={!form.confirmed}
          label={texts.confirm}
          busyLabel={texts.deleting}
          data-testid="delete-space-submit"
        />
      </DialogFooter>
    </form>
  );
}
