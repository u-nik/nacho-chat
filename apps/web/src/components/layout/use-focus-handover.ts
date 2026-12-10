import { type RefCallback, type RefObject, useCallback, useLayoutEffect, useRef } from "react";

// A button that goes away while it has focus ("Jump to latest", "Try again"), because it was used or because what it
// offered happened by itself, hands focus to `target`, its list, instead of letting it fall to the start of the
// document. Returns the ref for the button. A keeper around the button would give focus back to it whenever it
// reappears, also by scrolling.
export function useFocusHandover(shown: boolean, target: RefObject<HTMLElement | null>): RefCallback<HTMLElement> {
  const left = useRef(false);
  useLayoutEffect(() => {
    if (shown || !left.current) {
      return;
    }
    left.current = false;
    const active = document.activeElement;
    // Whoever has moved focus elsewhere in the meantime keeps it there.
    if (active === null || active === document.body) {
      target.current?.focus({ preventScroll: true });
    }
  }, [shown, target]);
  // React lets go of the ref before it takes the button out of the document: only then can it still be asked.
  return useCallback((button: HTMLElement | null) => {
    if (button === null) {
      return;
    }
    left.current = false;
    return () => {
      left.current = document.activeElement === button;
    };
  }, []);
}
