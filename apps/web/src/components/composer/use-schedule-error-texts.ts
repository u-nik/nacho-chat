import { LIMITS } from "@/constants/limits";
import { type ErrorTexts, fieldErrorCode } from "@/lib/api/errors";
import { useMessages } from "@/messages";

// What a failed "Send later" says, more precisely than the catalog: the limit with its number, a time the server's clock
// no longer accepts, and in a thread a root message that is gone.
export function useScheduleErrorTexts(error: unknown, inThread: boolean): ErrorTexts {
  const texts = useMessages().scheduled;
  return {
    limit_reached: texts.limit({ max: LIMITS.scheduledMessagesPerMember }),
    invalid_request:
      fieldErrorCode(error, "sendAt") === null
        ? texts.later.failed
        : texts.picker.bounds({ days: LIMITS.scheduleMaxDays }),
    ...(inThread && { not_found: texts.later.threadGone }),
  };
}
