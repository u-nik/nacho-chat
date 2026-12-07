import { COMPOSER_COUNTER_FROM } from "../constants/chat.ts";
import { LIMITS } from "../constants/limits.ts";
import { lengthOf, storedText } from "./text.ts";

// Gezählt wird der Text, wie der Server ihn speichert, nicht wie er im Feld steht.
function bodyLength(value: string): number {
  return lengthOf(storedText(value));
}

// Mit `hasAttachments` darf der Text fehlen: Eine Nachricht mit Datei braucht keinen.
export function bodyProblem(value: string, hasAttachments = false): "required" | "too_long" | null {
  const length = bodyLength(value);
  if (length === 0) {
    return hasAttachments ? null : "required";
  }
  return length > LIMITS.messageLength ? "too_long" : null;
}

// Wie viele Zeichen noch frei sind; null, solange die Grenze nicht in Sicht ist. Negativ heißt: zu lang.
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

// Ob eine Eingabemethode (IME) gerade ein Zeichen zusammensetzt: Dann gehören ihr alle Tasten, auch Enter, Escape und die Pfeile. Manche Browser melden das allein über den Tastencode 229.
export function isComposing(event: Pick<KeyPress, "isComposing" | "keyCode">): boolean {
  return event.isComposing || event.keyCode === 229;
}

// Enter sendet, Umschalt+Enter beginnt eine neue Zeile; während einer Komposition bestätigt Enter nur deren Auswahl.
export function isSubmitKey(event: KeyPress): boolean {
  return event.key === "Enter" && !event.shiftKey && !isComposing(event);
}
