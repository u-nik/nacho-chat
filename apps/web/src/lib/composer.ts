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

// Enter sends, Shift+Enter starts a new line; during a composition, Enter only confirms its selection. Where Enter does
// not send (`enterSends`), it always starts a new line, and the button sends.
export function isSubmitKey(event: KeyPress, enterSends = true): boolean {
  return enterSends && event.key === "Enter" && !event.shiftKey && !isComposing(event);
}

// Arrow up on its own: in an empty composer it opens the person's last message for editing (specification 3.7). With a
// modifier key it belongs to the shortcuts or to the selection.
export function isArrowUp(event: KeyPress & { altKey: boolean; ctrlKey: boolean; metaKey: boolean }): boolean {
  return (
    event.key === "ArrowUp" &&
    !event.shiftKey &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !isComposing(event)
  );
}

// Opens the person's last message where the composer writes to; false: there is none to edit. Once the edit is over,
// `returnFocus` gives the focus back to the composer; false: it is gone.
export type EditLast = (returnFocus: () => boolean) => boolean;

// Whether Enter sends: always with a mouse or a trackpad; on a touch screen (`coarse`) only once a hardware keyboard has
// shown itself. The on-screen keyboard has no Enter of its own for a new line, and the width says nothing about it.
export function enterSends(coarse: boolean, keyboardSeen: boolean): boolean {
  return !coarse || keyboardSeen;
}

// Whether a key press comes from a hardware keyboard: on-screen keyboards report no modifier keys.
export function revealsKeyboard(event: { key: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean }): boolean {
  return (
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.key === "Shift" ||
    event.key === "Control" ||
    event.key === "Alt" ||
    event.key === "Meta"
  );
}

// Which field the composer and the edit field show (specification 3.7): the rich-text field, unless the account keeps
// `"markdown"` under the client setting `composer` for the text field with Markdown. Nothing stored, or anything else:
// rich text.
export const COMPOSER_SETTING = "composer";

export type ComposerMode = "rich" | "markdown";

export function composerModeOf(value: unknown): ComposerMode {
  return value === "markdown" ? "markdown" : "rich";
}
