import { use, useSyncExternalStore } from "react";
import { useStore } from "zustand";
import { CoveredContext } from "@/components/layout/covered";
import { layerStore } from "@/lib/layers";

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

// Whether the person has this history in front of them right now: the window is visible and focused, no layer
// (dialog, sheet, navigation drawer) is open, and nothing lies over the history (the thread over its conversation in a
// narrow window). A history that is merely mounted reads nothing. The one place that decides it for every read state.
export function useHistoryVisible(): boolean {
  const attentive = useSyncExternalStore(subscribe, isAttentive);
  const covered = use(CoveredContext);
  const layered = useStore(layerStore, (state) => state.layers.length > 0);
  return attentive && !covered && !layered;
}
