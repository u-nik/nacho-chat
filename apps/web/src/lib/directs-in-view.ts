import type { DirectsView } from "./directs";

// The list of all direct messages while it is in view, for whoever is outside it: the keyboard shortcuts follow it
// (docs/specification.md 3.24), and the one that opens it leads into its search field instead.
export interface DirectsInView {
  view: DirectsView;
  // The conversations as they stand there, from top to bottom; none while the list loads or after an error.
  ids: () => readonly string[];
  focusSearch: () => void;
}

let shown: DirectsInView | null = null;

// Registers the list as it is now; the returned function unregisters it.
export function registerDirects(list: DirectsInView): () => void {
  shown = list;
  return () => {
    if (shown === list) {
      shown = null;
    }
  };
}

export function directsInView(): DirectsInView | null {
  return shown;
}

// The view takes the place of the sidebar and gives it back, and whatever had focus goes with what was there. Where it
// goes on: at the way back to the sidebar, in the search field (whoever came by keyboard shortcut) or, back in the
// sidebar, at the way to the view.
export type DirectsFocus = "back" | "search" | "entry";

// A request nobody takes expires: the view did not open.
const FOCUS_REQUEST_MS = 5000;

let wanted: { target: DirectsFocus; at: number } | null = null;

export function requestDirectsFocus(target: DirectsFocus, now = Date.now()): void {
  wanted = { target, at: now };
}

// Whether focus is due there; it is taken with the answer.
export function takeDirectsFocus(target: DirectsFocus, now = Date.now()): boolean {
  if (wanted === null || wanted.target !== target) {
    return false;
  }
  const due = now - wanted.at < FOCUS_REQUEST_MS;
  wanted = null;
  return due;
}
