import { type RefObject, useLayoutEffect } from "react";
import type { FormulaElement } from "@/lib/formula-tree";

// Gives the box around a formula the width of what is drawn in it. Browsers reserve less for some signs: WebKit for those
// that grow to the side the width they have before (`\overrightarrow{AB}`), and what stands beyond the box is cut off.
export function useDrawnWidth(ref: RefObject<HTMLElement | null>, formula: FormulaElement | null): void {
  useLayoutEffect(() => {
    const box = ref.current;
    if (box === null || formula === null) {
      return;
    }
    const measure = () => {
      if (box.style.minWidth !== "") {
        box.style.minWidth = "";
      }
      const drawn = box.scrollWidth;
      // A pixel more can come from rounding alone, and each new width has the browser lay out the formula again.
      if (drawn > box.clientWidth + 1) {
        // In em, so that it holds at every size of the text.
        box.style.minWidth = `${drawn / Number.parseFloat(getComputedStyle(box).fontSize)}em`;
      }
    };
    measure();
    // The font of the formulas loads with the first of them.
    document.fonts.addEventListener("loadingdone", measure);
    return () => document.fonts.removeEventListener("loadingdone", measure);
  }, [ref, formula]);
}
