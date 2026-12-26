import { ScheduleForm } from "@/components/scheduled/schedule-form";
import { latestPause } from "@/lib/quiet";
import { useMessages } from "@/messages";
import { usePauseForm } from "./use-pause-form";

// The day and the time at which a pause ends, in the time zone of the browser, which the form names.
export function PauseForm() {
  const texts = useMessages().notify.quiet.dialog;
  const { draft, change, field, submit, busy } = usePauseForm();
  return (
    <ScheduleForm
      draft={draft}
      onChange={change}
      latest={latestPause}
      field={field}
      busy={busy}
      submitLabel={texts.submit}
      busyLabel={texts.submitting}
      onSubmit={submit}
      testId="pause-form"
    />
  );
}
