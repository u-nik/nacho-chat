import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { type RecordForm, useRecordForm } from "@/components/form/use-record-form";
import { useUnsavedGuard } from "@/components/form/use-unsaved-guard";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { profileDraft, profileUpdate } from "@/lib/profile";
import { accountQueries } from "@/lib/queries/account";
import { memberKeys } from "@/lib/queries/members";
import { trimSpace } from "@/lib/text";
import { nameProblem } from "@/lib/validation";
import { messagesFor } from "@/messages";
import type { Account, ProfileDraft } from "@/types";
import { useSignedInAccount } from "./use-signed-in-account";

interface ProfileForm {
  form: RecordForm<Account, ProfileDraft>;
  submit: (event: FormEvent) => void;
  busy: boolean;
  nameError: FieldErrorCode | null;
  error: unknown;
}

// Name, language and the ways in which Nacho reaches the person, as one form with If-Match; from the response on, the
// language applies to the whole interface.
export function useProfileForm(): ProfileForm {
  const queryClient = useQueryClient();
  const account = useSignedInAccount();
  const form = useRecordForm(account, profileDraft);
  // The error at the field appears only after the first attempt to save.
  const [checked, setChecked] = useState(false);
  useUnsavedGuard(form.dirty);
  const accountKey = accountQueries.current().queryKey;

  const mutation = $api.useMutation("patch", "/api/v1/account", {
    onSuccess: (saved) => {
      form.adopt(saved);
      setChecked(false);
      queryClient.setQueryData(accountKey, saved);
      // The confirmation already appears in the language just chosen.
      toast.success(messagesFor(saved.locale).profile.saved, { testId: "toast-profile-saved" });
      // The name from the profile appears in the member lists of all Spaces; the form does not wait for them.
      void queryClient.invalidateQueries({ queryKey: memberKeys.lists() });
    },
    onError: async (error) => {
      // The newer state is fetched and the inputs stay: the form shows the conflict and lets the person choose.
      if (hasErrorCode(error, "precondition_failed")) {
        await queryClient.invalidateQueries({ queryKey: accountKey });
      }
    },
  });

  const localError = nameProblem(trimSpace(form.draft.name));
  const serverError = fieldErrorCode(mutation.error, "name");
  const fieldOnly = serverError !== null && !hasOtherFieldErrors(mutation.error, ["name"]);
  const conflictShown = hasErrorCode(mutation.error, "precondition_failed") && form.outdated;

  // Whoever keeps working or resolves the conflict has seen the message about the last attempt.
  const clearError = () => {
    if (mutation.isError) {
      mutation.reset();
    }
  };

  return {
    form: {
      ...form,
      setField: (field, value) => {
        clearError();
        form.setField(field, value);
      },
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
    submit: (event) => {
      event.preventDefault();
      if (mutation.isPending || !form.dirty || form.outdated) {
        return;
      }
      setChecked(true);
      if (localError !== null) {
        return;
      }
      mutation.mutate({ params: { header: { "If-Match": form.etag } }, body: profileUpdate(form.changes) });
    },
    busy: mutation.isPending,
    nameError: checked ? (localError ?? serverError) : null,
    error: mutation.isError && !fieldOnly && !conflictShown ? mutation.error : null,
  };
}
