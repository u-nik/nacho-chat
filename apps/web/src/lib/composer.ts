import { COMPOSER_COUNTER_FROM } from "../constants/chat.ts";
import { LIMITS } from "../constants/limits.ts";
import { lengthOf, storedText } from "./text.ts";

// What counts is the text as the server stores it, not as it is in the field.
function bodyLength(value: string): number {
  return lengthOf(storedText(value));
}

// With `hasAttachments` the text may be missing: a message with a file needs none.
export function bodyProblem(value: string, hasAttachments = false): "required" | "too_long" | null {
  const length = bodyLength(value);
  if (length === 0) {
    return hasAttachments ? null : "required";
  }
  return length > LIMITS.messageLength ? "too_long" : null;
}

// How many characters are still free; null as long as the limit is not in sight. Negative means: too long.
export function remainingNearLimit(value: string): number | null {
  const length = bodyLength(value);
  return length >= LIMITS.messageLength * COMPOSER_COUNTER_FROM ? LIMITS.messageLength - length : null;
}

interface KeyPress {
  key: string;
  shiftKey: boolean;
  isComposing: boolean;
  keyCode: number;
}

// Whether an input method (IME) is currently composing a character: then all keys belong to it, including Enter, Escape
// and the arrows. Some browsers report this only through key code 229.
export function isComposing(event: Pick<KeyPress, "isComposing" | "keyCode">): boolean {
  return event.isComposing || event.keyCode === 229;
}

// Enter sends, Shift+Enter starts a new line; during a composition, Enter only confirms its selection.
export function isSubmitKey(event: KeyPress): boolean {
  return event.key === "Enter" && !event.shiftKey && !isComposing(event);
}
