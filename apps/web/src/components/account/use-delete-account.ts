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
  // The Spaces in which the person is the only Owner; as long as there are any, deletion stays disabled.
  check: UseQueryResult<AccountDeletionCheck, unknown>;
  confirmation: string;
  setConfirmation: (confirmation: string) => void;
  // Only the typed email address enables deletion.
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

  // From the same constant as the key by which useRealtime recognizes that the end of the session comes from the
  // deletion.
  const [method, path] = ACCOUNT_DELETION_MUTATION;
  const mutation = $api.useMutation(method, path, {
    onSuccess: () => {
      // The server has ended all sessions: whatever the browser knows about the account is discarded, as on sign out.
      forgetSession(queryClient);
      void navigate({ to: "/account-deleted", ignoreBlocker: true });
    },
    onError: (error) => {
      // Meanwhile the person has become the only Owner somewhere: the check now names the Spaces.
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
