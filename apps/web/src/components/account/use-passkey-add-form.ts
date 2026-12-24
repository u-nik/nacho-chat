import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { api } from "@/lib/api/client";
import { clientError, type FieldErrorCode, fieldErrorCode, hasErrorCode } from "@/lib/api/errors";
import { makePasskey, type PasskeyProblem, passkeyProblem } from "@/lib/passkeys";
import { accountQueries } from "@/lib/queries/account";
import { trimSpace } from "@/lib/text";
import { nameProblem } from "@/lib/validation";
import { useMessages } from "@/messages";
import { useStalePasswordState } from "./use-stale-password-state";

export interface PasskeyAddForm {
  name: string;
  setName: (name: string) => void;
  password: string;
  setPassword: (password: string) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  nameError: FieldErrorCode | null;
  passwordError: "required" | "wrong" | null;
  // `expired`: the browser's dialog stood open for too long; the next attempt starts anew.
  problem: PasskeyProblem | "expired" | null;
  // The recovery codes, if this is the account's first second factor.
  recoveryCodes: string[] | null;
  // They are copied or downloaded; until then, or "Done", closing asks first: they are shown this once.
  markSaved: () => void;
  error: unknown;
}

interface PasskeyDraft {
  name: string;
  password: string | undefined;
}

// Adds a passkey (docs/specification.md 5.3): the password confirms the change and gets the challenge, the browser has
// the device or a security key make the passkey, and the server stores its public key.
export function usePasskeyAddForm(hasPassword: boolean): PasskeyAddForm {
  const queryClient = useQueryClient();
  const close = useCloseFormDialog();
  const texts = useMessages().profile.security.passkeys.add;
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [checked, setChecked] = useState(false);
  const [saved, setSaved] = useState(false);
  const onError = useStalePasswordState(hasPassword);
  // Closes the browser's dialog when the page goes.
  const attempt = useRef<AbortController | null>(null);
  useEffect(() => () => attempt.current?.abort(), []);
  const mutation = useMutation({
    mutationFn: async (draft: PasskeyDraft) => {
      const controller = new AbortController();
      attempt.current = controller;
      const { signal } = controller;
      const { data: setup } = await api.POST("/api/v1/account/passkey-setups", {
        body: draft.password === undefined ? {} : { password: draft.password },
        signal,
      });
      if (setup === undefined) {
        throw clientError("unknown", "Empty response");
      }
      const credential = await makePasskey(setup.options, signal);
      const { data } = await api.POST("/api/v1/account/passkeys", {
        body: { setupToken: setup.setupToken, name: draft.name, credential },
      });
      if (data === undefined) {
        throw clientError("unknown", "Empty response");
      }
      return data;
    },
    onError,
    onSuccess: ({ passkey, recoveryCodes }) => {
      const key = accountQueries.security().queryKey;
      queryClient.setQueryData(key, (security) =>
        security?.passkeys === undefined
          ? security
          : {
              ...security,
              passkeys: [...security.passkeys, passkey],
              recoveryCodesLeft: recoveryCodes?.length ?? security.recoveryCodesLeft,
            },
      );
      void queryClient.invalidateQueries({ queryKey: key });
      if (recoveryCodes === undefined) {
        toast.success(texts.done(passkey.name), { testId: "toast-passkey-added" });
        close();
      }
    },
  });
  const recoveryCodes = mutation.data?.recoveryCodes ?? null;
  // Without recovery codes the dialog closes once the passkey is there.
  const busy = mutation.isPending || (mutation.isSuccess && recoveryCodes === null);
  useFormDialogGuard({ dirty: recoveryCodes === null ? name !== "" || password !== "" : !saved, busy });
  const local = {
    name: nameProblem(trimSpace(name)),
    password: hasPassword && password === "" ? ("required" as const) : null,
  };
  const nameError = fieldErrorCode(mutation.error, "name");
  const wrong = hasErrorCode(mutation.error, "invalid_credentials") && mutation.variables?.password !== undefined;
  const problem =
    fieldErrorCode(mutation.error, "setupToken") !== null
      ? "expired"
      : fieldErrorCode(mutation.error, "credential") !== null
        ? "failed"
        : passkeyProblem(mutation.error);
  const edit = (set: (value: string) => void) => (value: string) => {
    if (mutation.isError) {
      mutation.reset();
    }
    set(value);
  };
  return {
    name,
    setName: edit(setName),
    password,
    setPassword: edit(setPassword),
    submit: (event) => {
      event.preventDefault();
      setChecked(true);
      if (busy || local.name !== null || local.password !== null) {
        return;
      }
      mutation.mutate({ name: trimSpace(name), password: hasPassword ? password : undefined });
    },
    busy,
    nameError: checked ? (local.name ?? nameError) : null,
    passwordError: wrong ? "wrong" : checked ? local.password : null,
    problem,
    recoveryCodes,
    markSaved: () => setSaved(true),
    error: nameError !== null || wrong || problem !== null ? null : mutation.error,
  };
}
