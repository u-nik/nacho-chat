import { type RefObject, useEffect, useRef } from "react";
import { fallbackStep } from "@/lib/focus";

// If the button that had focus disappears with `shown`, focus would land at the start of the document. After the
// returned function is called, focus then goes to `target` while the action is running (`busy`) and as soon as it ends.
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
