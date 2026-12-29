import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { LIMITS } from "@/constants/limits";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { GroupFields } from "./group-fields";
import { useCreateGroupForm } from "./use-create-group-form";

// The content of the "Create group" dialog; it lives only while the dialog is open.
export function CreateGroupForm({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.groups.create;
  const form = useCreateGroupForm(space);
  return (
    <form onSubmit={form.submit} noValidate className="flex flex-col gap-6" data-testid="create-group-form">
      <fieldset disabled={form.busy} className="flex flex-col gap-4">
        <GroupFields draft={form.draft} setField={form.setField} errors={form.errors} />
      </fieldset>
      {form.error !== null && (
        <ErrorNote
          error={form.error}
          testId="create-group-error"
          overrides={{ limit_reached: texts.limitReached({ max: LIMITS.groupsPerSpace }) }}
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
          data-testid="create-group-submit"
        />
      </DialogFooter>
    </form>
  );
}
