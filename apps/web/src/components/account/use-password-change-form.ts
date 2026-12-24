import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { accountQueries } from "@/lib/queries/account";
import { type PasswordErrorCode, passwordErrorCode, passwordProblem } from "@/lib/sign-in";
import { useMessages } from "@/messages";
import { useStalePasswordState } from "./use-stale-password-state";

export interface PasswordChangeForm {
  current: string;
  setCurrent: (current: string) => void;
  next: string;
  setNext: (next: string) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  currentError: "required" | "wrong" | null;
  nextError: PasswordErrorCode | null;
  error: unknown;
}

// A new password in the settings (docs/specification.md 5.3): the current one confirms it, unless the account has
// none; the sessions on other devices and the connected applications end, this session stays.
export function usePasswordChangeForm(email: string, hasPassword: boolean): PasswordChangeForm {
  const queryClient = useQueryClient();
  const close = useCloseFormDialog();
  const texts = useMessages().profile.security.changePassword;
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [checked, setChecked] = useState(false);
  const onError = useStalePasswordState(hasPassword);
  const mutation = $api.useMutation("put", "/api/v1/account/password", {
    onError,
    onSuccess: () => {
      const key = accountQueries.security().queryKey;
      queryClient.setQueryData(key, (security) =>
        security === undefined ? undefined : { ...security, password: { changedAt: new Date().toISOString() } },
      );
      void queryClient.invalidateQueries({ queryKey: key });
      // They end with the old password (3.30).
      void queryClient.invalidateQueries({ queryKey: accountQueries.connectedApplications().queryKey });
      toast.success(texts.done, { testId: "toast-password-changed" });
      close();
    },
  });
  const busy = mutation.isPending || mutation.isSuccess;
  useFormDialogGuard({ dirty: current !== "" || next !== "", busy });
  const localCurrent = hasPassword && current === "" ? ("required" as const) : null;
  const localNext = passwordProblem(next, email);
  const serverNext = passwordErrorCode(mutation.error, "newPassword");
  // Only a password that was sent is wrong; one asked for by a stale state reloads it (useStalePasswordState).
  const wrong =
    hasErrorCode(mutation.error, "invalid_credentials") && mutation.variables?.body.currentPassword !== undefined;
  const edit = (set: (value: string) => void) => (value: string) => {
    if (mutation.isError) {
      mutation.reset();
    }
    set(value);
  };
  return {
    current,
    setCurrent: edit(setCurrent),
    next,
    setNext: edit(setNext),
    submit: (event) => {
      event.preventDefault();
      setChecked(true);
      if (busy || localCurrent !== null || localNext !== null) {
        return;
      }
      mutation.mutate({ body: { ...(hasPassword ? { currentPassword: current } : {}), newPassword: next } });
    },
    busy,
    currentError: wrong ? "wrong" : checked ? localCurrent : null,
    nextError: checked ? (localNext ?? serverNext) : null,
    error: serverNext === null && !wrong ? mutation.error : null,
  };
}
