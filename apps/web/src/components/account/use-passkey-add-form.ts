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

export interface PasskeyAddForm {
  name: string;
  setName: (name: string) => void;
  password: string;
  setPassword: (password: string) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  // The browser asks the person for the passkey: closing the dialog now calls that off.
  asking: boolean;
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
  signal: AbortSignal;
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
  const [asking, setAsking] = useState(false);
  const key = accountQueries.security().queryKey;
  // Closes the browser's dialog with this one.
  const attempt = useRef<AbortController | null>(null);
  useEffect(() => () => attempt.current?.abort(), []);
  const mutation = useMutation({
    mutationFn: async ({ signal, ...draft }: PasskeyDraft) => {
      const { data: setup } = await api.POST("/api/v1/account/passkey-setups", {
        body: draft.password === undefined ? {} : { password: draft.password },
        signal,
      });
      if (setup === undefined) {
        throw clientError("unknown", "Empty response");
      }
      setAsking(true);
      const credential = await makePasskey(setup.options, signal).finally(() => setAsking(false));
      // Closed just as the passkey was made: the person called it off, and nothing would show the recovery codes.
      signal.throwIfAborted();
      const { data } = await api.POST("/api/v1/account/passkeys", {
        body: { setupToken: setup.setupToken, name: draft.name, credential },
      });
      if (data === undefined) {
        throw clientError("unknown", "Empty response");
      }
      return data;
    },
    // The settings behind the dialog load again: the passkey may be stored although its answer was lost, another tab may
    // have added one, or the account got a password meanwhile, which the form then asks for.
    onError: () => void queryClient.invalidateQueries({ queryKey: key }),
    onSuccess: ({ passkey, recoveryCodes }) => {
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
        toast.success(texts.done({ name: passkey.name }), { testId: "toast-passkey-added" });
        close();
      }
    },
  });
  const recoveryCodes = mutation.data?.recoveryCodes ?? null;
  // Without recovery codes the dialog closes once the passkey is there.
  const busy = mutation.isPending || (mutation.isSuccess && recoveryCodes === null);
  useFormDialogGuard({
    // While the browser asks, closing calls that off without a question of its own: the device could answer meanwhile,
    // and the recovery codes would come behind that question.
    dirty: recoveryCodes === null ? !asking && (name !== "" || password !== "") : !saved,
    busy: busy && !asking,
  });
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
      // Here, not once it runs: without a connection the attempt waits, and it ends with the page as well.
      const controller = new AbortController();
      attempt.current = controller;
      mutation.mutate({
        name: trimSpace(name),
        password: hasPassword ? password : undefined,
        signal: controller.signal,
      });
    },
    busy,
    asking,
    nameError: checked ? (local.name ?? nameError) : null,
    passwordError: wrong ? "wrong" : checked ? local.password : null,
    problem,
    recoveryCodes,
    markSaved: () => setSaved(true),
    error: nameError !== null || wrong || problem !== null ? null : mutation.error,
  };
}
