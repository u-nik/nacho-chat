import { type RefObject, useEffect } from "react";

// When `layered` turns on, focus in the covered (inert) part or on the document's start goes to the layer.
export function useFocusIntoLayer(
  layered: boolean,
  covered: RefObject<HTMLElement | null>,
  layer: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    if (!layered) {
      return;
    }
    const intoLayer = () => {
      const active = document.activeElement;
      if (active === null || active === document.body || covered.current?.contains(active)) {
        layer.current?.focus();
      }
    };
    intoLayer();
    // A menu that opened the layer returns focus to its (now inert) button only after this commit.
    const later = window.setTimeout(intoLayer, 0);
    return () => window.clearTimeout(later);
  }, [layered, covered, layer]);
}
