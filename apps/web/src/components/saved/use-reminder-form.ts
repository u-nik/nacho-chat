import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { type RecordForm, useRecordForm } from "@/components/form/use-record-form";
import { type TimeField, useTimeField } from "@/components/scheduled/use-time-field";
import { hasErrorCode } from "@/lib/api/errors";
import { formatDue } from "@/lib/format";
import { adoptSaved, reloadSaved, savedQueries } from "@/lib/queries/saved";
import { inOneHour, schedulableInstant, type TimeDraft, timeDraft } from "@/lib/scheduling";
import { useLocale, useMessages } from "@/messages";
import type { SavedMessageMark } from "@/types";
import { putSaved } from "./use-saved-actions";

// What the form works on: the person's entry, or that there is none yet (`etag` empty).
type Entry = Pick<SavedMessageMark, "remindAt" | "due" | "etag">;

const UNSAVED: Entry = { remindAt: null, due: false, etag: "" };

interface ReminderForm {
  form: RecordForm<Entry, TimeDraft>;
  field: TimeField;
  change: (draft: TimeDraft) => void;
  submit: () => void;
  busy: boolean;
  // The person has changed the entry on another device since the form read it, and the form has input of its own: the
  // person decides.
  conflict: boolean;
}

// The time of a reminder, with If-Match where the message is saved already: time and ETag come from the same state. The
// form starts at the time that is set; without one, or once it has come, one hour from now.
export function useReminderForm(spaceId: string, messageId: string): ReminderForm {
  const texts = useMessages().saved;
  const locale = useLocale();
  const queryClient = useQueryClient();
  const closeDialog = useCloseFormDialog();
  const { data: marks } = useQuery(savedQueries.marks(spaceId));
  const entry = marks?.items.find((mark) => mark.messageId === messageId) ?? UNSAVED;
  const [proposed] = useState(() => inOneHour(new Date()));
  const form = useRecordForm(entry, ({ remindAt, due }: Entry) =>
    timeDraft(remindAt === null || due ? proposed : new Date(remindAt)),
  );
  // Errors at the fields appear only after the first attempt to save.
  const [checked, setChecked] = useState(false);

  const mutation = useMutation({
    ...putSaved(queryClient, spaceId),
    onSuccess: (saved, { remindAt }) => {
      if (saved !== undefined) {
        adoptSaved(queryClient, spaceId, saved);
      }
      toast.success(texts.reminderSet({ when: formatDue(locale, remindAt ?? "", new Date()) }), {
        testId: "toast-reminder-set",
      });
      closeDialog();
    },
    // On a conflict the reloaded state lets the form offer the choice.
    onSettled: () => reloadSaved(queryClient, spaceId),
  });

  const busy = mutation.isPending || mutation.isSuccess;
  useFormDialogGuard({ dirty: form.dirty, busy });
  const field = useTimeField(form.draft, checked, mutation.error, "remindAt");
  // The form itself shows the conflict as soon as the newer state is loaded.
  const conflictShown =
    form.outdated &&
    (hasErrorCode(mutation.error, "precondition_failed") || hasErrorCode(mutation.error, "precondition_required"));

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
      if (busy || form.outdated) {
        return;
      }
      setChecked(true);
      const at = schedulableInstant(form.draft, new Date());
      if (at === null) {
        return;
      }
      mutation.mutate({
        messageId,
        remindAt: at.toISOString(),
        // Without an entry in the form, one that is only just being saved counts (putSaved).
        ...(form.etag === "" ? {} : { etag: form.etag }),
      });
    },
    busy,
    conflict: form.outdated,
  };
}
