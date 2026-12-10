import { CharacterCounter } from "@/components/composer/character-counter";
import { ConflictNotice } from "@/components/form/conflict-notice";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Notice } from "@/components/layout/notice";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useMessages } from "@/messages";
import type { ScheduledMessage, Space } from "@/types";
import { useScheduledEditForm } from "./use-scheduled-edit-form";
import { useScheduledRecord } from "./use-scheduled-record";

interface ScheduledEditFormProps {
  space: Space;
  // The message as the list has it now; null once it has gone out or was deleted.
  current: ScheduledMessage | null;
  // The message as it was when the dialog opened.
  opened: ScheduledMessage;
  broadcast: boolean;
}

// The content of "Edit text": the scheduled message's text with names instead of IDs, saved as the server stores it.
export function ScheduledEditForm({ space, current, opened, broadcast }: ScheduledEditFormProps) {
  const messages = useMessages();
  const texts = messages.scheduled.editDialog;
  const { record, gone } = useScheduledRecord(current, opened);
  const { form, setText, submit, busy, conflict, remaining, textError, error } = useScheduledEditForm(
    space,
    record,
    gone,
    broadcast,
  );
  return (
    <form
      onSubmit={submit}
      noValidate
      className="flex flex-col gap-6"
      data-testid="scheduled-edit-form"
      data-unsaved={form.dirty ? "" : undefined}
      data-etag={form.etag}
    >
      {gone && (
        <Notice tone="warning" role="status" testId="scheduled-edit-gone">
          {texts.gone}
        </Notice>
      )}
      <fieldset disabled={busy} className="flex flex-col gap-2">
        <FormField
          label={texts.label}
          error={textError === null ? null : messages.fieldErrors[textError]}
          errorCode={textError}
          testId="scheduled-edit-input"
        >
          {(control) => (
            // No length limit on the field: the server counts the text without whitespace at the edges.
            <Textarea
              {...control}
              rows={6}
              value={form.draft.text}
              readOnly={gone}
              className="max-h-80 resize-y"
              onChange={(event) => setText(event.target.value, event.target.selectionStart)}
              data-testid="scheduled-edit-input"
            />
          )}
        </FormField>
        {remaining !== null && <CharacterCounter remaining={remaining} testId="scheduled-edit-counter" />}
      </fieldset>
      {conflict && <ConflictNotice onDiscard={form.discard} onKeep={form.rebase} />}
      {error != null && <ErrorNote error={error} testId="scheduled-edit-error" />}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary" disabled={busy} data-testid="scheduled-edit-cancel">
            {messages.common.cancel}
          </Button>
        </DialogClose>
        <SubmitButton
          busy={busy}
          label={messages.common.save}
          busyLabel={messages.common.saving}
          disabled={gone || conflict}
          data-testid="scheduled-edit-save"
        />
      </DialogFooter>
    </form>
  );
}
