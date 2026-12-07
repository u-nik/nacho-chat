import { useSyncExternalStore } from "react";

function subscribe(onChange: () => void): () => void {
  document.addEventListener("visibilitychange", onChange);
  window.addEventListener("focus", onChange);
  window.addEventListener("blur", onChange);
  return () => {
    document.removeEventListener("visibilitychange", onChange);
    window.removeEventListener("focus", onChange);
    window.removeEventListener("blur", onChange);
  };
}

function isAttentive(): boolean {
  return document.visibilityState === "visible" && document.hasFocus();
}

// Whether the person has the window in front of them right now: visible and focused. A tab in the background reads
// nothing.
export function useAttention(): boolean {
  return useSyncExternalStore(subscribe, isAttentive);
}
