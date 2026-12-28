import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { type RecordForm, useRecordForm } from "@/components/form/use-record-form";
import { useUnsavedGuard } from "@/components/form/use-unsaved-guard";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { timeZoneName } from "@/lib/format";
import { profileDraft, profileUpdate } from "@/lib/profile";
import { accountQueries } from "@/lib/queries/account";
import { memberKeys } from "@/lib/queries/members";
import { hoursProblems } from "@/lib/quiet";
import { trimSpace } from "@/lib/text";
import { nameProblem } from "@/lib/validation";
import { messagesFor, showMessages } from "@/messages";
import type { Account, ProfileDraft } from "@/types";
import { useSignedInAccount } from "./use-signed-in-account";
import type { HoursErrors } from "./working-hours";

// The fields that show an error of theirs at the field.
const FIELDS = ["name", "timeZone", "workingHours.weekdays", "workingHours.from", "workingHours.to"];

interface ProfileForm {
  account: Account;
  form: RecordForm<Account, ProfileDraft>;
  submit: (event: FormEvent) => void;
  busy: boolean;
  nameError: FieldErrorCode | null;
  hoursErrors: HoursErrors;
  error: unknown;
}

// Name, language, the ways in which Nacho reaches the person and when, as one form with If-Match; from the response on,
// the language applies to the whole interface.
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
      // The confirmation already appears in the language just chosen; in the one before if its texts cannot be loaded,
      // which the root reports (messages/index.ts, useProfileLanguage).
      const confirm = () => toast.success(messagesFor(saved.locale).profile.saved, { testId: "toast-profile-saved" });
      showMessages(saved.locale).then(confirm, confirm);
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
  const { hoursEnabled, hoursWeekdays, hoursFrom, hoursTo } = form.draft;
  const hours = hoursProblems({ enabled: hoursEnabled, weekdays: hoursWeekdays, from: hoursFrom, to: hoursTo });
  const hoursErrors: HoursErrors = {};
  for (const field of ["weekdays", "from", "to"] as const) {
    const code = hours[field] ?? fieldErrorCode(mutation.error, `workingHours.${field}`);
    if (checked && code !== null) {
      hoursErrors[field] = code;
    }
  }
  const zoneError = fieldErrorCode(mutation.error, "timeZone");
  if (zoneError !== null) {
    hoursErrors.timeZone = zoneError;
  }
  const refused = FIELDS.some((field) => fieldErrorCode(mutation.error, field) !== null);
  const fieldOnly = refused && !hasOtherFieldErrors(mutation.error, FIELDS);
  const conflictShown = hasErrorCode(mutation.error, "precondition_failed") && form.outdated;

  // Whoever keeps working or resolves the conflict has seen the message about the last attempt.
  const clearError = () => {
    if (mutation.isError) {
      mutation.reset();
    }
  };

  return {
    account,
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
      if (localError !== null || Object.keys(hours).length > 0) {
        return;
      }
      mutation.mutate({
        params: { header: { "If-Match": form.etag } },
        body: profileUpdate(form.changes, form.draft, timeZoneName()),
      });
    },
    busy: mutation.isPending,
    nameError: checked ? (localError ?? serverError) : null,
    hoursErrors,
    error: mutation.isError && !fieldOnly && !conflictShown ? mutation.error : null,
  };
}
