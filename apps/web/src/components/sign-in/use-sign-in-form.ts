import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode } from "@/lib/api/errors";
import { enterApplication } from "@/lib/auth";
import { trimSpace } from "@/lib/text";
import { emailProblem } from "@/lib/validation";

export interface SignInForm {
  email: string;
  setEmail: (email: string) => void;
  password: string;
  setPassword: (password: string) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  emailError: FieldErrorCode | null;
  passwordError: "required" | null;
  error: unknown;
}

// Signing in with address and password (docs/specification.md 5.3). Done, the browser loads the application at the
// page that wanted the sign-in; with one-time codes, the page for the code comes next.
export function useSignInForm(initialEmail: string, returnTo: string | undefined): SignInForm {
  const navigate = useNavigate();
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState("");
  // Errors at the fields appear only after the first attempt.
  const [checked, setChecked] = useState(false);
  const mutation = $api.useMutation("post", "/auth/sign-ins", {
    onSuccess: async (outcome) => {
      if (outcome.next === "code") {
        await navigate({ to: "/sign-in/code", search: { returnTo } });
        return;
      }
      enterApplication(returnTo);
    },
  });
  // Disabled after success too, until the next page is there.
  const busy = mutation.isPending || mutation.isSuccess;
  const local = {
    email: emailProblem(trimSpace(email)),
    password: password === "" ? ("required" as const) : null,
  };
  const clearError = () => {
    if (mutation.isError) {
      mutation.reset();
    }
  };
  return {
    email,
    setEmail: (next) => {
      clearError();
      setEmail(next);
    },
    password,
    setPassword: (next) => {
      clearError();
      setPassword(next);
    },
    submit: (event) => {
      event.preventDefault();
      setChecked(true);
      if (busy || local.email !== null || local.password !== null) {
        return;
      }
      mutation.mutate({ body: { email: trimSpace(email), password } });
    },
    busy,
    emailError: checked ? (local.email ?? fieldErrorCode(mutation.error, "email")) : null,
    passwordError: checked ? local.password : null,
    error: mutation.error,
  };
}
