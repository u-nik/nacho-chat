import { useMutation } from "@tanstack/react-query";
import { type FormEvent, useEffect, useRef } from "react";
import { api } from "@/lib/api/client";
import { clientError } from "@/lib/api/errors";
import { enterApplication } from "@/lib/auth";
import { answerWithPasskey, passkeyProblem } from "@/lib/passkeys";

export interface PasskeyForm {
  submit: (event: FormEvent) => void;
  busy: boolean;
  // The browser gave no passkey; the person tries again or takes a code.
  problem: "cancelled" | "failed" | null;
  error: unknown;
}

// The second step of a sign-in with a passkey (docs/specification.md 5.3): the server makes a challenge for the account
// that the cookie of the first step carries, and a passkey answers it. Every attempt gets a challenge of its own.
export function usePasskeyForm(returnTo: string | undefined): PasskeyForm {
  // Closes the browser's dialog when the page goes, for example for the one-time code.
  const attempt = useRef<AbortController | null>(null);
  useEffect(() => () => attempt.current?.abort(), []);
  const mutation = useMutation({
    mutationFn: async (signal: AbortSignal) => {
      const { data } = await api.POST("/auth/passkey-challenges", { signal });
      if (data === undefined) {
        throw clientError("unknown", "Empty response");
      }
      const credential = await answerWithPasskey(data.options, signal);
      await api.POST("/auth/sign-in-passkeys", {
        body: { challengeToken: data.challengeToken, credential },
        signal,
      });
      // The page may be gone by now; then nobody asked for this any more.
      signal.throwIfAborted();
      enterApplication(returnTo);
    },
  });
  const reported = passkeyProblem(mutation.error);
  const problem = reported === null || reported === "cancelled" ? reported : "failed";
  // Disabled after success too, until the next page is there.
  const busy = mutation.isPending || mutation.isSuccess;
  return {
    submit: (event) => {
      event.preventDefault();
      if (!busy) {
        // Here, not once it runs: without a connection the attempt waits, and leaving the page calls that off as well.
        const controller = new AbortController();
        attempt.current = controller;
        mutation.mutate(controller.signal);
      }
    },
    busy,
    problem,
    error: problem === null ? mutation.error : null,
  };
}
