import { useSyncExternalStore } from "react";
import { useCoarsePointer } from "@/components/layout/use-coarse-pointer";
import { enterSends, revealsKeyboard } from "@/lib/composer";

// Once a hardware keyboard has shown itself, it stays known for the life of the page.
let keyboardSeen = false;
const listeners = new Set<() => void>();

function onKeyDown(event: KeyboardEvent) {
  if (!keyboardSeen && revealsKeyboard(event)) {
    keyboardSeen = true;
    document.removeEventListener("keydown", onKeyDown, true);
    for (const listener of listeners) {
      listener();
    }
  }
}

function subscribe(onChange: () => void): () => void {
  if (listeners.size === 0 && !keyboardSeen) {
    document.addEventListener("keydown", onKeyDown, true);
  }
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
    if (listeners.size === 0) {
      document.removeEventListener("keydown", onKeyDown, true);
    }
  };
}

// Whether Enter sends in the composer and in the editing field: the decision follows the input, not the width.
export function useEnterSends(): boolean {
  const coarse = useCoarsePointer();
  const seen = useSyncExternalStore(subscribe, () => keyboardSeen);
  return enterSends(coarse, seen);
}
