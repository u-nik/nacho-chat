import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { LIMITS } from "@/constants/limits";
import { useMessages } from "@/messages";
import { LinkFields } from "./link-fields";
import { useCreateLinkForm } from "./use-create-link-form";

interface CreateLinkFormProps {
  spaceId: string;
  conversationId: string;
}

// The content of the "Add link" dialog; it lives only while the dialog is open.
export function CreateLinkForm({ spaceId, conversationId }: CreateLinkFormProps) {
  const messages = useMessages();
  const texts = messages.conversationLinks;
  const form = useCreateLinkForm(spaceId, conversationId);
  return (
    <form onSubmit={form.submit} noValidate className="flex flex-col gap-6" data-testid="create-link-form">
      <fieldset disabled={form.busy} className="flex flex-col gap-4">
        <LinkFields draft={form.draft} setField={form.setField} errors={form.errors} disabled={form.busy} />
      </fieldset>
      {form.error !== null && (
        <ErrorNote
          error={form.error}
          testId="create-link-error"
          overrides={{ limit_reached: texts.limitReached({ max: LIMITS.linksPerConversation }) }}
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
          data-testid="create-link-submit"
        />
      </DialogFooter>
    </form>
  );
}
