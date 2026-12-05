import { COMPOSER_COUNTER_FROM } from "../constants/chat.ts";
import { LIMITS } from "../constants/limits.ts";

const TRAILING_SPACE = /\p{White_Space}+$/u;
const BLANK = /^\p{White_Space}*$/u;

// Der Text, wie der Server ihn speichert (apps/server/internal/validate, Text): Zeilenenden vereinheitlicht, ohne Leerzeilen davor und Leerraum dahinter; die Einrückung der ersten Zeile bleibt.
export function normalizeBody(value: string): string {
  let text = value.replace(/\r\n?/g, "\n").replace(TRAILING_SPACE, "");
  for (;;) {
    const end = text.indexOf("\n");
    if (end < 0 || !BLANK.test(text.slice(0, end))) {
      return text;
    }
    text = text.slice(end + 1);
  }
}

// Längen zählen wie im Server in Zeichen (Codepoints), und zwar am gespeicherten Text.
export function bodyLength(value: string): number {
  return [...normalizeBody(value)].length;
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
