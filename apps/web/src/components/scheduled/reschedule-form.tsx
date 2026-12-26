import { ConflictNotice } from "@/components/form/conflict-notice";
import { Notice } from "@/components/layout/notice";
import { latestSchedule } from "@/lib/scheduling";
import { useMessages } from "@/messages";
import type { ScheduledMessage, Space } from "@/types";
import { ScheduleForm } from "./schedule-form";
import { useRescheduleForm } from "./use-reschedule-form";
import { useScheduledRecord } from "./use-scheduled-record";

interface RescheduleFormProps {
  space: Space;
  // The message as the list has it now; null once it has gone out or was deleted.
  current: ScheduledMessage | null;
  // The message as it was when the dialog opened.
  opened: ScheduledMessage;
}

// The content of "Change time": the scheduled message's new day and time.
export function RescheduleForm({ space, current, opened }: RescheduleFormProps) {
  const messages = useMessages();
  const texts = messages.scheduled;
  const { record, gone } = useScheduledRecord(current, opened);
  const { form, field, change, submit, busy, conflict } = useRescheduleForm(space, record, gone);
  return (
    <ScheduleForm
      draft={form.draft}
      onChange={change}
      latest={latestSchedule}
      field={field}
      busy={busy}
      locked={gone}
      submitLabel={texts.rescheduleDialog.submit}
      busyLabel={messages.common.saving}
      onSubmit={submit}
      notice={
        gone ? (
          <Notice tone="warning" role="status" testId="schedule-gone">
            {texts.editDialog.gone}
          </Notice>
        ) : (
          conflict && <ConflictNotice onDiscard={form.discard} onKeep={form.rebase} />
        )
      }
      testId="reschedule-form"
    />
  );
}
