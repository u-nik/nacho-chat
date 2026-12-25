import { useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { toast } from "sonner";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { formatUntil } from "@/lib/format";
import { accountQueries } from "@/lib/queries/account";
import { adoptResponse, cacheStamp } from "@/lib/queries/changes";
import { type PauseChoice, type QuietNotice, quietNotice } from "@/lib/quiet";
import { useLocale, useMessages } from "@/messages";
import type { Account, Schema } from "@/types";
import { useSignedInAccount } from "./use-signed-in-account";

export interface QuietTimeControl {
  account: Account;
  // Whether there is a pause to choose at all: a pod of an earlier release knows none.
  offered: boolean;
  notice: QuietNotice | null;
  pause: (choice: PauseChoice) => void;
  // Ends the pause; outside the working hours the person is then notified all the same.
  resume: () => void;
  // Outside the working hours: notify until the next ones begin, or no longer.
  notifyAnyway: (anyway: boolean) => void;
  pending: boolean;
}

// The pause of the notifications as the account menu sets it (docs/specification.md 3.14). It belongs to the account and
// applies on all its devices at once.
export function useQuietTime(): QuietTimeControl {
  const texts = useMessages().notify.quiet;
  const locale = useLocale();
  const queryClient = useQueryClient();
  const account = useSignedInAccount();
  const accountKey = accountQueries.current().queryKey;
  const stampBefore = useRef("");
  const { mutate, isPending } = $api.useMutation("patch", "/api/v1/account", {
    meta: { errorToast: texts.failed },
    onSuccess: (saved) => {
      adoptResponse(queryClient, accountKey, saved, stampBefore.current);
      const until = saved.quietTime?.until ?? null;
      toast.success(until === null ? texts.resumed : texts.paused(formatUntil(locale, until, new Date())), {
        id: "quiet-time",
        testId: "toast-quiet-time",
      });
    },
    onError: async (error) => {
      // As with the skin tone: the change may have been saved although its response got lost, or the profile was saved
      // elsewhere; the next attempt waits for the newer state and its version.
      const reloaded = queryClient.invalidateQueries({ queryKey: accountKey });
      if (hasErrorCode(error, "precondition_failed")) {
        await reloaded;
      }
    },
  });
  const change = (body: Schema<"AccountUpdate">) => {
    if (!isPending) {
      stampBefore.current = cacheStamp(queryClient, accountKey);
      mutate({ params: { header: { "If-Match": account.etag } }, body });
    }
  };
  return {
    account,
    offered: account.quietTime !== undefined,
    notice: quietNotice(account.quietTime, Date.now()),
    pause: (choice) => change({ pauseFor: choice }),
    resume: () => change({ pausedUntil: null, notifyAnyway: true }),
    notifyAnyway: (anyway) => change({ notifyAnyway: anyway }),
    pending: isPending,
  };
}
