import { type RefObject, useLayoutEffect } from "react";
import type { FormulaElement } from "@/lib/formula-tree";

// Gives the box around a formula the width of what is drawn in it. Browsers reserve another one where signs grow: WebKit
// too little for an arrow over letters, of which the page would cut off the rest, WebKit and Firefox too much for
// brackets, which leaves a gap before the next word.
export function useDrawnWidth(ref: RefObject<HTMLElement | null>, formula: FormulaElement | null): void {
  useLayoutEffect(() => {
    const box = ref.current;
    const math = box?.querySelector("math");
    if (box == null || math == null || formula === null) {
      return;
    }
    const measure = () => {
      const drawn = math.getBoundingClientRect().width;
      const given = box.getBoundingClientRect().width;
      // A fraction of a pixel is not worth laying out the formula again.
      if (given > 0 && Math.abs(drawn - given) > 1) {
        // The two are measured as they appear, also in a dialog that is still growing; the style is without that. In em,
        // the width holds at every size of the text.
        const { width, fontSize } = getComputedStyle(box);
        box.style.width = `${((drawn / given) * Number.parseFloat(width)) / Number.parseFloat(fontSize)}em`;
      }
    };
    measure();
    // A formula drawn while it is hidden has no width until it shows. WebKit reports an error if a width changes in here.
    const observer = new ResizeObserver(() => requestAnimationFrame(measure));
    observer.observe(box);
    // The font of the formulas loads with the first of them.
    document.fonts.addEventListener("loadingdone", measure);
    return () => {
      observer.disconnect();
      document.fonts.removeEventListener("loadingdone", measure);
    };
  }, [ref, formula]);
}
