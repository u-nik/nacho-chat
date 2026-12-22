import { type FormEvent, useState } from "react";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode } from "@/lib/api/errors";
import { trimSpace } from "@/lib/text";
import { emailProblem } from "@/lib/validation";

export interface ForgotPasswordForm {
  email: string;
  setEmail: (email: string) => void;
  sent: string | null;
  submit: (event: FormEvent) => void;
  again: () => void;
  other: () => void;
  busy: boolean;
  sentAgain: boolean;
  emailError: FieldErrorCode | null;
  error: unknown;
}

// Asking for a link to a new password (docs/specification.md 5.3). The answer is the same whether the address has an
// account or not; the page says so.
export function useForgotPasswordForm(initialEmail: string): ForgotPasswordForm {
  const [email, setEmail] = useState(initialEmail);
  const [sent, setSent] = useState<string | null>(null);
  const [sentAgain, setSentAgain] = useState(false);
  const [checked, setChecked] = useState(false);
  const mutation = $api.useMutation("post", "/auth/password-resets", {
    onSuccess: (_, variables) => {
      setSentAgain(sent !== null);
      setSent(variables.body.email);
    },
  });
  const local = emailProblem(trimSpace(email));
  const send = (address: string) => {
    if (!mutation.isPending) {
      mutation.mutate({ body: { email: address } });
    }
  };
  return {
    email,
    setEmail: (next) => {
      if (mutation.isError) {
        mutation.reset();
      }
      setEmail(next);
    },
    sent,
    submit: (event) => {
      event.preventDefault();
      setChecked(true);
      if (local === null) {
        send(trimSpace(email));
      }
    },
    again: () => {
      if (sent !== null) {
        send(sent);
      }
    },
    other: () => {
      mutation.reset();
      setSent(null);
      setSentAgain(false);
    },
    busy: mutation.isPending,
    sentAgain,
    emailError: checked ? (local ?? fieldErrorCode(mutation.error, "email")) : null,
    error: mutation.error,
  };
}
