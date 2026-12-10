const SEPARATOR = " · ";

// The one place that builds the window title: from the specific to the general, with the app's name at the end, the
// installation's own if it has one (public configuration).
export function pageTitle(parts: readonly (string | null | undefined)[], appName: string): string {
  const named = parts.map((part) => part?.trim() ?? "").filter((part) => part !== "");
  return [...named, appName].join(SEPARATOR);
}
