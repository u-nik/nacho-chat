import { ConflictNotice } from "@/components/form/conflict-notice";
import { FormDialog } from "@/components/form/form-dialog";
import { ScheduleForm } from "@/components/scheduled/schedule-form";
import { LIMITS } from "@/constants/limits";
import { latestSchedule } from "@/lib/scheduling";
import { useMessages } from "@/messages";
import { useReminderForm } from "./use-reminder-form";

interface ReminderDialogProps {
  spaceId: string;
  // The message the dialog is open for, or was last: the dialog needs it while it closes.
  messageId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // Where focus goes on closing if the element that opened the dialog has disappeared.
  fallbackFocus?: () => HTMLElement | null;
}

// "Remind me" at a day and a time the person picks.
export function ReminderDialog({ spaceId, messageId, open, onOpenChange, fallbackFocus }: ReminderDialogProps) {
  const texts = useMessages().saved.dialog;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={texts.title}
      description={texts.description}
      size="md"
      testId="reminder-dialog"
      {...(fallbackFocus === undefined ? {} : { fallbackFocus })}
    >
      <ReminderDialogForm spaceId={spaceId} messageId={messageId} />
    </FormDialog>
  );
}

function ReminderDialogForm({ spaceId, messageId }: { spaceId: string; messageId: string }) {
  const messages = useMessages();
  const { form, field, change, submit, busy, conflict } = useReminderForm(spaceId, messageId);
  return (
    <ScheduleForm
      draft={form.draft}
      onChange={change}
      latest={latestSchedule}
      field={field}
      errorTexts={{ limit_reached: messages.saved.limit({ max: LIMITS.savedMessagesPerMember }) }}
      busy={busy}
      submitLabel={messages.saved.dialog.submit}
      busyLabel={messages.common.saving}
      onSubmit={submit}
      notice={conflict && <ConflictNotice onDiscard={form.discard} onKeep={form.rebase} />}
      testId="reminder-form"
    />
  );
}
