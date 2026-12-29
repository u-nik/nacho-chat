import { useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { toast } from "sonner";
import { ERROR_TOAST_MS } from "@/constants/app";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { formatUntil } from "@/lib/format";
import type { Locale } from "@/lib/locale";
import { accountQueries } from "@/lib/queries/account";
import { adoptResponse, cacheStamp } from "@/lib/queries/changes";
import { type PauseChoice, type QuietNotice, quietNotice } from "@/lib/quiet";
import { type Messages, useLocale, useMessages } from "@/messages";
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
  // Outside the working hours: notify until the next ones begin.
  notifyAnyway: () => void;
  pending: boolean;
}

// Says what became of the change of a pause. An `api` pod of an earlier release accepts the change and leaves out what
// it does not know: its answer names no quiet time, and nothing was paused or resumed. The cache does not take such an
// answer over: what it knows of a pause that runs is still right.
export function tellQuietTime(texts: Messages["notify"]["quiet"], locale: Locale, saved: Account): void {
  if (saved.quietTime === undefined) {
    toast.error(texts.failed, { id: "quiet-time", duration: ERROR_TOAST_MS, testId: "toast-quiet-time-failed" });
    return;
  }
  const { until } = saved.quietTime;
  toast.success(until === null ? texts.resumed : texts.paused({ until: formatUntil(locale, until, new Date()) }), {
    id: "quiet-time",
    testId: "toast-quiet-time",
  });
}

// The pause of the notifications as the account menu sets it (docs/specification.md 3.14). It belongs to the account
// and applies on all its devices at once.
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
      if (saved.quietTime !== undefined) {
        adoptResponse(queryClient, accountKey, saved, stampBefore.current);
      }
      tellQuietTime(texts, locale, saved);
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
    notice: quietNotice(account.quietTime),
    pause: (choice) => change({ pauseFor: choice }),
    resume: () => change({ pausedUntil: null, notifyAnyway: true }),
    notifyAnyway: () => change({ notifyAnyway: true }),
    pending: isPending,
  };
}
