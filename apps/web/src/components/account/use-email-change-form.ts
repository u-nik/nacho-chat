import { type FormEvent, useState } from "react";
import { useFormDialogGuard } from "@/components/form/form-dialog-context";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasErrorCode } from "@/lib/api/errors";
import { trimSpace } from "@/lib/text";
import { emailProblem } from "@/lib/validation";
import { useStalePasswordState } from "./use-stale-password-state";

export interface EmailChangeForm {
  email: string;
  setEmail: (email: string) => void;
  password: string;
  setPassword: (password: string) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  emailError: FieldErrorCode | null;
  passwordError: "required" | "wrong" | null;
  // The address the link went to, once it went (or would have, were the address free).
  sentTo: string | null;
  error: unknown;
}

// A new address (docs/specification.md 5.3): a link goes to it, and the address changes only once it is opened.
export function useEmailChangeForm(current: string, hasPassword: boolean): EmailChangeForm {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [checked, setChecked] = useState(false);
  const mutation = $api.useMutation("post", "/api/v1/account/email-changes", {
    onError: useStalePasswordState(hasPassword),
  });
  const busy = mutation.isPending;
  const sentTo = mutation.isSuccess ? mutation.variables.body.email : null;
  useFormDialogGuard({ dirty: sentTo === null && (email !== "" || password !== ""), busy });
  const trimmed = trimSpace(email);
  // The server answers `reserved` for the current address; the page knows it already.
  const localEmail = emailProblem(trimmed) ?? (trimmed.toLowerCase() === current.toLowerCase() ? "reserved" : null);
  const localPassword = hasPassword && password === "" ? ("required" as const) : null;
  const serverEmail = fieldErrorCode(mutation.error, "email");
  const wrong = hasErrorCode(mutation.error, "invalid_credentials") && mutation.variables?.body.password !== undefined;
  const edit = (set: (value: string) => void) => (value: string) => {
    if (mutation.isError) {
      mutation.reset();
    }
    set(value);
  };
  return {
    email,
    setEmail: edit(setEmail),
    password,
    setPassword: edit(setPassword),
    submit: (event) => {
      event.preventDefault();
      setChecked(true);
      if (busy || localEmail !== null || localPassword !== null) {
        return;
      }
      mutation.mutate({ body: { email: trimmed, ...(hasPassword ? { password } : {}) } });
    },
    busy,
    emailError: checked ? (localEmail ?? serverEmail) : null,
    passwordError: wrong ? "wrong" : checked ? localPassword : null,
    sentTo,
    error: serverEmail === null && !wrong ? mutation.error : null,
  };
}
