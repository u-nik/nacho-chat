import { useEffect } from "react";
import { signals } from "./signals";

const ACTIONS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;

// Meldet, dass die Person in diesem Tab etwas tut: Daraus macht der Server „online“ oder nach zehn Minuten ohne alles „abwesend“. Ein Fenster im Hintergrund zählt nicht.
export function useActivitySignal(): void {
  useEffect(() => {
    const active = () => {
      if (document.visibilityState === "visible") {
        signals.active();
      }
    };
    // Die Seite in einem sichtbaren Fenster zu öffnen, ist schon etwas getan.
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
