import { type FormEvent, useCallback, useState } from "react";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasErrorCode } from "@/lib/api/errors";
import { publicConfig } from "@/lib/public-config";
import { trimSpace } from "@/lib/text";
import { emailProblem } from "@/lib/validation";

export interface RegistrationForm {
  email: string;
  setEmail: (email: string) => void;
  // The address the email went to; null while the form shows.
  sent: string | null;
  submit: (event: FormEvent) => void;
  again: () => void;
  other: () => void;
  busy: boolean;
  // Sent once more after the first time.
  sentAgain: boolean;
  // The captcha has a solution, or the installation asks none.
  ready: boolean;
  captchaRound: number;
  setCaptcha: (payload: string) => void;
  emailError: FieldErrorCode | null;
  // Nobody registers here (forbidden): the page says so instead of the form.
  closed: boolean;
  error: unknown;
}

// Asking for the link to register (docs/specification.md 5.3): the address and the captcha, then the page says to look
// for the email, whether the address has an account or not. A solved captcha counts once: every request, sending again
// included, takes a new one.
export function useRegistrationForm(initialEmail: string, returnTo: string | undefined): RegistrationForm {
  const [email, setEmail] = useState(initialEmail);
  const [sent, setSent] = useState<string | null>(null);
  const [sentAgain, setSentAgain] = useState(false);
  const [captcha, setCaptchaPayload] = useState("");
  const [captchaRound, setCaptchaRound] = useState(0);
  const [checked, setChecked] = useState(false);
  const mutation = $api.useMutation("post", "/auth/registrations", {
    onSuccess: (_, variables) => {
      setSentAgain(sent !== null);
      setSent(variables.body.email);
    },
    // Used or refused, the solution counts no more: the widget solves a new challenge.
    onSettled: () => {
      setCaptchaPayload("");
      setCaptchaRound((round) => round + 1);
    },
  });
  const ready = !publicConfig.captcha || captcha !== "";
  const local = emailProblem(trimSpace(email));
  const send = (address: string) => {
    if (mutation.isPending || !ready) {
      return;
    }
    mutation.mutate({ body: { email: address, captcha, ...(returnTo === undefined ? {} : { returnTo }) } });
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
    ready,
    captchaRound,
    setCaptcha: useCallback((payload: string) => setCaptchaPayload(payload), []),
    emailError: checked ? (local ?? fieldErrorCode(mutation.error, "email")) : null,
    closed: !publicConfig.registration || hasErrorCode(mutation.error, "forbidden"),
    error: mutation.error,
  };
}
