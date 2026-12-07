import { type UseQueryResult, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useFormDialogGuard } from "@/components/form/form-dialog-context";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { ACCOUNT_DELETION_MUTATION, accountQueries } from "@/lib/queries/account";
import { forgetSession } from "@/lib/queries/session";
import { trimSpace } from "@/lib/text";
import type { AccountDeletionCheck } from "@/types";

interface DeleteAccount {
  // Die Spaces, in denen die Person einziger Owner ist; solange es welche gibt, bleibt das Löschen gesperrt.
  check: UseQueryResult<AccountDeletionCheck, unknown>;
  confirmation: string;
  setConfirmation: (confirmation: string) => void;
  // Erst die eingetippte E-Mail-Adresse gibt das Löschen frei.
  confirmed: boolean;
  submit: (event: FormEvent) => void;
  busy: boolean;
  error: unknown;
}

export function useDeleteAccount(email: string): DeleteAccount {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const check = useQuery(accountQueries.deletion());
  const [confirmation, setConfirmation] = useState("");

  // Aus derselben Konstante wie der Schlüssel, an dem useRealtime erkennt, dass das Ende der Session vom Löschen kommt.
  const [method, path] = ACCOUNT_DELETION_MUTATION;
  const mutation = $api.useMutation(method, path, {
    onSuccess: () => {
      // Der Server hat alle Sessions beendet: Was der Browser zum Account weiß, geht wie beim Abmelden.
      forgetSession(queryClient);
      void navigate({ to: "/account-deleted", ignoreBlocker: true });
    },
    onError: (error) => {
      // Inzwischen ist die Person irgendwo einziger Owner: Die Prüfung nennt jetzt die Spaces.
      if (hasErrorCode(error, "last_owner")) {
        void check.refetch();
      }
    },
  });

  const confirmed = trimSpace(confirmation).toLowerCase() === email.toLowerCase();
  const busy = mutation.isPending || mutation.isSuccess;
  useFormDialogGuard({ dirty: false, busy });

  return {
    check,
    confirmation,
    setConfirmation,
    confirmed,
    submit: (event) => {
      event.preventDefault();
      if (busy || !confirmed) {
        return;
      }
      mutation.mutate({ body: { email: trimSpace(confirmation) } });
    },
    busy,
    error: mutation.isError ? mutation.error : null,
  };
}
