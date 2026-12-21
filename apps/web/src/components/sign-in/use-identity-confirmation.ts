import type { FormEvent } from "react";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { enterApplication } from "@/lib/auth";

export interface IdentityConfirmation {
  submit: (event: FormEvent) => void;
  busy: boolean;
  // The provider whose identity is linked now, for an account that existed: it signs in through the provider next.
  linkedProvider: string | null;
  // The link is used, expired or unknown, or the identity or the address went elsewhere meanwhile.
  linkGone: boolean;
  error: unknown;
}

// Takes the link of a sign-in at a provider: a new account enters, one that existed signs in there (spec 5.3).
export function useIdentityConfirmation(secret: string): IdentityConfirmation {
  const mutation = $api.useMutation("post", "/auth/identity-confirmations", {
    onSuccess: (result) => {
      if (result.signedIn) {
        enterApplication(result.returnTo);
      }
    },
  });
  return {
    submit: (event) => {
      event.preventDefault();
      if (mutation.isPending || mutation.isSuccess) {
        return;
      }
      mutation.mutate({ body: { token: secret } });
    },
    busy: mutation.isPending || (mutation.isSuccess && mutation.data.signedIn),
    linkedProvider: mutation.isSuccess && !mutation.data.signedIn ? mutation.data.provider : null,
    linkGone: hasErrorCode(mutation.error, "link_invalid"),
    error: mutation.error,
  };
}
