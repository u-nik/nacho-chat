import { useQuery } from "@tanstack/react-query";
import type { FormEvent } from "react";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";
import { enterApplication } from "@/lib/auth";
import { identityLinkQueries } from "@/lib/queries/identity-links";

export type IdentityLookup = components["schemas"]["IdentityLookup"];

export interface IdentityConfirmation {
  // What the link stands for; undefined until the server has said it.
  link: IdentityLookup | undefined;
  // Why it could not say it, and the way to ask again.
  lookupError: unknown;
  refresh: () => void;
  // After a sign-in to the account in this browser: asks again, and what was refused before no longer counts.
  signedIn: () => void;
  refreshing: boolean;
  submit: (event: FormEvent) => void;
  confirming: boolean;
  // The provider whose identity is linked now, for an account that existed: it signs in through the provider next.
  linkedProvider: string | null;
  // "This was not me": makes the link invalid.
  reject: () => void;
  rejecting: boolean;
  rejected: boolean;
  // The link is used, turned down, expired or unknown, or the identity or the address went elsewhere meanwhile: the
  // error that said so, or null.
  gone: unknown;
  // Any other error of confirming or turning down.
  error: unknown;
}

// The link of a sign-in at a provider: what it stands for, and the two answers to it. Confirmed, a new account enters,
// and one that existed signs in there next (docs/specification.md 5.3).
export function useIdentityConfirmation(secret: string): IdentityConfirmation {
  const lookup = useQuery(identityLinkQueries.lookup(secret));
  const refresh = () => void lookup.refetch();
  const confirmation = $api.useMutation("post", "/auth/identity-confirmations", {
    onSuccess: (result) => {
      if (result.signedIn) {
        enterApplication(result.returnTo);
      }
    },
    onError: (error) => {
      // The session that allowed it has ended since: the page asks for the sign-in again.
      if (hasErrorCode(error, "link_other_browser")) {
        refresh();
      }
    },
  });
  const rejection = $api.useMutation("post", "/auth/identity-rejections");
  const confirming = confirmation.isPending || (confirmation.isSuccess && confirmation.data.signedIn);
  const answered = confirming || confirmation.isSuccess || rejection.isPending || rejection.isSuccess;
  const errors = [confirmation.error, rejection.error];
  return {
    link: lookup.data,
    lookupError: lookup.error,
    refresh,
    signedIn: () => {
      confirmation.reset();
      rejection.reset();
      refresh();
    },
    refreshing: lookup.isFetching,
    submit: (event) => {
      event.preventDefault();
      if (!answered) {
        rejection.reset();
        confirmation.mutate({ body: { token: secret } });
      }
    },
    confirming,
    linkedProvider: confirmation.isSuccess && !confirmation.data.signedIn ? confirmation.data.provider : null,
    reject: () => {
      if (!answered) {
        confirmation.reset();
        rejection.mutate({ body: { token: secret } });
      }
    },
    rejecting: rejection.isPending,
    rejected: rejection.isSuccess,
    gone: [lookup.error, ...errors].find((error) => hasErrorCode(error, "link_invalid")) ?? null,
    error: errors.find((error) => error !== null) ?? null,
  };
}
