import { APP_NAME } from "../constants/app.ts";

const SEPARATOR = " · ";

// The one place that builds the window title: from the specific to the general, with the app's name at the end.
export function pageTitle(parts: readonly (string | null | undefined)[]): string {
  const named = parts.map((part) => part?.trim() ?? "").filter((part) => part !== "");
  return [...named, APP_NAME].join(SEPARATOR);
}
