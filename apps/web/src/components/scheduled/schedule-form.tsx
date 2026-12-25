import type { ReactNode } from "react";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { ErrorTexts } from "@/lib/api/errors";
import { timeZoneName } from "@/lib/format";
import { dateInputValue, latestSchedule, type TimeDraft } from "@/lib/scheduling";
import { useMessages } from "@/messages";
import type { TimeField } from "./use-time-field";

interface ScheduleFormProps {
  draft: TimeDraft;
  onChange: (draft: TimeDraft) => void;
  // The latest instant on offer, as of now; without it, that of a scheduled message.
  latest?: (now: Date) => Date;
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
  latest = latestSchedule,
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
  const texts = messages.scheduled.picker;
  const now = new Date();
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
        <div className="min-w-40 flex-1">
          <FormField label={texts.date}>
            {(control) => (
              <Input
                {...control}
                type="date"
                value={draft.date}
                min={dateInputValue(now)}
                max={dateInputValue(latest(now))}
                aria-invalid={field.code === null ? undefined : true}
                onChange={(event) => onChange({ ...draft, date: event.target.value })}
                data-testid="schedule-date"
              />
            )}
          </FormField>
        </div>
        <div className="min-w-40 flex-1">
          <FormField
            label={texts.time}
            hint={texts.zone(timeZoneName())}
            error={field.message}
            errorCode={field.code}
            testId="schedule-time"
          >
            {(control) => (
              <Input
                {...control}
                type="time"
                value={draft.time}
                onChange={(event) => onChange({ ...draft, time: event.target.value })}
                data-testid="schedule-time"
              />
            )}
          </FormField>
        </div>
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
