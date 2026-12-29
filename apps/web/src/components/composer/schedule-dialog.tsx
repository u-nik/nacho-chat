import { FormDialog } from "@/components/form/form-dialog";
import { ScheduleForm } from "@/components/scheduled/schedule-form";
import { latestSchedule } from "@/lib/scheduling";
import { useMessages } from "@/messages";
import { type ComposerSchedule, useScheduleDialogForm } from "./use-schedule-dialog-form";
import { useScheduleErrorTexts } from "./use-schedule-error-texts";

interface ScheduleDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  schedule: ComposerSchedule;
  inThread: boolean;
  // The message is scheduled: Send, which opened the dialog, is disabled then and cannot take focus back.
  onScheduled: () => void;
  onCloseAutoFocus: (event: Event) => void;
}

// "Send later" at a time the person picks. It sits outside the composer's form: a submit inside it would otherwise
// reach the composer through the React tree and send the message right away.
export function ScheduleDialog({
  open,
  onOpenChange,
  schedule,
  inThread,
  onScheduled,
  onCloseAutoFocus,
}: ScheduleDialogProps) {
  const texts = useMessages().scheduled.picker;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={texts.title}
      description={texts.description}
      onCloseAutoFocus={onCloseAutoFocus}
      size="md"
      testId="schedule-dialog"
    >
      <ScheduleDialogForm schedule={schedule} inThread={inThread} onScheduled={onScheduled} />
    </FormDialog>
  );
}

interface ScheduleDialogFormProps {
  schedule: ComposerSchedule;
  inThread: boolean;
  onScheduled: () => void;
}

function ScheduleDialogForm({ schedule, inThread, onScheduled }: ScheduleDialogFormProps) {
  const texts = useMessages().scheduled.picker;
  const { draft, change, field, submit } = useScheduleDialogForm(schedule, onScheduled);
  const errorTexts = useScheduleErrorTexts(schedule.error, inThread);
  return (
    <ScheduleForm
      draft={draft}
      onChange={change}
      latest={latestSchedule}
      field={field}
      errorTexts={errorTexts}
      busy={schedule.running}
      submitLabel={texts.submit}
      busyLabel={texts.submitting}
      onSubmit={submit}
      testId="schedule-form"
    />
  );
}
