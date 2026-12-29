import { FormField } from "@/components/form/form-field";
import { Input } from "@/components/ui/input";
import { timeZoneName } from "@/lib/format";
import { dateInputValue, type TimeDraft } from "@/lib/scheduling";
import { useMessages } from "@/messages";

interface TimeFieldsProps {
  draft: TimeDraft;
  onChange: (draft: TimeDraft) => void;
  // The latest instant on offer, as of now.
  latest: (now: Date) => Date;
  // What is wrong with the time, and its code for the tests; null if nothing is.
  message: string | null;
  code: string | null;
}

// A day and a time next to each other, in the browser's time zone, which they name. The form around them lays them out.
export function TimeFields({ draft, onChange, latest, message, code }: TimeFieldsProps) {
  const texts = useMessages().scheduled.picker;
  const now = new Date();
  return (
    <>
      <div className="min-w-40 flex-1">
        <FormField label={texts.date}>
          {(control) => (
            <Input
              {...control}
              type="date"
              value={draft.date}
              min={dateInputValue(now)}
              max={dateInputValue(latest(now))}
              aria-invalid={code === null ? undefined : true}
              onChange={(event) => onChange({ ...draft, date: event.target.value })}
              data-testid="schedule-date"
            />
          )}
        </FormField>
      </div>
      <div className="min-w-40 flex-1">
        <FormField
          label={texts.time}
          hint={texts.zone({ zone: timeZoneName() })}
          error={message}
          errorCode={code}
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
    </>
  );
}
