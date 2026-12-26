import type { ReactNode } from "react";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import type { ErrorTexts } from "@/lib/api/errors";
import type { TimeDraft } from "@/lib/scheduling";
import { useMessages } from "@/messages";
import { TimeFields } from "./time-fields";
import type { TimeField } from "./use-time-field";

interface ScheduleFormProps {
  draft: TimeDraft;
  onChange: (draft: TimeDraft) => void;
  // The latest instant on offer, as of now.
  latest: (now: Date) => Date;
  field: TimeField<string>;
  errorTexts?: ErrorTexts;
  busy: boolean;
  // The fields no longer change anything (the message is gone).
  locked?: boolean;
  submitLabel: string;
  busyLabel: string;
  onSubmit: () => void;
  // Above the buttons: what the form has to say about the state it saves against.
  notice?: ReactNode;
  testId: string;
}

// The day and the time at which a message goes out or a pause of the notifications ends, both in the browser's time zone,
// which the form names. The API takes the instant.
export function ScheduleForm({
  draft,
  onChange,
  latest,
  field,
  errorTexts = {},
  busy,
  locked = false,
  submitLabel,
  busyLabel,
  onSubmit,
  notice,
  testId,
}: ScheduleFormProps) {
  const messages = useMessages();
  return (
    <form
      noValidate
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
      data-testid={testId}
    >
      <fieldset disabled={busy || locked} className="flex flex-wrap gap-4">
        <TimeFields draft={draft} onChange={onChange} latest={latest} message={field.message} code={field.code} />
      </fieldset>
      {notice}
      {field.other != null && <ErrorNote error={field.other} overrides={errorTexts} testId="schedule-error" />}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary" disabled={busy} data-testid="schedule-cancel">
            {messages.common.cancel}
          </Button>
        </DialogClose>
        <SubmitButton
          busy={busy}
          label={submitLabel}
          busyLabel={busyLabel}
          disabled={locked}
          data-testid="schedule-submit"
        />
      </DialogFooter>
    </form>
  );
}
