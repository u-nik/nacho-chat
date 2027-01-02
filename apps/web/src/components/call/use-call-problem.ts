import { useCallback } from "react";
import { toast } from "sonner";
import { ERROR_TOAST_MS } from "@/constants/app";
import type { CallProblem } from "@/lib/call-session";
import { inDesktopApp } from "@/lib/desktop";
import { formatList } from "@/lib/format";
import { useLocale, useMessages } from "@/messages";

// Says in a toast what the browser or the system refused in a call, or why a screen does not show.
export function useCallProblem(): (problem: CallProblem) => void {
  const texts = useMessages().call;
  const locale = useLocale();
  return useCallback(
    ({ reason, by }: CallProblem) => {
      const text =
        reason === "screen_taken"
          ? texts.screenTaken({ names: formatList(locale, by) })
          : inDesktopApp() && (reason === "microphone" || reason === "camera")
            ? texts.problemInApp[reason]
            : texts.problem[reason];
      toast.warning(text, { duration: ERROR_TOAST_MS, testId: `toast-call-${reason}` });
    },
    [texts, locale],
  );
}
