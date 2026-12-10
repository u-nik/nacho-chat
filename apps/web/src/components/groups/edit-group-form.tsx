import { ConflictNotice } from "@/components/form/conflict-notice";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { useMessages } from "@/messages";
import type { Group, Space } from "@/types";
import { GroupFields } from "./group-fields";
import { useEditGroupForm } from "./use-edit-group-form";

interface EditGroupFormProps {
  space: Space;
  group: Group;
}

// The content of the "Edit group" dialog: handle, name and description, saved with the version that was read.
export function EditGroupForm({ space, group }: EditGroupFormProps) {
  const messages = useMessages();
  const { form, setField, submit, busy, errors, error } = useEditGroupForm(space, group);
  return (
    <form
      onSubmit={submit}
      noValidate
      className="flex flex-col gap-6"
      data-testid="edit-group-form"
      data-unsaved={form.dirty ? "" : undefined}
      data-etag={form.etag}
    >
      <fieldset disabled={busy} className="flex flex-col gap-4">
        <GroupFields draft={form.draft} setField={setField} errors={errors} />
      </fieldset>
      {form.outdated && <ConflictNotice onDiscard={form.discard} onKeep={form.rebase} />}
      {error !== null && <ErrorNote error={error} testId="edit-group-error" />}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary" disabled={busy}>
            {messages.common.cancel}
          </Button>
        </DialogClose>
        <SubmitButton
          busy={busy}
          disabled={!form.dirty || form.outdated}
          label={messages.common.save}
          busyLabel={messages.common.saving}
          data-testid="edit-group-submit"
        />
      </DialogFooter>
    </form>
  );
}
