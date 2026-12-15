import { useState } from "react";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { type TimeField, useTimeField } from "@/components/scheduled/use-time-field";
import { inOneHour, schedulableInstant, type TimeDraft, timeDraft } from "@/lib/scheduling";

export interface ComposerSchedule {
  run: (at: Date, onDone?: () => void) => void;
  running: boolean;
  error: unknown;
  dismiss: () => void;
}

interface ScheduleDialogForm {
  draft: TimeDraft;
  change: (draft: TimeDraft) => void;
  field: TimeField;
  submit: () => void;
}

// "Custom time …": day and time for the composer's message. It starts at one hour from now; the dialog closes once the
// server has the message, and on an error the composer keeps text and files.
export function useScheduleDialogForm(schedule: ComposerSchedule, onScheduled: () => void): ScheduleDialogForm {
  const closeDialog = useCloseFormDialog();
  const [initial] = useState(() => timeDraft(inOneHour(new Date())));
  const [draft, setDraft] = useState(initial);
  // Errors at the fields appear only after the first attempt.
  const [checked, setChecked] = useState(false);
  const field = useTimeField(draft, checked, schedule.error);
  useFormDialogGuard({
    dirty: draft.date !== initial.date || draft.time !== initial.time,
    busy: schedule.running,
  });
  return {
    draft,
    change: (next) => {
      if (schedule.error != null) {
        schedule.dismiss();
      }
      setDraft(next);
    },
    field,
    submit: () => {
      if (schedule.running) {
        return;
      }
      setChecked(true);
      const at = schedulableInstant(draft, new Date());
      if (at !== null) {
        schedule.run(at, () => {
          onScheduled();
          closeDialog();
        });
      }
    },
  };
}
