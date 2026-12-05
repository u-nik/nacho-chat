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

// Ob die Person das Fenster gerade vor sich hat: sichtbar und im Fokus. Ein Tab im Hintergrund liest nichts.
export function useAttention(): boolean {
  return useSyncExternalStore(subscribe, isAttentive);
}
