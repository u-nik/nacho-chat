import { useQueryClient } from "@tanstack/react-query";
import type { FormEvent } from "react";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { accountQueries } from "@/lib/queries/account";

export interface EmailConfirmation {
  submit: (event: FormEvent) => void;
  busy: boolean;
  done: boolean;
  // The link is used, expired or unknown, or another account took the address meanwhile.
  linkGone: boolean;
  error: unknown;
}

// Confirms a new address with the secret of the link that went to it (docs/specification.md 5.3). It needs no session:
// the link works in any browser.
export function useEmailConfirmation(secret: string): EmailConfirmation {
  const queryClient = useQueryClient();
  const mutation = $api.useMutation("post", "/auth/email-confirmations", {
    onSuccess: () => {
      // Signed in in this browser, the account shows the new address from now on.
      void queryClient.invalidateQueries({ queryKey: accountQueries.current().queryKey });
      void queryClient.invalidateQueries({ queryKey: accountQueries.security().queryKey });
      // Other invitations go to it than to the old one, and its domain may open other Spaces.
      void queryClient.invalidateQueries({ queryKey: accountQueries.invitations().queryKey });
      void queryClient.invalidateQueries({ queryKey: accountQueries.joinableSpaces().queryKey });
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
    busy: mutation.isPending,
    done: mutation.isSuccess,
    linkGone: hasErrorCode(mutation.error, "link_invalid"),
    error: mutation.error,
  };
}
