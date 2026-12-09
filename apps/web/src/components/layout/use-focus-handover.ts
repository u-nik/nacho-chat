import { type RefObject, useLayoutEffect, useRef } from "react";

// A button that goes away once it has done its job ("Jump to latest", "Try again") hands focus to `target`, its list,
// instead of letting it fall to the start of the document. Returns what the button calls when it is used. A keeper
// around the button would give focus back to it whenever it reappears, also by scrolling.
export function useFocusHandover(shown: boolean, target: RefObject<HTMLElement | null>): (button: Element) => void {
  const used = useRef(false);
  useLayoutEffect(() => {
    if (shown || !used.current) {
      return;
    }
    used.current = false;
    const active = document.activeElement;
    // Whoever has moved focus elsewhere in the meantime keeps it there.
    if (active === null || active === document.body) {
      target.current?.focus({ preventScroll: true });
    }
  }, [shown, target]);
  return (button) => {
    used.current = document.activeElement === button;
  };
}
