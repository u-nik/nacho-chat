import { LIMITS } from "@/constants/limits";
import { fieldErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { draftInstant, type ScheduleProblem, scheduleProblem, type TimeDraft } from "@/lib/scheduling";
import { useMessages } from "@/messages";

const FIELDS = ["sendAt"];

export interface TimeField<Code extends string = ScheduleProblem | "server"> {
  // What is wrong with the time; only after the first attempt, then following the input. `server`: the server did not
  // accept the time (its clock decides).
  message: string | null;
  code: Code | null;
  // An error of the last attempt that does not belong to the field; otherwise null.
  other: unknown;
}

// The date and time fields of a scheduled message: the check before sending and the server's verdict on `sendAt`.
export function useTimeField(draft: TimeDraft, checked: boolean, error: unknown): TimeField {
  const texts = useMessages().scheduled.picker;
  const local = scheduleProblem(draftInstant(draft), new Date());
  const server = fieldErrorCode(error, "sendAt") !== null;
  const code = local ?? (server ? "server" : null);
  const fieldOnly = server && !hasOtherFieldErrors(error, FIELDS);
  let message: string | null = null;
  if (checked && code !== null) {
    message = code === "server" ? texts.bounds(LIMITS.scheduleMaxDays) : texts.problems(LIMITS.scheduleMaxDays)[code];
  }
  return { message, code: checked ? code : null, other: error != null && !fieldOnly ? error : null };
}
