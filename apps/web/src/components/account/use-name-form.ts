import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { accountQueries } from "@/lib/queries/account";
import { trimSpace } from "@/lib/text";
import { nameProblem } from "@/lib/validation";
import type { Account } from "@/types";

interface NameForm {
  name: string;
  setName: (name: string) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  nameError: FieldErrorCode | null;
  // An error that is not attached to the field; otherwise null.
  error: unknown;
}

// The name at the first sign-in; it is saved against exactly the state that the account query returned.
export function useNameForm(account: Account): NameForm {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [checked, setChecked] = useState(false);
  const accountKey = accountQueries.current().queryKey;

  const mutation = $api.useMutation("patch", "/api/v1/account", {
    onSuccess: (saved) => {
      queryClient.setQueryData(accountKey, saved);
    },
    onError: async (error) => {
      // Another tab was faster: the new state already carries the name, and the question resolves itself.
      if (hasErrorCode(error, "precondition_failed")) {
        await queryClient.invalidateQueries({ queryKey: accountKey });
      }
    },
  });

  const trimmed = trimSpace(name);
  const localError = nameProblem(trimmed);
  const serverError = fieldErrorCode(mutation.error, "name");
  const fieldOnly = serverError !== null && !hasOtherFieldErrors(mutation.error, ["name"]);

  return {
    name,
    setName: (next) => {
      setName(next);
      mutation.reset();
    },
    submit: (event) => {
      event.preventDefault();
      setChecked(true);
      if (localError !== null || mutation.isPending) {
        return;
      }
      mutation.mutate({ params: { header: { "If-Match": account.etag } }, body: { name: trimmed } });
    },
    busy: mutation.isPending,
    nameError: checked ? (localError ?? serverError) : null,
    error: mutation.isError && !fieldOnly ? mutation.error : null,
  };
}
