import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { enterApplication } from "@/lib/auth";
import { type PasswordErrorCode, passwordErrorCode, passwordProblem } from "@/lib/sign-in";

export interface NewPasswordForm {
  password: string;
  setPassword: (password: string) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  passwordError: PasswordErrorCode | null;
  // The link is used, expired or unknown: the page offers a new one instead of the form.
  linkGone: boolean;
  error: unknown;
}

// Setting a password with the secret of a link from an email (docs/specification.md 5.3). Registering signs in and
// leads into the application; a reset ends every session, and the sign-in follows with the new password.
export function useNewPasswordForm(secret: string): NewPasswordForm {
  const navigate = useNavigate();
  const [password, setPassword] = useState("");
  const [checked, setChecked] = useState(false);
  const mutation = $api.useMutation("post", "/auth/passwords", {
    onSuccess: async (result) => {
      if (result.signedIn) {
        enterApplication(result.returnTo);
        return;
      }
      await navigate({ to: "/sign-in", search: { done: "reset" }, replace: true });
    },
  });
  const busy = mutation.isPending || mutation.isSuccess;
  // The page does not know the address; the server holds the password against it.
  const local = passwordProblem(password, "");
  const server = passwordErrorCode(mutation.error, "password");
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
      mutation.mutate({ body: { token: secret, password } });
    },
    busy,
    passwordError: checked ? (local ?? server) : null,
    linkGone: hasErrorCode(mutation.error, "link_invalid"),
    error: server === null ? mutation.error : null,
  };
}
