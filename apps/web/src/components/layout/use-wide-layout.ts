import { useSyncExternalStore } from "react";

// Der Breakpoint `md` von Tailwind: Ab hier stehen die Spalten nebeneinander.
const WIDE = "(min-width: 48rem)";

function subscribe(onChange: () => void): () => void {
  const media = window.matchMedia(WIDE);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

// Ob das Fenster breit genug für Spalten nebeneinander ist; darunter steht eine über oder statt der anderen.
export function useWideLayout(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(WIDE).matches);
}
