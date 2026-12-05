import { COMPOSER_COUNTER_FROM } from "../constants/chat.ts";
import { LIMITS } from "../constants/limits.ts";
import { lengthOf, storedText } from "./text.ts";

// Gezählt wird der Text, wie der Server ihn speichert, nicht wie er im Feld steht.
function bodyLength(value: string): number {
  return lengthOf(storedText(value));
}

export function bodyProblem(value: string): "required" | "too_long" | null {
  const length = bodyLength(value);
  if (length === 0) {
    return "required";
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

// Enter sendet, Umschalt+Enter beginnt eine neue Zeile. Solange eine Eingabemethode (IME) ein Zeichen zusammensetzt, bestätigt Enter nur deren Auswahl; manche Browser melden das allein über den Tastencode 229.
export function isSubmitKey(event: KeyPress): boolean {
  return event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229;
}
