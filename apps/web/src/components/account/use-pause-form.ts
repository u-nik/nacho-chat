import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import type { TimeField } from "@/components/scheduled/use-time-field";
import { LIMITS } from "@/constants/limits";
import { $api } from "@/lib/api/client";
import { fieldErrorCode, hasErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { formatUntil } from "@/lib/format";
import { accountQueries } from "@/lib/queries/account";
import { pauseProblem } from "@/lib/quiet";
import { draftInstant, inOneHour, type TimeDraft, timeDraft } from "@/lib/scheduling";
import { useLocale, useMessages } from "@/messages";
import { useSignedInAccount } from "./use-signed-in-account";

const FIELDS = ["pausedUntil"];

interface PauseForm {
  draft: TimeDraft;
  change: (draft: TimeDraft) => void;
  field: TimeField<"invalid" | "past" | "too_late" | "server">;
  submit: () => void;
  busy: boolean;
}

// A pause of the notifications until a time of one's own, starting with one hour from now.
export function usePauseForm(): PauseForm {
  const texts = useMessages().notify.quiet;
  const locale = useLocale();
  const queryClient = useQueryClient();
  const account = useSignedInAccount();
  const closeDialog = useCloseFormDialog();
  const accountKey = accountQueries.current().queryKey;
  const [draft, setDraft] = useState(() => timeDraft(inOneHour(new Date())));
  const [touched, setTouched] = useState(false);
  // Errors at the fields appear only after the first attempt to save.
  const [checked, setChecked] = useState(false);

  const mutation = $api.useMutation("patch", "/api/v1/account", {
    onSuccess: (saved) => {
      queryClient.setQueryData(accountKey, saved);
      const until = saved.quietTime?.until ?? null;
      if (until !== null) {
        toast.success(texts.paused(formatUntil(locale, until, new Date())), {
          id: "quiet-time",
          testId: "toast-quiet-time",
        });
      }
      closeDialog();
    },
    onError: async (error) => {
      // The profile was saved elsewhere: the next attempt goes against its newer version.
      if (hasErrorCode(error, "precondition_failed")) {
        await queryClient.invalidateQueries({ queryKey: accountKey });
      }
    },
  });
  const busy = mutation.isPending || mutation.isSuccess;
  useFormDialogGuard({ dirty: touched, busy });

  const local = pauseProblem(draftInstant(draft), new Date());
  const refused = fieldErrorCode(mutation.error, "pausedUntil") !== null;
  const code = checked ? (local ?? (refused ? "server" : null)) : null;
  const other = mutation.isError && !(refused && !hasOtherFieldErrors(mutation.error, FIELDS)) ? mutation.error : null;

  return {
    draft,
    change: (next) => {
      if (mutation.isError) {
        mutation.reset();
      }
      setTouched(true);
      setDraft(next);
    },
    field: {
      message: code === null ? null : texts.dialog.problems(LIMITS.notificationPauseMaxDays)[code],
      code,
      other,
    },
    submit: () => {
      setChecked(true);
      const at = draftInstant(draft);
      if (busy || at === null || pauseProblem(at, new Date()) !== null) {
        return;
      }
      mutation.mutate({ params: { header: { "If-Match": account.etag } }, body: { pausedUntil: at.toISOString() } });
    },
    busy,
  };
}
