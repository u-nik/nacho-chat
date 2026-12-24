import { type FormEvent, useState } from "react";
import { $api } from "@/lib/api/client";

export interface IdentitySignIn {
  password: string;
  setPassword: (password: string) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  passwordError: "required" | null;
  error: unknown;
}

// Signing in to the account of a link on the link's own page (docs/specification.md 5.3). An account that has a second
// factor by now gets no further here: the server then says that the link holds no more, whichever step came last.
export function useIdentitySignIn(email: string, onSignedIn: () => void): IdentitySignIn {
  const [password, setPassword] = useState("");
  // Errors at the field appear only after the first attempt.
  const [checked, setChecked] = useState(false);
  const mutation = $api.useMutation("post", "/auth/sign-ins", { onSuccess: onSignedIn });
  const local = password === "" ? ("required" as const) : null;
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
      if (mutation.isPending || local !== null) {
        return;
      }
      mutation.mutate({ body: { email, password } });
    },
    busy: mutation.isPending,
    passwordError: checked ? local : null,
    error: mutation.error,
  };
}
