import { ConflictNotice } from "@/components/form/conflict-notice";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { useMessages } from "@/messages";
import type { ConversationLink } from "@/types";
import { LinkFields } from "./link-fields";
import { useEditLinkForm } from "./use-edit-link-form";

interface EditLinkFormProps {
  spaceId: string;
  conversationId: string;
  link: ConversationLink;
}

// The content of the "Edit link" dialog: title, address and emoji, saved with the version that was read.
export function EditLinkForm({ spaceId, conversationId, link }: EditLinkFormProps) {
  const messages = useMessages();
  const { form, setField, submit, busy, errors, error } = useEditLinkForm(spaceId, conversationId, link);
  return (
    <form
      onSubmit={submit}
      noValidate
      className="flex flex-col gap-6"
      data-testid="edit-link-form"
      data-unsaved={form.dirty ? "" : undefined}
      data-etag={form.etag}
    >
      <fieldset disabled={busy} className="flex flex-col gap-4">
        <LinkFields draft={form.draft} setField={setField} errors={errors} disabled={busy} />
      </fieldset>
      {form.outdated && <ConflictNotice onDiscard={form.discard} onKeep={form.rebase} />}
      {error !== null && (
        <ErrorNote error={error} testId="edit-link-error" overrides={{ not_found: messages.conversationLinks.gone }} />
      )}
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
          data-testid="edit-link-submit"
        />
      </DialogFooter>
    </form>
  );
}
