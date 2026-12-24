import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { accountQueries } from "@/lib/queries/account";
import { useMessages } from "@/messages";
import { useStalePasswordState } from "./use-stale-password-state";

// What the password confirms: turning one-time codes off, or new recovery codes in place of the old ones.
export type SecondFactorChange = "off" | "renew";

export interface SecondFactorChangeForm {
  password: string;
  setPassword: (password: string) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  passwordError: "required" | "wrong" | null;
  // The new recovery codes, after "renew".
  recoveryCodes: string[] | null;
  // They are copied or downloaded; until then, or "Done", closing asks first: they are shown this once.
  markSaved: () => void;
  error: unknown;
}

// A change to the one-time codes that only the password confirms (docs/specification.md 5.3).
export function useSecondFactorChange(change: SecondFactorChange, hasPassword: boolean): SecondFactorChangeForm {
  const queryClient = useQueryClient();
  const close = useCloseFormDialog();
  const texts = useMessages().profile.security.off;
  const [password, setPassword] = useState("");
  const [checked, setChecked] = useState(false);
  const [saved, setSaved] = useState(false);
  const key = accountQueries.security().queryKey;
  const onError = useStalePasswordState(hasPassword);
  const off = $api.useMutation("delete", "/api/v1/account/one-time-codes", {
    onError,
    onSuccess: () => {
      queryClient.setQueryData(key, (security) =>
        security === undefined ? undefined : { ...security, oneTimeCodes: null },
      );
      void queryClient.invalidateQueries({ queryKey: key });
      toast.success(texts.done, { testId: "toast-one-time-codes-off" });
      close();
    },
  });
  const renew = $api.useMutation("post", "/api/v1/account/recovery-codes", {
    onError,
    onSuccess: ({ recoveryCodes }) => {
      queryClient.setQueryData(key, (security) =>
        security === undefined
          ? undefined
          : {
              ...security,
              recoveryCodesLeft: recoveryCodes.length,
              oneTimeCodes: security.oneTimeCodes && {
                ...security.oneTimeCodes,
                recoveryCodesLeft: recoveryCodes.length,
              },
            },
      );
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });
  const mutation = change === "off" ? off : renew;
  const busy = mutation.isPending || off.isSuccess;
  const recoveryCodes = renew.data?.recoveryCodes ?? null;
  useFormDialogGuard({ dirty: recoveryCodes === null ? password !== "" : !saved, busy });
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
      mutation.mutate({ body: hasPassword ? { password } : {} });
    },
    busy,
    passwordError: wrong ? "wrong" : checked ? local : null,
    recoveryCodes,
    markSaved: () => setSaved(true),
    error: wrong ? null : mutation.error,
  };
}
