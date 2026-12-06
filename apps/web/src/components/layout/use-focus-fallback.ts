import { type RefObject, useEffect, useRef } from "react";

// Verschwindet mit `shown` die Schaltfläche, die den Fokus hatte, stünde er am Anfang des Dokuments: Nach dem Aufruf der zurückgegebenen Funktion geht er dann an `target`.
export function useFocusFallback(shown: boolean, target: RefObject<HTMLElement | null>): () => void {
  const expecting = useRef(false);
  useEffect(() => {
    if (!expecting.current || shown) {
      return;
    }
    expecting.current = false;
    if (document.activeElement === null || document.activeElement === document.body) {
      target.current?.focus();
    }
  }, [shown, target]);
  return () => {
    expecting.current = true;
  };
}
