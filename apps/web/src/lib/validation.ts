import * as z from "zod";
import { EMAIL_MAX_LENGTH, ICON_MAX_LENGTH, NAME_MAX_LENGTH } from "../constants/limits.ts";
import { isSingleEmoji } from "./text.ts";

// Prüfungen vor dem Senden. Die Ergebnisse sind Codes der Feldfehler der API, damit beide Wege denselben Text zeigen; erwartet wird der Wert ohne Leerraum am Rand.

export function nameProblem(name: string): "required" | "too_long" | null {
  if (name === "") {
    return "required";
  }
  return name.length > NAME_MAX_LENGTH ? "too_long" : null;
}

// Leer ist erlaubt: Dann gilt wieder der Name aus dem Profil.
export function displayNameProblem(displayName: string): "too_long" | null {
  return displayName.length > NAME_MAX_LENGTH ? "too_long" : null;
}

// Leer ist erlaubt: Dann zeigt die Oberfläche die Initialen des Namens.
export function iconProblem(icon: string): "invalid" | null {
  if (icon === "") {
    return null;
  }
  return icon.length > ICON_MAX_LENGTH || !isSingleEmoji(icon) ? "invalid" : null;
}

const emailSchema = z.email().max(EMAIL_MAX_LENGTH);

export function emailProblem(email: string): "required" | "invalid" | null {
  if (email === "") {
    return "required";
  }
  return emailSchema.safeParse(email).success ? null : "invalid";
}
