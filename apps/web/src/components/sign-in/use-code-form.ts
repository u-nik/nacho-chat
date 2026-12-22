import { type FormEvent, useState } from "react";
import { $api } from "@/lib/api/client";
import { enterApplication } from "@/lib/auth";
import { trimSpace } from "@/lib/text";

export interface CodeForm {
  code: string;
  setCode: (code: string) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  codeError: "required" | null;
  error: unknown;
}

// The second step of a sign-in: the one-time code of the authenticator app, or a recovery code (docs/specification.md
// 5.3). The cookie of the first step carries who signs in.
export function useCodeForm(returnTo: string | undefined): CodeForm {
  const [code, setCode] = useState("");
  const [checked, setChecked] = useState(false);
  const mutation = $api.useMutation("post", "/auth/sign-in-codes", {
    onSuccess: () => enterApplication(returnTo),
  });
  const busy = mutation.isPending || mutation.isSuccess;
  const local = trimSpace(code) === "" ? ("required" as const) : null;
  return {
    code,
    setCode: (next) => {
      if (mutation.isError) {
        mutation.reset();
      }
      setCode(next);
    },
    submit: (event) => {
      event.preventDefault();
      setChecked(true);
      if (busy || local !== null) {
        return;
      }
      mutation.mutate({ body: { code: trimSpace(code) } });
    },
    busy,
    codeError: checked ? local : null,
    error: mutation.error,
  };
}
