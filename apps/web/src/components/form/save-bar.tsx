import { ErrorNote } from "@/components/layout/error-note";
import { useMessages } from "@/messages";
import { ConflictNotice } from "./conflict-notice";
import { SubmitButton } from "./submit-button";
import type { RecordForm } from "./use-record-form";

interface SaveBarProps {
  form: Pick<RecordForm<unknown, unknown>, "dirty" | "outdated" | "discard" | "rebase">;
  busy: boolean;
  // Something else keeps the form from being saved for a moment, such as the deletion of its record.
  blocked?: boolean;
  // An error of saving that belongs to no field; otherwise null.
  error: unknown;
  // The prefix of the parts for tests: `-save`, `-error`, `-unsaved`.
  testId: string;
}

// The end of a form whose record has an ETag: what went wrong with the last attempt, "Save", and whether anything is
// unsaved. The conflict shows after the click on "Save"; the notice therefore sits there and not at the top of the form.
export function SaveBar({ form, busy, blocked = false, error, testId }: SaveBarProps) {
  const messages = useMessages();
  return (
    <div className="flex flex-col gap-4">
      {form.outdated && <ConflictNotice onDiscard={form.discard} onKeep={form.rebase} />}
      {error !== null && <ErrorNote error={error} testId={`${testId}-error`} />}
      <div className="flex flex-wrap items-center gap-4">
        <SubmitButton
          busy={busy}
          disabled={blocked || !form.dirty || form.outdated}
          label={messages.common.save}
          busyLabel={messages.common.saving}
          data-testid={`${testId}-save`}
        />
        {form.dirty && (
          <p role="status" className="text-caption text-muted" data-testid={`${testId}-unsaved`}>
            {messages.form.unsaved}
          </p>
        )}
      </div>
    </div>
  );
}
