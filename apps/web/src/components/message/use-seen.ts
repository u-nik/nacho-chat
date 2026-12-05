import { type RefObject, useEffect, useState } from "react";

// Ob ein Element schon einmal im sichtbaren Ausschnitt lag. Danach bleibt es dabei: Was dafür geladen wurde, wird nicht wieder verworfen.
export function useSeen(ref: RefObject<Element | null>, enabled: boolean): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!enabled || seen || element === null) {
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setSeen(true);
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, enabled, seen]);
  return seen;
}
