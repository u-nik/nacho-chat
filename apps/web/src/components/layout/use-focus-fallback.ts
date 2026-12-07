import { type RefObject, useEffect, useRef } from "react";
import { fallbackStep } from "@/lib/focus";

// Verschwindet mit `shown` die Schaltfläche, die den Fokus hatte, stünde er am Anfang des Dokuments. Nach dem Aufruf der zurückgegebenen Funktion geht er dann an `target`, solange die Aktion läuft (`busy`) und sobald sie endet.
export function useFocusFallback(shown: boolean, busy: boolean, target: RefObject<HTMLElement | null>): () => void {
  const expecting = useRef(false);
  useEffect(() => {
    const active = document.activeElement;
    const step = fallbackStep(expecting.current, shown, busy, active === null || active === document.body);
    expecting.current = step.expecting;
    if (step.focus) {
      target.current?.focus();
    }
  }, [shown, busy, target]);
  return () => {
    expecting.current = true;
  };
}
