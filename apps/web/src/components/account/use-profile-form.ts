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

// Name, Sprache und die Wege, auf denen Nacho die Person erreicht, als ein Formular mit If-Match; die Sprache gilt ab der Antwort für die ganze Oberfläche.
export function useProfileForm(): ProfileForm {
  const queryClient = useQueryClient();
  const account = useSignedInAccount();
  const form = useRecordForm(account, profileDraft);
  // Der Fehler am Feld erscheint erst nach dem ersten Versuch zu speichern.
  const [checked, setChecked] = useState(false);
  useUnsavedGuard(form.dirty);
  const accountKey = accountQueries.current().queryKey;

  const mutation = $api.useMutation("patch", "/api/v1/account", {
    onSuccess: (saved) => {
      form.adopt(saved);
      setChecked(false);
      queryClient.setQueryData(accountKey, saved);
      // Die Bestätigung erscheint schon in der eben gewählten Sprache.
      toast.success(messagesFor(saved.locale).profile.saved, { testId: "toast-profile-saved" });
      // Der Name aus dem Profil steht in den Mitgliederlisten aller Spaces; das Formular wartet nicht auf sie.
      void queryClient.invalidateQueries({ queryKey: memberKeys.lists() });
    },
    onError: async (error) => {
      // Der neuere Stand wird geholt, die Eingaben bleiben stehen: Das Formular zeigt den Konflikt und lässt wählen.
      if (hasErrorCode(error, "precondition_failed")) {
        await queryClient.invalidateQueries({ queryKey: accountKey });
      }
    },
  });

  const localError = nameProblem(trimSpace(form.draft.name));
  const serverError = fieldErrorCode(mutation.error, "name");
  const fieldOnly = serverError !== null && !hasOtherFieldErrors(mutation.error, ["name"]);
  const conflictShown = hasErrorCode(mutation.error, "precondition_failed") && form.outdated;

  // Wer weiterarbeitet oder den Konflikt auflöst, hat die Meldung zum letzten Versuch gesehen.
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
