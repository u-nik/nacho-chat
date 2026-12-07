import { APP_NAME } from "../constants/app.ts";

const SEPARATOR = " · ";

// Die eine Stelle, die den Titel des Fensters baut: vom Genauen zum Allgemeinen, am Ende der Name der Anwendung.
export function pageTitle(parts: readonly (string | null | undefined)[]): string {
  const named = parts.map((part) => part?.trim() ?? "").filter((part) => part !== "");
  return [...named, APP_NAME].join(SEPARATOR);
}
