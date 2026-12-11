import { useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { accountQueries } from "@/lib/queries/account";
import { adoptResponse, cacheStamp } from "@/lib/queries/changes";
import { useMessages } from "@/messages";
import type { ColorScheme } from "@/types";

interface ColorSchemeChoice {
  scheme: ColorScheme;
  choose: (scheme: ColorScheme) => void;
  pending: boolean;
}

// Light or dark: a setting of the account, saved with the profile like the skin tone and the same on all its devices.
// Another device takes it at its next start, another tab of this browser at once (useAppearance).
export function useColorScheme(): ColorSchemeChoice {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const account = useSignedInAccount();
  const accountKey = accountQueries.current().queryKey;
  // A pod of the previous release names no scheme: then the browser's setting applies.
  const scheme = account.colorScheme ?? "system";
  const stampBefore = useRef("");
  const { mutate, isPending } = $api.useMutation("patch", "/api/v1/account", {
    meta: { errorToast: messages.profile.appearance.failed },
    onSuccess: (saved) => adoptResponse(queryClient, accountKey, saved, stampBefore.current),
    onError: async (error) => {
      // As with the skin tone: the choice may have been saved although its response got lost, or the profile was
      // saved elsewhere; the next attempt waits for the newer state and its version.
      const reloaded = queryClient.invalidateQueries({ queryKey: accountKey });
      if (hasErrorCode(error, "precondition_failed")) {
        await reloaded;
      }
    },
  });
  return {
    scheme,
    choose: (next) => {
      if (next !== scheme && !isPending) {
        stampBefore.current = cacheStamp(queryClient, accountKey);
        mutate({ params: { header: { "If-Match": account.etag } }, body: { colorScheme: next } });
      }
    },
    pending: isPending,
  };
}
