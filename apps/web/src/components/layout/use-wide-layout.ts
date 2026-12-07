import { useSyncExternalStore } from "react";

// Tailwind's `md` breakpoint: from here on the columns sit side by side.
const WIDE = "(min-width: 48rem)";

function subscribe(onChange: () => void): () => void {
  const media = window.matchMedia(WIDE);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

// Whether the window is wide enough for columns side by side; below that, one sits above or instead of the other.
export function useWideLayout(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(WIDE).matches);
}
