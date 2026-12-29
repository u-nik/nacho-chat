import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import type { TimeField } from "@/components/scheduled/use-time-field";
import { LIMITS } from "@/constants/limits";
import { $api } from "@/lib/api/client";
import { fieldErrorCode, hasErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { accountQueries } from "@/lib/queries/account";
import { pauseProblem } from "@/lib/quiet";
import { draftInstant, inOneHour, type TimeDraft, timeDraft } from "@/lib/scheduling";
import { textWith } from "@/lib/texts";
import { useLocale, useMessages } from "@/messages";
import { tellQuietTime } from "./use-quiet-time";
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
      tellQuietTime(texts, locale, saved);
      // Without a quiet time in the answer nothing was paused: the dialog stays, with the time the person chose.
      if (saved.quietTime !== undefined) {
        queryClient.setQueryData(accountKey, saved);
        closeDialog();
      }
    },
    onError: async (error) => {
      // The profile was saved elsewhere: the next attempt goes against its newer version.
      if (hasErrorCode(error, "precondition_failed")) {
        await queryClient.invalidateQueries({ queryKey: accountKey });
      }
    },
  });
  const busy = mutation.isPending || mutation.data?.quietTime !== undefined;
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
      message: code === null ? null : textWith(texts.dialog.problems[code], { days: LIMITS.notificationPauseMaxDays }),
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
