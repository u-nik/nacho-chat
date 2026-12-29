import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { accountQueries } from "@/lib/queries/account";
import { useMessages } from "@/messages";
import type { Passkey } from "@/types";

export interface PasskeyRemoveForm {
  password: string;
  setPassword: (password: string) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  passwordError: "required" | "wrong" | null;
  error: unknown;
}

// Removes a passkey once the password, or a fresh sign-in, confirms it (docs/specification.md 5.3).
export function usePasskeyRemoveForm(passkey: Passkey, hasPassword: boolean): PasskeyRemoveForm {
  const queryClient = useQueryClient();
  const close = useCloseFormDialog();
  const texts = useMessages().profile.security.passkeys.remove;
  const [password, setPassword] = useState("");
  const [checked, setChecked] = useState(false);
  const key = accountQueries.security().queryKey;
  const mutation = $api.useMutation("delete", "/api/v1/account/passkeys/{passkeyId}", {
    // The settings behind the dialog load again: the passkey may be gone although the answer was lost, or by another tab,
    // or the account got a password meanwhile, which the form then asks for.
    onError: () => void queryClient.invalidateQueries({ queryKey: key }),
    onSuccess: () => {
      queryClient.setQueryData(key, (security) =>
        security?.passkeys === undefined
          ? security
          : { ...security, passkeys: security.passkeys.filter((other) => other.id !== passkey.id) },
      );
      // The recovery codes go with the last second factor: how many are left loads again.
      void queryClient.invalidateQueries({ queryKey: key });
      toast.success(texts.done({ name: passkey.name }), { testId: "toast-passkey-removed" });
      close();
    },
  });
  const busy = mutation.isPending || mutation.isSuccess;
  useFormDialogGuard({ dirty: password !== "", busy });
  const local = hasPassword && password === "" ? ("required" as const) : null;
  const wrong = hasErrorCode(mutation.error, "invalid_credentials") && mutation.variables?.body?.password !== undefined;
  return {
    password,
    setPassword: (next) => {
      if (mutation.isError) {
        mutation.reset();
      }
      setPassword(next);
    },
    submit: (event) => {
      event.preventDefault();
      setChecked(true);
      if (busy || local !== null) {
        return;
      }
      mutation.mutate({ params: { path: { passkeyId: passkey.id } }, body: hasPassword ? { password } : {} });
    },
    busy,
    passwordError: wrong ? "wrong" : checked ? local : null,
    error: wrong ? null : mutation.error,
  };
}
