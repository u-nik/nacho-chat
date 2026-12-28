import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { type RecordForm, useRecordForm } from "@/components/form/use-record-form";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { formatDue } from "@/lib/format";
import { scheduledQueries } from "@/lib/queries/scheduled";
import { schedulableInstant, type TimeDraft, timeDraft, withScheduled } from "@/lib/scheduling";
import { useLocale, useMessages } from "@/messages";
import type { ScheduledMessage, Space } from "@/types";
import { SCHEDULED_MESSAGE_PATH } from "./use-scheduled-actions";
import { type TimeField, useTimeField } from "./use-time-field";

function toDraft(message: ScheduledMessage): TimeDraft {
  return timeDraft(new Date(message.sendAt));
}

interface RescheduleForm {
  form: RecordForm<ScheduledMessage, TimeDraft>;
  field: TimeField;
  change: (draft: TimeDraft) => void;
  submit: () => void;
  busy: boolean;
  // Someone (the person on another device) has changed the message since the form read it, and the form has input of
  // its own: the person decides.
  conflict: boolean;
}

// A new time for a scheduled message, with If-Match: time and ETag come from the same state. A new time makes a failed
// message pending again.
export function useRescheduleForm(space: Space, record: ScheduledMessage, gone: boolean): RescheduleForm {
  const texts = useMessages().scheduled;
  const locale = useLocale();
  const queryClient = useQueryClient();
  const closeDialog = useCloseFormDialog();
  const form = useRecordForm(record, toDraft);
  // Errors at the fields appear only after the first attempt to save.
  const [checked, setChecked] = useState(false);
  const listKey = scheduledQueries.list(space.id).queryKey;

  const mutation = $api.useMutation("patch", SCHEDULED_MESSAGE_PATH, {
    onSuccess: (saved) => {
      queryClient.setQueryData(listKey, (list) => withScheduled(list, saved));
      toast.success(texts.rescheduleDialog.saved({ when: formatDue(locale, saved.sendAt, new Date()) }), {
        testId: "toast-scheduled-rescheduled",
      });
      closeDialog();
    },
    // On a conflict the reloaded state lets the form offer the choice; the rows wait for the reload either way.
    onSettled: () => queryClient.invalidateQueries({ queryKey: listKey, exact: true }),
  });

  const busy = mutation.isPending || mutation.isSuccess;
  useFormDialogGuard({ dirty: form.dirty && !gone, busy });
  const field = useTimeField(form.draft, checked, mutation.error);
  const conflict = form.outdated && !gone;
  // The form itself shows the conflict as soon as the newer state is loaded.
  const conflictShown = hasErrorCode(mutation.error, "precondition_failed") && conflict;

  const clearError = () => {
    if (mutation.isError) {
      mutation.reset();
    }
  };

  return {
    form: {
      ...form,
      discard: () => {
        clearError();
        setChecked(false);
        form.discard();
      },
      rebase: () => {
        clearError();
        form.rebase();
      },
    },
    field: conflictShown ? { ...field, other: null } : field,
    change: (draft) => {
      clearError();
      form.change(() => draft);
    },
    submit: () => {
      if (busy || gone || form.outdated) {
        return;
      }
      setChecked(true);
      const at = schedulableInstant(form.draft, new Date());
      if (at === null) {
        return;
      }
      if (!form.dirty) {
        closeDialog();
        return;
      }
      mutation.mutate({
        params: {
          path: { spaceId: space.id, scheduledMessageId: record.id },
          header: { "If-Match": form.etag },
        },
        body: { sendAt: at.toISOString() },
      });
    },
    busy,
    conflict,
  };
}
