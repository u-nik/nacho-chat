import { useEffect } from "react";
import { signals } from "./signals";

const ACTIONS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;

// Reports that the person is doing something in this tab: from this the server derives "online", or "away" after ten
// minutes without any activity. A window in the background does not count.
export function useActivitySignal(): void {
  useEffect(() => {
    const active = () => {
      if (document.visibilityState === "visible") {
        signals.active();
      }
    };
    // Opening the page in a visible window already counts as doing something.
    active();
    const options = { capture: true, passive: true };
    for (const action of ACTIONS) {
      window.addEventListener(action, active, options);
    }
    document.addEventListener("visibilitychange", active);
    return () => {
      for (const action of ACTIONS) {
        window.removeEventListener(action, active, options);
      }
      document.removeEventListener("visibilitychange", active);
    };
  }, []);
}
