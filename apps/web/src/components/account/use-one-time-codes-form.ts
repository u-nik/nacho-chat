import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useFormDialogGuard } from "@/components/form/form-dialog-context";
import { $api } from "@/lib/api/client";
import { fieldErrorCode, hasErrorCode } from "@/lib/api/errors";
import { accountQueries } from "@/lib/queries/account";
import { trimSpace } from "@/lib/text";
import { useStalePasswordState } from "./use-stale-password-state";

export interface OneTimeCodesForm {
  code: string;
  setCode: (code: string) => void;
  password: string;
  setPassword: (password: string) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  codeError: "required" | "wrong" | null;
  passwordError: "required" | "wrong" | null;
  // The proposal ran out: the dialog offers a new one.
  expired: boolean;
  // The recovery codes, once the one-time codes are on.
  recoveryCodes: string[] | null;
  // They are copied or downloaded; until then, or "Done", closing asks first: they are shown this once.
  markSaved: () => void;
  error: unknown;
}

// Turns one-time codes on with the proposed secret (docs/specification.md 5.3): a code of the app proves the app holds
// it, the password confirms the change, and the answer carries the recovery codes.
export function useOneTimeCodesForm(setupToken: string, hasPassword: boolean): OneTimeCodesForm {
  const queryClient = useQueryClient();
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [checked, setChecked] = useState(false);
  const [saved, setSaved] = useState(false);
  const onError = useStalePasswordState(hasPassword);
  const mutation = $api.useMutation("put", "/api/v1/account/one-time-codes", {
    onError,
    onSuccess: ({ recoveryCodes }) => {
      const key = accountQueries.security().queryKey;
      queryClient.setQueryData(key, (security) =>
        security === undefined
          ? undefined
          : {
              ...security,
              recoveryCodesLeft: recoveryCodes.length,
              oneTimeCodes: { since: new Date().toISOString(), recoveryCodesLeft: recoveryCodes.length },
            },
      );
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });
  const busy = mutation.isPending;
  const recoveryCodes = mutation.data?.recoveryCodes ?? null;
  useFormDialogGuard({ dirty: recoveryCodes === null ? code !== "" || password !== "" : !saved, busy });
  const localCode = trimSpace(code) === "" ? ("required" as const) : null;
  const localPassword = hasPassword && password === "" ? ("required" as const) : null;
  const wrongCode = fieldErrorCode(mutation.error, "code") !== null;
  const expired = fieldErrorCode(mutation.error, "setupToken") !== null;
  const wrongPassword =
    hasErrorCode(mutation.error, "invalid_credentials") && mutation.variables?.body.password !== undefined;
  const edit = (set: (value: string) => void) => (value: string) => {
    if (mutation.isError && !expired) {
      mutation.reset();
    }
    set(value);
  };
  return {
    code,
    setCode: edit(setCode),
    password,
    setPassword: edit(setPassword),
    submit: (event) => {
      event.preventDefault();
      setChecked(true);
      if (busy || expired || localCode !== null || localPassword !== null) {
        return;
      }
      mutation.mutate({
        body: { setupToken, code: trimSpace(code), ...(hasPassword ? { password } : {}) },
      });
    },
    busy,
    codeError: wrongCode ? "wrong" : checked ? localCode : null,
    passwordError: wrongPassword ? "wrong" : checked ? localPassword : null,
    expired,
    recoveryCodes,
    markSaved: () => setSaved(true),
    error: wrongCode || expired || wrongPassword ? null : mutation.error,
  };
}
